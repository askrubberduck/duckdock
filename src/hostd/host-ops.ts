// The host's one queue (protocol.ts tool.install): tool installs and updates, and the kits' applies, drops and runs
// (hostd/kits/kits.ts), one at a time in order, so two never fight over a package manager's lock. An op lives in memory with
// its log (its last KIT_LOG bytes); each change goes to every client (hostOps). exec runs one command of an op.
import { join } from 'node:path'

import { installCmd, installResult, SUDO_EXIT, type Updatable, updateCmd } from '../install-cmd.ts'
import { redactStream, secretLines } from '../lib/redact.ts'
import { Duration } from '../lib/time.ts'
import { limits } from '../node/limits.ts'
import { killGroup, userHome } from '../node/proc.ts'
import {
  type DistTag,
  type HostOp,
  isAcpId,
  KIT_LOG,
  type KitAsk,
  OP_DONE,
  type Params,
  TERMINAL_MS,
  type ToolStatus,
} from '../protocol.ts'
import type { AcpInstall, createAcpRegistry } from './agents/acp-registry.ts'

const BREW = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin']
const INSTALL_MS = 30 * Duration.Minute // an install or update at most
const KEPT = 50 // finished ops kept, the oldest dropped first

export const binDir = () => join(userHome(), '.local', 'bin')
// What a command hostd runs finds: ~/.local/bin, hostd's PATH, brew's dirs.
export const runPath = () => [binDir(), ...(process.env.PATH ?? '').split(':'), ...BREW].filter(Boolean).join(':')
// A command hostd runs (sh, sudo, a manager, npm) by its path off ~/.local/bin: a kit's binary never stands in.
export const sys = (cmd: string) =>
  Bun.which(cmd, {
    PATH: [...(process.env.PATH ?? '').split(':'), ...BREW].filter((d) => d && d !== binDir()).join(':'),
  })

// say: the op's log; lines: what to redact from it; group: the run's process groups, for a stop to kill. pty: run it
// in a pseudo-terminal, an installer's question to ask (a KitAsk and write, its answer's way in; null: it goes on);
// password: sudo asked for one, and the run was killed.
type ExecOpts = {
  cwd: string
  env: Record<string, string>
  ms: number
  say: (s: string) => void
  lines: () => [string, string][]
  group?: Set<number>
  pty?: { ask: (a: KitAsk | null, write?: (s: string) => void) => void; password?: () => void }
}
// argv (its command by its path, sys), its output redacted to say, in its own process group: past ms the group is
// killed. Its exit code (null: it could not start, or was killed).
export async function exec(argv: string[], x: ExecOpts): Promise<number | null> {
  x.say(`$ ${argv.join(' ')}\n`)
  if (x.pty) return execPty(argv, x, x.pty)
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
      x.say(`killed after ${x.ms / Duration.Minute} min\n`)
      killGroup(p.pid, 'SIGKILL')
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

// A complete escape sequence at an ESC (CSI, OSC, a two-character one); a read can cut one.
const ESC_SEQ = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/
const SUDO_ASK = /^\[sudo\] password for |^Password:\s*$/ // sudo's prompt, a question's last line
const PROMPT_END = /[?:\])>›]\s*$/ // a prompt's end, on a line a CR redrew

// exec in a pseudo-terminal: its output still for limits.askIdleMs while it lives, and its last line not ended (an
// installer's `Continue? [y/N] `), is a question: ask gets its last lines (redacted) and the pty's write. New output
// ends it (ask null). A line a CR redrew (a spinner) is no question unless it ends as a prompt; sudo's password
// prompt is none either: the run is killed and password told. The log takes whole lines (a CR keeps a line's last
// redraw); an answer is redacted from it as a secret is (secretLines). While it asks, ms waits and askMs runs:
// unanswered for that long, the group is killed.
async function execPty(argv: string[], x: ExecOpts, pty: NonNullable<ExecOpts['pty']>): Promise<number | null> {
  let tail = ''
  const said: [string, string][] = []
  const lines = () => [...x.lines(), ...said]
  const push = redactStream(lines, (s) => (x.say(s), (tail = (tail + s).slice(-4096))))
  const bin = sys(argv[0]!)
  if (!bin) return (push(`${argv[0]}: not found\n`, true), null)
  let timer: Timer | undefined, idle: Timer | undefined, wait: Timer | undefined
  let asking = false,
    dead = false,
    pid = 0
  let carry = '', // an escape sequence or a CR that a read cut, for the next
    open = '', // the line not ended yet
    redrawn = false // a CR redrew open
  let left = x.ms,
    since = Date.now()
  const arm = () => {
    since = Date.now()
    timer = setTimeout(() => {
      x.say(`killed after ${x.ms / Duration.Minute} min\n`)
      killGroup(pid, 'SIGKILL')
    }, left)
  }
  const quiet = () => {
    clearTimeout(wait)
    if (!asking) return
    asking = false
    pty.ask(null)
    if (!dead) arm()
  }
  const take = (d: string) => {
    let s = carry + d
    carry = ''
    const e = s.lastIndexOf('\x1b')
    if (e >= 0 && s.length - e < 256 && !ESC_SEQ.test(s.slice(e))) ((carry = s.slice(e)), (s = s.slice(0, e)))
    if (s.endsWith('\r')) ((carry = `\r${carry}`), (s = s.slice(0, -1)))
    const ls = (open + Bun.stripANSI(s).replaceAll('\r\n', '\n')).split('\n')
    const last = ls.pop()!
    redrawn = ls.length ? last.includes('\r') : redrawn || last.includes('\r')
    open = last.slice(last.lastIndexOf('\r') + 1)
    for (const l of ls) push(`${l.slice(l.lastIndexOf('\r') + 1)}\n`)
    if (open.length > 4096) (push(open), (open = ''))
  }
  try {
    const dec = new TextDecoder()
    let eof!: () => void
    const closed = new Promise<void>((r) => (eof = r))
    const p = Bun.spawn([bin, ...argv.slice(1)], {
      cwd: x.cwd,
      env: { ...process.env, ...x.env, PATH: runPath(), NO_COLOR: '1', npm_config_progress: 'false' },
      detached: true,
      terminal: {
        cols: 120,
        rows: 40,
        data(_, d) {
          quiet()
          take(dec.decode(d, { stream: true }))
          clearTimeout(idle)
          idle = setTimeout(question, limits.askIdleMs)
        },
        exit: () => eof(),
      },
    })
    pid = p.pid
    const question = () => {
      const last = open.trim()
      if (dead || p.exitCode !== null || p.signalCode || !last || (redrawn && !PROMPT_END.test(last))) return
      if (SUDO_ASK.test(last)) {
        dead = true
        x.say(`\n${last}\nsudo wants a password; killed\n`)
        pty.password?.()
        return killGroup(pid, 'SIGKILL')
      }
      // the open line redacted on its own: the log's stream keeps its hold
      let q = ''
      redactStream(lines, (s) => (q += s))(open, true)
      clearTimeout(timer)
      left -= Date.now() - since
      asking = true
      const text = (tail + q).split('\n').slice(-6).join('\n').trim()
      pty.ask({ text, at: Date.now() }, (s) => {
        said.push(...secretLines({ ANSWER: s.trimEnd() }))
        p.terminal!.write(s)
      })
      wait = setTimeout(() => {
        dead = true
        x.say(`\nno answer in ${limits.askMs / Duration.Minute} min; killed\n`)
        killGroup(pid, 'SIGKILL')
      }, limits.askMs)
    }
    x.group?.add(p.pid)
    arm()
    void p.exited.finally(() => x.group?.delete(p.pid))
    const code = await p.exited
    // its last output: the pty's end, or a moment when a child it left holds the pty
    await Promise.race([closed, Bun.sleep(200)])
    p.terminal!.close()
    push(open, true)
    return p.signalCode ? null : code
  } catch (e) {
    push(`${(e as Error).message}\n`, true)
    return null
  } finally {
    dead = true
    quiet()
    clearTimeout(timer)
    clearTimeout(idle)
  }
}

// An op's end as its run says it.
type End = Pick<HostOp, 'state' | 'code'>
// env: an install's env (floorplan's: the claude home its chats get); status: the tool as host.status finds it;
// reload: hostd's login PATH read again; updated: the update check run again; tag: the npm dist-tag an npm update
// installs (agents/updates.ts readChannel); acp: the catalog's install or update of an agent over ACP. exec, termMs: tests' fake and bound.
export function createHostOps(o: {
  changed: (ops: HostOp[]) => void
  lines: () => [string, string][]
  env: (t: Updatable) => Record<string, string>
  status: (t: Updatable) => Promise<ToolStatus | null>
  reload: () => Promise<void>
  updated: () => Promise<unknown>
  tag: (t: Updatable) => Promise<DistTag>
  acp: ReturnType<typeof createAcpRegistry>['plan']
  exec?: typeof exec
  termMs?: number
}) {
  const run = o.exec ?? exec
  // One run at a time, in order: a failed one does not stop the next. A front one (a terminal run) goes before every
  // queued one but the front ones queued before it.
  const pending: { f: () => Promise<void>; front: boolean }[] = []
  let busy = false
  async function pump() {
    if (busy) return
    busy = true
    for (let x; (x = pending.shift());) await x.f()
    busy = false
  }
  const serial = <T>(f: () => T | Promise<T>, front = false): Promise<T> =>
    new Promise<T>((res, rej) => {
      const x = { f: () => Promise.resolve().then(f).then(res, rej), front }
      const at = front ? pending.findIndex((y) => !y.front) : -1
      pending.splice(at < 0 ? pending.length : at, 0, x)
      void pump()
    })
  // logOf: an op whose log another module keeps (a kit's, kits/run.ts).
  const ops = new Map<string, { op: HostOp; log: string; logOf?: () => string }>()
  const list = () => [...ops.values()].map((r) => ({ ...r.op }))
  const set = (op: HostOp, x: Partial<HostOp>) => (Object.assign(op, x, { at: Date.now() }), o.changed(list()))

  // An op after what the queue holds; its run's end is its state. One of the key still queued or running is returned.
  // terminal: at the queue's head, its state terminal while it runs (the human's terminal has it).
  function queue(
    base: Pick<HostOp, 'key' | 'kind' | 'tool' | 'kit'>,
    go: (say: (s: string) => void) => Promise<End>,
    logOf?: () => string,
    terminal = false,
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
      set(rec.op, { state: terminal ? 'terminal' : 'running' })
      const end = await go(say).catch((e: Error): End => (say(`${e.message}\n`), { state: 'failed', code: -1 }))
      set(rec.op, end)
    }, terminal)
    return rec.op
  }

  // The argv, hidden or the terminal's (floorplan's env as `env K=V`), null where there is none.
  async function argvOf(t: Updatable, up: boolean) {
    const env = o.env(t)
    const via = up ? (await o.status(t))?.via : undefined
    const own = isAcpId(t) ? await o.acp(t, up ? { via } : undefined) : null
    if (own) return { env: {}, hidden: own.argv(true), term: own.argv(false), settle: own.settle }
    const tag = via?.by === 'npm' ? await o.tag(t) : undefined
    const argv = (hidden: boolean) =>
      up ? updateCmd(t, via, { hidden, tag }) : isAcpId(t) ? null : installCmd(t, { hidden })
    const pre = Object.entries(env).map(([k, v]) => `${k}=${v}`)
    const term = argv(false)
    return { env, hidden: argv(true), term: term && [...(pre.length ? ['env', ...pre] : []), ...term] }
  }
  // The tool looked for with a fresh PATH (installResult); after an update, the update check again before the op ends.
  async function result(t: Updatable, up: boolean, code: number, settle?: AcpInstall['settle']) {
    await o.reload()
    await settle?.(code)
    const state = installResult(!!(await o.status(t)), code, up || t === 'chrome') // another browser there hides no failure
    if (up) await o.updated()
    return { state, code }
  }
  const none = (t: Updatable) => `duckdock: ${t} has no update the way it was installed`

  // The hidden argv; at sudo's password it ends as password: the human's terminal run (tool.terminal) is its own op.
  async function install(t: Updatable, up: boolean, say: (s: string) => void): Promise<End> {
    const { env, hidden, settle } = await argvOf(t, up)
    if (!hidden) return (say(`${none(t)}\n`), { state: 'failed', code: -1 })
    const code = (await run(hidden, { cwd: userHome(), env, ms: INSTALL_MS, say, lines: o.lines })) ?? -1
    if (code !== SUDO_EXIT) return result(t, up, code, settle)
    await settle?.(code)
    return { state: 'password', code }
  }

  // A terminal run waits for its tool.terminalDone, at most termMs: past it the op fails and the queue goes on. run:
  // its random id, so a late done of an expired run (or one from before a restart) ends no later one of the tool.
  // ponytail: a client gone mid-way holds the queue that long; tie it to the connection if it bites.
  type Term = {
    run: string
    up: boolean
    timer: Timer
    say: (s: string) => void
    end: (e: End) => void
    settle?: AcpInstall['settle']
  }
  const terms = new Map<Updatable, Term>()
  const termMs = o.termMs ?? TERMINAL_MS
  function terminal(p: Params<'tool.terminal'>) {
    const was = ops.get(p.tool)
    if (was && !OP_DONE.has(was.op.state)) throw new Error(`${p.tool} is still ${was.op.state}`)
    const up = !!p.up
    return new Promise<{ key: string; run: string; argv: string[] }>((res, rej) => {
      const op = queue(
        { key: p.tool, kind: up ? 'update' : 'install', tool: p.tool },
        async (say) => {
          const { term: argv, settle } = await argvOf(p.tool, up).catch((e: Error) => (rej(e), Promise.reject(e)))
          if (!argv) return (rej(new Error(none(p.tool))), say(`${none(p.tool)}\n`), { state: 'failed', code: -1 })
          say(`$ ${argv.join(' ')} (in the human's terminal)\n`)
          return new Promise<End>((end) => {
            const timer = setTimeout(() => {
              terms.delete(p.tool)
              say(`no end of the terminal run in ${termMs / Duration.Minute} min\n`)
              end({ state: 'failed', code: -1 })
              void settle?.(-1)
            }, termMs)
            const run = crypto.randomUUID()
            terms.set(p.tool, { run, up, timer, say, end, ...(settle && { settle }) })
            res({ key: op.key, run, argv })
          })
        },
        undefined,
        true,
      )
    })
  }

  return {
    serial,
    queue,
    'tool.install': (p: Params<'tool.install'>) => ({
      key: queue({ key: p.tool, kind: p.up ? 'update' : 'install', tool: p.tool }, (say) =>
        install(p.tool, !!p.up, say),
      ).key,
    }),
    // tool.terminal and tool.terminalDone, see protocol.ts.
    'tool.terminal': terminal,
    'tool.terminalDone': async (p: Params<'tool.terminalDone'>) => {
      const w = terms.get(p.tool)
      if (w?.run !== p.run) throw new Error(`${p.tool} has no terminal run ${p.run}`)
      terms.delete(p.tool)
      clearTimeout(w.timer) // before the awaits: a late bound would end the op twice
      const end = await result(p.tool, w.up, p.code, w.settle).catch(
        (e: Error) => (w.say(`${e.message}\n`), { state: 'failed' as const, code: p.code }),
      )
      w.end(end)
      return { state: end.state }
    },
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
