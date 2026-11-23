// The host's one queue (protocol.ts tool.install): tool installs and updates, and the kits' applies, drops and runs
// (hostd/kits.ts), one at a time in order, so two never fight over a package manager's lock. An op lives in memory with
// its log (its last KIT_LOG bytes); each change goes to every client (hostOps). exec runs one command of an op.
import { homedir } from 'node:os'
import { join } from 'node:path'

import { installCmd, installResult, type Installable, SUDO_EXIT, updateCmd } from '../install-cmd.ts'
import { type HostOp, KIT_LOG, OP_DONE, type Params, type ToolStatus } from '../protocol.ts'
import { redactStream } from './redact.ts'

const BREW = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin']
const INSTALL_MS = 30 * 60_000 // an install or update at most
const KEPT = 50 // finished ops kept, the oldest dropped first

export const userHome = () => process.env.HOME || homedir()
export const binDir = () => join(userHome(), '.local', 'bin')
// What a command hostd runs finds: ~/.local/bin, hostd's PATH, brew's dirs.
export const runPath = () => [binDir(), ...(process.env.PATH ?? '').split(':'), ...BREW].filter(Boolean).join(':')
// A command hostd runs (sh, sudo, a manager, npm) by its path off ~/.local/bin: a kit's binary never stands in.
export const sys = (cmd: string) =>
  Bun.which(cmd, {
    PATH: [...(process.env.PATH ?? '').split(':'), ...BREW].filter((d) => d && d !== binDir()).join(':'),
  })
export const kill = (pid: number) => {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {} // gone
}

// say: the op's log; lines: what to redact from it; group: the run's process groups, for a stop to kill.
export type ExecOpts = {
  cwd: string
  env: Record<string, string>
  ms: number
  say: (s: string) => void
  lines: () => [string, string][]
  group?: Set<number>
}
// argv (its command by its path, sys), its output redacted to say, in its own process group: past ms the group is
// killed. Its exit code (null: it could not start, or was killed).
export async function exec(argv: string[], x: ExecOpts): Promise<number | null> {
  x.say(`$ ${argv.join(' ')}\n`)
  const push = redactStream(x.lines, x.say)
  const bin = sys(argv[0]!)
  if (!bin) return (push(`${argv[0]}: not found\n`, true), null)
  let timer: Timer | undefined
  try {
    const p = Bun.spawn([bin, ...argv.slice(1)], {
      cwd: x.cwd,
      env: { ...process.env, ...x.env, PATH: runPath() },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    })
    x.group?.add(p.pid)
    timer = setTimeout(() => {
      x.say(`killed after ${x.ms / 60_000} min\n`)
      kill(p.pid)
    }, x.ms)
    void p.exited.finally(() => x.group?.delete(p.pid))
    const read = async (r: ReadableStream<Uint8Array>) => {
      const dec = new TextDecoder()
      for await (const c of r) push(dec.decode(c, { stream: true }))
    }
    await Promise.all([read(p.stdout), read(p.stderr)])
    const code = await p.exited
    push('', true)
    return p.signalCode ? null : code
  } catch (e) {
    push(`${(e as Error).message}\n`, true)
    return null
  } finally {
    clearTimeout(timer)
  }
}

// An op's end as its run says it.
type End = Pick<HostOp, 'state' | 'code' | 'term'>
// env: an install's env (floorplan's: the claude home its chats get); status: the tool as host.status finds it;
// reload: hostd's login PATH read again; updated: the update check run again. exec: tests' fake.
export function createHostOps(o: {
  changed: (ops: HostOp[]) => void
  lines: () => [string, string][]
  env: (t: Installable) => Record<string, string>
  status: (t: Installable) => Promise<ToolStatus | null>
  reload: () => Promise<void>
  updated: () => Promise<unknown>
  exec?: typeof exec
}) {
  const run = o.exec ?? exec
  let chain: Promise<unknown> = Promise.resolve()
  // One call at a time, in order: a failed one does not stop the next.
  const serial = <T>(f: () => T | Promise<T>): Promise<T> => {
    const r = chain.then(f)
    chain = r.catch(() => {})
    return r
  }
  // logOf: an op whose log another module keeps (a kit's, kit-run.ts).
  const ops = new Map<string, { op: HostOp; log: string; logOf?: () => string }>()
  const list = () => [...ops.values()].map((r) => ({ ...r.op }))
  const set = (op: HostOp, x: Partial<HostOp>) => (Object.assign(op, x, { at: Date.now() }), o.changed(list()))

  // An op after what the queue holds; its run's end is its state. One of the key still queued or running is returned.
  function queue(
    base: Pick<HostOp, 'key' | 'kind' | 'tool' | 'kit'>,
    go: (say: (s: string) => void) => Promise<End>,
    logOf?: () => string,
  ) {
    const was = ops.get(base.key)
    if (was && !OP_DONE.has(was.op.state)) return was.op
    ops.delete(base.key) // the new one goes last
    const rec = { op: { ...base, state: 'queued' as HostOp['state'], at: Date.now() }, log: '', logOf }
    ops.set(base.key, rec)
    const done = [...ops.values()].filter((r) => OP_DONE.has(r.op.state))
    for (const r of done.slice(0, Math.max(0, done.length - KEPT))) ops.delete(r.op.key)
    o.changed(list())
    const say = (s: string) => void (rec.log = (rec.log + s).slice(-KIT_LOG))
    void serial(async () => {
      set(rec.op, { state: 'running' })
      const end = await go(say).catch((e: Error): End => (say(`${e.message}\n`), { state: 'failed', code: -1 }))
      set(rec.op, end)
    })
    return rec.op
  }

  // The hidden argv; at sudo's password, the terminal's (with floorplan's env as `env K=V`). Then the tool looked for
  // with a fresh PATH (installResult); after an update, the update check again before the op ends.
  async function install(t: Installable, up: boolean, say: (s: string) => void): Promise<End> {
    const env = o.env(t)
    const via = up ? (await o.status(t))?.via : undefined
    const argv = (hidden: boolean) => (up ? updateCmd(t, via, { hidden }) : installCmd(t, { hidden }))
    const hidden = argv(true)
    if (!hidden) return (say(`duckdock: ${t} has no update the way it was installed\n`), { state: 'failed', code: -1 })
    const code = (await run(hidden, { cwd: userHome(), env, ms: INSTALL_MS, say, lines: o.lines })) ?? -1
    if (code === SUDO_EXIT) {
      const pre = Object.entries(env).map(([k, v]) => `${k}=${v}`)
      return { state: 'password', code, term: [...(pre.length ? ['env', ...pre] : []), ...argv(false)!] }
    }
    await o.reload()
    const state = installResult(!!(await o.status(t)), code, up)
    if (up) await o.updated()
    return { state, code }
  }

  return {
    serial,
    queue,
    'tool.install': (p: Params<'tool.install'>) => ({
      key: queue({ key: p.tool, kind: p.up ? 'update' : 'install', tool: p.tool }, (say) =>
        install(p.tool, !!p.up, say),
      ).key,
    }),
    'host.ops': () => list(),
    'host.opLog': (p: Params<'host.opLog'>) => {
      const r = ops.get(p.key)
      if (!r) throw new Error(`no op ${p.key} on this host`)
      return { text: r.logOf?.() ?? r.log }
    },
    'host.opDrop': (p: Params<'host.opDrop'>) => {
      const r = ops.get(p.key)
      if (r && !OP_DONE.has(r.op.state)) throw new Error(`${p.key} is still ${r.op.state}`)
      if (r) (ops.delete(p.key), o.changed(list()))
      return {}
    },
  }
}
export type HostOps = ReturnType<typeof createHostOps>
