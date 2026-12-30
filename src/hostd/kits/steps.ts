// A kit's commands on this host (hostd/kits/run.ts): each runs into the kit's log, and a tool's run keeps its state here
// (queued, running, asks, failed, its time), over what is on the host (toolLook). An installer that waits for an
// answer is asks (KitAsk) till new output, and kit.answer writes the human's line to it.
import { Duration } from '../../lib/time.ts'
import { killGroup, userHome } from '../../node/proc.ts'
import { HostError, KIT_BUSY, KIT_LOG, type KitAsk, type KitTool, logTail, type Params } from '../../protocol.ts'
import { exec as run } from '../host-ops.ts'

export const PKG_MS = 15 * Duration.Minute // a package's install at most
// What a kit's command runs with: the host env, the kit's secrets in it, and what to redact.
export type KitEnv = { env: Record<string, string>; secrets: Record<string, string> }
// A tool's key in a run's states: a plugin's by its agent too (claude's and codex's askrubberduck@askrubberduck).
export const keyOf = (x: Pick<KitTool, 'kind' | 'name' | 'agent'>) =>
  x.agent ? `${x.kind}:${x.agent}:${x.name}` : `${x.kind}:${x.name}`

// A tool's state, the first rule that matches. host: what is on the host (ok, missing, conflict); run: what this hostd's
// runs keep of it (none: no run touched it).
//   1. a run holds it (queued, running, asks): the run's. An installer can put the command there before it ends.
//   2. the last run failed it: failed, till a new run clears it. A command there does not undo a failed install
//      (npm's bin, then its postinstall failed).
//   3. on the host: ok, with the last run's install time if a run installed it.
//   4. the last run wants an admin's password for it: that, till it is on the host (the human installs it in a terminal).
//   5. else what is on the host: missing, conflict.
export function toolLook(host: KitTool, run: KitTool | undefined): KitTool {
  if (run && KIT_BUSY.has(run.state)) return run
  if (run?.state === 'failed') return run
  if (host.state === 'ok') return run?.state === 'ok' ? run : host
  if (run?.state === 'password') return run
  return host
}

// A tool's install under way. step: a command of it (term: its form in a terminal), false once it failed. a: pw, sudo
// wants a password; code, its last failed command's (null: none ran).
export type KitTry = {
  step: (argv: string[], term?: string[]) => Promise<boolean>
  a: { pw: boolean; code: number | null }
}
export function createKitSteps(o: {
  lines: (extra: Record<string, string>) => [string, string][]
  changed: () => void
}) {
  const busy = new Map<string, Map<string, KitTool>>() // by kit: a tool's state past its presence (queued, failed…)
  const logs = new Map<string, string>()
  const said = new Map<string, number>() // by kit: the chars its log took in all, cut ones too
  const say = (kit: string, s: string) => {
    const l = (logs.get(kit) ?? '') + s
    logs.set(kit, l.length > KIT_LOG ? l.slice(-KIT_LOG) : l)
    said.set(kit, (said.get(kit) ?? 0) + s.length)
  }
  // The last line of the kit's log since from (a said count), the command lines left out: a failure's cause.
  const lastLine = (kit: string, from: number) => {
    const l = logs.get(kit) ?? ''
    return lastOf(l.slice(Math.max(0, l.length - ((said.get(kit) ?? 0) - from))))
  }
  const lastOf = (s: string) =>
    s
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .split(/\r?\n|\r/)
      .map((x) => x.trim())
      .filter((x) => x && !x.startsWith('$ '))
      .at(-1)
  const cut = (s: string) => s.slice(0, 200)
  // A failed command's cause: its exit code and its last line (from: the log's said count at its start).
  const causeOf = (kit: string, code: number | null, from: number) =>
    [code !== null && `exit ${code}`, lastLine(kit, from)].filter(Boolean).join(': ') || 'stopped'

  const live = new Map<string, Set<number>>() // by kit: its runs' process groups, for a drop to stop
  // The kits whose drop waits for its turn (kill, dropEnd): their runs start nothing more.
  const dropping = new Set<string>()
  const alive = (kit: string) => {
    if (dropping.has(kit)) throw new Error('it is being dropped')
  }
  // by kit: its run that asks now (tool: its kind:name, none: install.sh's), and the way to its pty
  const asking = new Map<string, { tool?: string; at: number; write: (s: string) => void }>()

  // argv to the kit's log, its process group the kit's (a drop kills it). Its exit code (null: not started, or killed).
  // ask: it runs in a pty, and its question goes there (tool: whose, for kit.answer; password: sudo asked for one).
  // out: its log's text first.
  const exec = (
    kit: string,
    argv: string[],
    cwd: string,
    env: KitEnv,
    ms: number,
    ask?: { tool?: string; to: (a: KitAsk | null) => void; password?: () => void; out?: (s: string) => string },
  ) => {
    alive(kit)
    return run(argv, {
      cwd,
      env: env.env,
      ms,
      say: (s) => say(kit, ask?.out ? ask.out(s) : s),
      lines: () => o.lines(env.secrets),
      group: live.get(kit) ?? (live.set(kit, new Set()), live.get(kit)!),
      ...(ask && {
        pty: {
          ask: (a, write) => {
            if (a && write) asking.set(kit, { ...(ask.tool && { tool: ask.tool }), at: a.at, write })
            else asking.delete(kit)
            ask.to(a)
          },
          ...(ask.password && { password: ask.password }),
        },
      }),
    })
  }
  // A tool's run in a pty: asks while it waits (argv: its run in a terminal there), running again on its output. pw:
  // sudo asked for a password; its end is password then (end). code, from: its last failed command's exit code and
  // the log's said count at that command's start (ran).
  const askOf = (name: string, x: KitTool, argv: string[]) => {
    const a = {
      tool: `${x.kind}:${x.name}`,
      argv,
      pw: false,
      from: said.get(name) ?? 0,
      code: 0 as number | null,
      to: (q: KitAsk | null) => mark(name, q ? { ...x, state: 'asks', ask: q, argv: a.argv } : x),
      password: () => void (a.pw = true),
    }
    return a
  }
  // A command of the tool's run: a failed one keeps its exit code and where its output starts (a later one runs on).
  const ran = async (name: string, a: ReturnType<typeof askOf>, go: () => Promise<number | null>) => {
    const from = said.get(name) ?? 0,
      code = await go()
    if (code !== 0) ((a.code = code), (a.from = from))
    return code
  }
  // A failed end's why: the failed command's exit code and its last line; all exited 0, the tool is still not there.
  const end = (name: string, x: KitTool, a: ReturnType<typeof askOf>, ok: boolean) => {
    if (a.pw) return mark(name, { ...x, state: 'password', argv: a.argv })
    if (ok) return mark(name, { ...x, state: 'ok' })
    const why =
      a.code === 0 ? 'the install ended with no error, and the tool is still not there' : causeOf(name, a.code, a.from)
    mark(name, { ...x, state: 'failed', why: cut(why) })
  }

  // A tool's new state: running takes its start (at; one that asked keeps it), an end its time (ms). Each but queued
  // goes to the clients at once: an end shows before the next tool starts.
  const mark = (name: string, x: KitTool) => {
    const m = busy.get(name) ?? (busy.set(name, new Map()), busy.get(name)!)
    const key = keyOf(x),
      was = m.get(key),
      at = was?.at,
      now = Date.now()
    const on = (s?: KitTool['state']) => s === 'running' || s === 'asks'
    m.set(
      key,
      on(x.state)
        ? { ...x, at: on(was?.state) ? at : now }
        : x.state === 'queued' || !at
          ? x
          : { ...x, at, ms: now - at },
    )
    if (x.state !== 'queued') o.changed()
  }

  // A queued tool its turn passes by (there by now, or a file not the kit's in its place): what the host has shows.
  const pass = (name: string, x: Pick<KitTool, 'kind' | 'name' | 'agent'>) => {
    const m = busy.get(name)
    if (m?.get(keyOf(x))?.state === 'queued') (m.delete(keyOf(x)), o.changed())
  }

  // A tool's install, one for every kind: passed by when it is there (unless to retry), else running, then go and its
  // end. go runs its commands (step: argv, and its form in a terminal); a text it returns is why it failed.
  async function tool(
    name: string,
    x: KitTool,
    t: {
      there: () => boolean
      retry: ReadonlySet<string>
      env: KitEnv
      argv: string[] // its run in a terminal
      go: (t: KitTry) => Promise<boolean | string>
    },
  ) {
    alive(name)
    if (t.there() && !t.retry.has(keyOf(x))) return pass(name, x)
    mark(name, x)
    const a = askOf(name, x, t.argv)
    const step: KitTry['step'] = async (argv, term) => {
      if (a.pw) return false
      if (term) a.argv = term
      return (await ran(name, a, () => exec(name, argv, userHome(), t.env, PKG_MS, a))) === 0
    }
    const r = await t.go({ step, a })
    if (typeof r !== 'string') return end(name, x, a, r && t.there())
    say(name, `${x.name}: ${r}\n`)
    mark(name, { ...x, state: 'failed', why: r })
  }

  return {
    alive,
    say,
    cut,
    causeOf,
    lastLine,
    lastOf,
    said: (kit: string) => said.get(kit) ?? 0,
    exec,
    mark,
    pass,
    tool,
    look: (name: string, host: KitTool) => toolLook(host, busy.get(name)?.get(keyOf(host))),
    // What the last run left goes but an installed tool's time. Returns the tools it failed: installed again.
    again: (name: string): ReadonlySet<string> => {
      const m = busy.get(name)
      const retry = new Set([...(m ?? [])].flatMap(([k, x]) => (x.state === 'failed' ? [k] : [])))
      m?.forEach((x, k) => x.state !== 'ok' && m.delete(k))
      return retry
    },
    // A run cut by an error: a tool it did not end failed, never queued or running for good.
    cutBy: (name: string, e: unknown): never => {
      busy
        .get(name)
        ?.forEach(
          (x) =>
            KIT_BUSY.has(x.state)
            && mark(name, { ...x, state: 'failed', why: cut(String((e as Error)?.message ?? e)) }),
        )
      throw e
    },
    kill: (name: string) => {
      dropping.add(name)
      live.get(name)?.forEach((pid) => killGroup(pid, 'SIGKILL'))
    },
    dropEnd: (name: string) => void dropping.delete(name),
    // kit.answer: the human's line to the kit's run that asks (protocol.ts).
    answer: (p: Params<'kit.answer'>) => {
      const a = asking.get(p.name)
      if (!a || a.tool !== p.tool || a.at !== p.at)
        throw new HostError('stale', `nothing of ${p.name} asks now; look again`)
      asking.delete(p.name)
      a.write(`${p.text}\n`)
      return {}
    },
    log: (name: string, tail?: number) => logTail(logs.get(name) ?? '', tail),
    drop: (name: string) => {
      busy.delete(name)
      logs.delete(name)
      said.delete(name)
    },
  }
}
export type KitSteps = ReturnType<typeof createKitSteps>
