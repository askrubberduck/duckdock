// The project MCP servers this host runs (HostSettings.mcp): one stdio process a server, started at its first call,
// shared by every chat that calls it (ponytail: one process, its state shared; one a chat when a server needs its own).
// Only tools/list and tools/call reach it (mcp-relay.ts), each for a chat whose origin the server lists. What comes
// back has the host's and the server's secrets masked: it lands in a chat's transcript, on this host or a member's.
import { createHash } from 'node:crypto'

import { HostError, isKind, originKey, type HostSettings } from '../protocol.ts'
import { capRedacted } from './redact.ts'

type Def = NonNullable<HostSettings['mcp']>[string]
type Proc = { req(method: string, params: unknown): Promise<unknown>; kill(): void }

export const mcpLimits = { callMs: 60_000, startMs: 15_000, backMs: 5000, errRaw: 64 << 10, errChars: 2000 } // backMs: a relayed answer's way back
export const lists = (repos: string[], origin: string) => repos.some((r) => originKey(r) === originKey(origin))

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
  let id = 0,
    err = ''
  const pending = new Map<number, { method: string; res: (v: unknown) => void; rej: (e: Error) => void }>()
  void (async () => {
    const dec = new TextDecoder()
    for await (const c of p.stderr) err = (err + dec.decode(c, { stream: true })).slice(-mcpLimits.errRaw)
  })()
  void (async () => {
    const dec = new TextDecoder()
    let buf = ''
    for await (const c of p.stdout) {
      const lines = (buf + dec.decode(c, { stream: true })).split('\n')
      buf = lines.pop()!
      for (const l of lines) {
        let m: { id?: unknown; result?: unknown; error?: { message?: unknown } }
        try {
          m = JSON.parse(l)
        } catch {
          continue // a log line on stdout
        }
        const x = typeof m?.id === 'number' ? pending.get(m.id) : undefined
        if (!x) continue // a notification, or a request of the server's: none is answered
        pending.delete(m.id as number)
        if (m.error) x.rej(new Error(String(m.error.message ?? 'MCP server error')))
        else x.res(m.result ?? null)
      }
    }
  })()
  void p.exited.then((code) => {
    gone()
    // the whole tail redacted, then cut: a cut secret would no longer match
    const why = capRedacted(hide(err).trim().split('\n').at(-1)!, (s) => s, mcpLimits.errChars, 'tail')
    const e = `${def.command} exited (${code})${why ? `: ${why}` : ''}`
    for (const x of pending.values()) x.rej(unsure(x.method, e))
    pending.clear()
  })
  const write = (m: object) => {
    void p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
    void Promise.resolve(p.stdin.flush()).catch(() => {})
  }
  const req = (method: string, params: unknown, ms = mcpLimits.callMs) =>
    new Promise<unknown>((res, rej) => {
      const n = ++id
      const t = setTimeout(() => {
        pending.delete(n)
        rej(unsure(method, `${method}: no answer in ${ms / 1000} s`))
        p.kill()
      }, ms)
      pending.set(n, { method, res: (v) => (clearTimeout(t), res(v)), rej: (e) => (clearTimeout(t), rej(e)) })
      write({ id: n, method, ...(params !== undefined && { params }) })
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
  write({ method: 'notifications/initialized' })
  return { req: (m, x) => req(m, x), kill: () => p.kill() }
}

// defs: the host settings' servers; env: a server's env resolved, and the secret values in it (settings.ts mcpEnv);
// hide: redaction with every secret of this host and extra's (settings.ts redact); cwd: where they run.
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
      key: createHash('sha256')
        .update(JSON.stringify([def, e.env]))
        .digest('hex'),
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
