// The project MCP servers this host runs (HostSettings.mcp): one stdio process a server, started at its first call,
// shared by every chat that calls it (ponytail: one process, its state shared; one a chat when a server needs its own).
// Only tools/list and tools/call reach it (mcp/relay.ts), each for a chat whose origin the server lists. What comes
// back has the host's and the server's secrets masked: it lands in a chat's transcript, on this host or a member's.

import { rpcLines } from '../../adapters/rpc.ts'
import { sha256 } from '../../kits/kit.ts'
import { capRedacted } from '../../lib/redact.ts'
import { Duration } from '../../lib/time.ts'
import { HostError, isKind, originKey, type HostSettings } from '../../protocol.ts'

type Def = NonNullable<HostSettings['mcp']>[string]
type Proc = { req(method: string, params: unknown): Promise<unknown>; kill(): void }

export const mcpLimits = {
  callMs: 1 * Duration.Minute,
  startMs: 15_000,
  backMs: 5000, // a relayed answer's way back
  errRaw: 64 << 10,
  errChars: 2000,
}
// "*": every chat. origin '': a chat with no git origin (a plain folder, a helper's conversation), which only "*" serves.
export const lists = (repos: string[], origin: string) => {
  const key = originKey(origin)
  return repos.some((r) => r === '*' || (!!key && originKey(r) === key))
}

// A newline-delimited JSON-RPC client of a server's stdio, initialized. A call that times out kills it: a wedged
// server is started again at the next call. A call sent and not answered (timed out, or the server exited) ends
// unknown: it may have run.
const unsure = (method: string, why: string) =>
  method === 'initialize' ? new Error(why) : new HostError('unknown', `${why}: the call may have run`)
async function open(
  def: Def,
  env: Record<string, string>,
  cwd: string,
  gone: () => void,
  hide: (s: string) => string,
): Promise<Proc> {
  const p = Bun.spawn([def.command, ...(def.args ?? [])], {
    cwd,
    env: { ...process.env, ...env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  let err = '',
    exited = false
  void (async () => {
    const dec = new TextDecoder()
    for await (const c of p.stderr) err = (err + dec.decode(c, { stream: true })).slice(-mcpLimits.errRaw)
  })()
  // A request of the server's is not answered (request returns no false), nor is a notification; a log line on stdout
  // is skipped (chatter). error: a reply's error, or, once the server exited, every pending call's.
  const rpc = rpcLines(p, {
    label: def.command,
    jsonrpc: '2.0',
    quiet: true,
    chatter: true,
    request: () => {},
    error: (method, why = 'MCP server error') => (exited ? unsure(method, why) : new Error(why)),
  })
  void p.exited.then((code) => {
    gone()
    // the whole tail redacted, then cut: a cut secret would no longer match
    const why = capRedacted(hide(err).trim().split('\n').at(-1)!, (s) => s, mcpLimits.errChars, 'tail')
    exited = true
    rpc.fail(`${def.command} exited (${code})${why ? `: ${why}` : ''}`)
  })
  const req = (method: string, params: unknown, ms = mcpLimits.callMs) =>
    new Promise<unknown>((res, rej) => {
      const t = setTimeout(() => {
        rej(unsure(method, `${method}: no answer in ${ms / 1000} s`))
        p.kill()
      }, ms)
      rpc.call(method, params).then(
        (v) => (clearTimeout(t), res(v ?? null)),
        (e: Error) => (clearTimeout(t), rej(e)),
      )
    })
  try {
    await req(
      'initialize',
      { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'duckdock', version: '1' } },
      mcpLimits.startMs,
    )
  } catch (e) {
    p.kill()
    throw e
  }
  rpc.write({ method: 'notifications/initialized' })
  return { req: (m, x) => req(m, x), kill: () => p.kill() }
}

// defs: the host settings' servers; env: a server's env resolved, and the secret values in it (settings/settings.ts mcpEnv);
// hide: redaction with every secret of this host and extra's (settings/settings.ts redact); cwd: where they run.
export function createMcpRunner(
  defs: () => HostSettings['mcp'],
  env: (e: Record<string, string>) => { env: Record<string, string>; secrets: Record<string, string> },
  cwd: string,
  hide: <T>(v: T, extra: Record<string, string>) => T,
) {
  // key: the def and its env as resolved (a hash: no secret kept in clear): a rotated secret or a changed host env starts
  // it again, as a changed def does.
  const procs = new Map<string, { p: Promise<Proc>; secrets: Record<string, string>; key: string }>()
  const defOf = (name: string) => {
    const d = defs() ?? {}
    return Object.hasOwn(d, name) ? d[name] : undefined
  }
  const resolved = (def: Def) => {
    const e = env(def.env ?? {})
    return {
      ...e,
      key: sha256(JSON.stringify([def, e.env])),
    }
  }
  const kill = (name: string) => {
    void procs.get(name)?.p.then(
      (x) => x.kill(),
      () => {},
    )
    procs.delete(name)
  }
  return {
    servers: () => Object.entries(defs() ?? {}).map(([name, d]) => ({ name, repos: d.repos })),
    // Whether this host runs name for a chat of origin.
    serves: (name: string, origin: string) => !!defOf(name) && lists(defOf(name)!.repos, origin),
    async call(name: string, method: string, params: unknown, origin: string) {
      const def = defOf(name)
      if (!def || !lists(def.repos, origin)) throw new Error(`MCP server ${name} is not this chat's`)
      const e = resolved(def)
      let x = procs.get(name)
      if (x && x.key !== e.key) (kill(name), (x = undefined))
      if (!x) {
        const p: Promise<Proc> = open(
          def,
          e.env,
          cwd,
          () => procs.get(name)?.p === p && procs.delete(name),
          (s) => hide(s, e.secrets),
        )
        procs.set(name, (x = { p, secrets: e.secrets, key: e.key }))
        p.catch(() => procs.get(name)?.p === p && procs.delete(name))
      }
      const { p, secrets } = x
      try {
        return hide(await (await p).req(method, params), secrets)
      } catch (e) {
        const msg = hide((e as Error).message, secrets)
        throw isKind(e, 'unknown') ? new HostError('unknown', msg) : new Error(msg)
      }
    },
    // A server changed or gone from the settings, or its env resolves to another: its process stops (the next call
    // starts the new one).
    prune() {
      for (const [name, x] of procs) {
        const def = defOf(name)
        let key = ''
        try {
          key = def ? resolved(def).key : ''
        } catch {} // a secret gone: stopped
        if (key !== x.key) kill(name)
      }
    },
    stop() {
      for (const name of [...procs.keys()]) kill(name)
    },
  }
}
export type McpRunner = ReturnType<typeof createMcpRunner>
