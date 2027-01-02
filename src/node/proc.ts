// Short-lived helper processes (git, tool probes, ssh) run to completion without trusting Bun's exit or pipe-EOF
// events: on macOS Bun can drop either (oven-sh/bun#41024, still in 1.4.4 canary), leaving the
// promise pending with the child long gone. Revert to plain Bun.spawn pipes once that is fixed.
// Output goes to files and sh writes the exit code to one; that file is what says "done".
import { dlopen, FFIType, ptr } from 'bun:ffi'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { AGENT_TRAITS, type AgentTraits } from '../agents.ts'
import { envOver } from '../lib/env-over.ts'
import { lineBuffer } from '../lib/lines.ts'
import { Duration } from '../lib/time.ts'
import { type AgentKind, type HostSettings, usesSecret } from '../protocol.ts'
import { mark } from './watchdog.ts'

// pollMs: settle's first look at rc; it backs off to 8 × pollMs.
export const procLimits = { pollMs: 1000, capMs: 10 * Duration.Minute, watchMs: 3000, scopeMs: 3000 }
// A command's exit code for "nothing now, ask again later" (sysexits.h EX_TEMPFAIL).
export const EX_TEMPFAIL = 75
// Completions noticed by the poll rather than the exit event: each is a lost (or late) event.
// onLost: hostd and serve log it; the TUI, whose screen stderr would garble, sets it quiet.
export const procStats = {
  polled: 0,
  onLost: (n: number) => console.error(`duckdock: exit event lost, caught by poll (#${n})`),
}

// The exit code sh wrote to rc, or null when sh died without writing one (killed, or over the cap).
export async function settle(
  rc: string,
  exited: Promise<unknown>,
  kill: () => void,
  capMs = procLimits.capMs,
): Promise<number | null> {
  let gone = false
  void exited.then(() => (gone = true))
  const deadline = Date.now() + capMs
  for (let wait = procLimits.pollMs; ; wait = Math.min(wait * 2, procLimits.pollMs * 8)) {
    const nap = Math.max(1, Math.min(wait, deadline - Date.now()))
    const woke = await Promise.race([exited.then(() => 'exit'), Bun.sleep(nap).then(() => 'poll')])
    const code = await readFile(rc, 'utf8').catch(() => '')
    if (code.endsWith('\n')) {
      // sh writes it after the command, before exiting
      if (woke === 'poll' && !gone) procStats.onLost(++procStats.polled)
      return Number(code)
    }
    if (gone) return null
    if (Date.now() > deadline) {
      kill()
      return null
    }
  }
}

// The process groups of runFile calls still in flight. The cap is a timer in this process: when it dies, killRunning
// is what stops them (tests call it on exit).
export const running = new Set<number>()
export function killRunning() {
  for (const pid of running) killGroup(pid, 'SIGKILL')
}

// pid's whole process group; orElse when that fails (no group of its own, or gone).
export function killGroup(pid: number, sig: NodeJS.Signals = 'SIGTERM', orElse?: () => void) {
  try {
    process.kill(-pid, sig)
  } catch {
    orElse?.()
  }
}

// Linux with a systemd user manager: argv in a scope of its own under that manager. The end of what started it (a
// login session at logout under KillUserProcesses, a unit that stops) then leaves it running. Else argv as it is.
// OOMPolicy=continue: the kernel's kill of one process for memory does not stop the rest of the scope. systemd before
// 253 refuses it for a scope and runs nothing, so a scope of `true` asks first (distributions backport: no version check).
const SCOPE = ['systemd-run', '--user', '--scope', '--quiet', '--collect']
const OOM = '--property=OOMPolicy=continue'
const succeeds = (argv: string[], timeout?: number) => {
  try {
    return Bun.spawnSync(argv, { stdout: 'ignore', stderr: 'ignore', timeout, killSignal: 'SIGKILL' }).exitCode === 0
  } catch {
    return false // no such command
  }
}
let manager: boolean | undefined
let oom: boolean | undefined
export function userScope(argv: string[]) {
  if (process.platform !== 'linux' || !Bun.which('systemd-run')) return argv
  manager ??= succeeds(['systemctl', '--user', 'show-environment'])
  if (!manager) return argv
  oom ??= succeeds([...SCOPE, OOM, 'true'], procLimits.scopeMs)
  return [...SCOPE, ...(oom ? [OOM] : []), ...argv]
}

// A free port of the OS's.
export function freePort() {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const port = s.port
  s.stop(true)
  return port
}

// Write to a child's piped stdin; a gone child ends its stdout too. The promise: once the child took it.
const noop = () => {}
export function pipeWrite(p: { stdin: Bun.FileSink }, b: string | Uint8Array): Promise<void> | undefined {
  try {
    void p.stdin.write(b)
    return Promise.resolve(p.stdin.flush()).then(noop, noop)
  } catch {} // gone: its stdout ends too
}

// p, or what late gives once ms have passed. No timer stays behind.
export const within = <T>(p: Promise<T>, ms: number, late: () => T): Promise<T> => {
  let t: Timer
  const timeout = new Promise<void>((r) => (t = setTimeout(r, Math.max(0, ms)))).then(late)
  return Promise.race([p, timeout]).finally(() => clearTimeout(t))
}
// p, or signal's reason once it is cut: p goes on.
export const untilCut = <T>(p: Promise<T>, signal: AbortSignal): Promise<T> => {
  const { promise, reject } = Promise.withResolvers<never>()
  const cut = () => reject(signal.reason as Error)
  if (signal.aborted) cut()
  signal.addEventListener('abort', cut)
  return Promise.race([p, promise]).finally(() => signal.removeEventListener('abort', cut))
}
// A send's promise, marked handled: its failure is reported as events too; the caller may still observe it.
export const quiet = <T>(p: Promise<T>) => (p.catch(() => {}), p)

// A stream's lines as they come, without their newline; an unterminated last one is dropped.
export async function* lines(stream: ReadableStream<Uint8Array>) {
  const buf = lineBuffer()
  const dec = new TextDecoder()
  for await (const chunk of stream) yield* buf.push(dec.decode(chunk, { stream: true }))
}

// The temp dirs of runFile calls in flight: a process that exits never reaches their finally, and macOS's cleaner takes
// the old files but leaves the dirs. A signal that nothing handles skips this, and so can a command still writing there.
const temps = new Set<string>()
process.on('exit', () => {
  for (const d of temps)
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {} // the exit goes on
})

// code: the command's exit status (a signalled command is 128+N, as sh reports it); null when sh itself
// died (the cap, or an outside kill). Detached, so a stopping hostd doesn't take these with it; they're
// short local calls. env: layered over hostd's, undefined unsets. timeoutMs: the cap for this call. signal: kills it
// as the cap would.
export async function runFile(
  argv: string[],
  o: {
    cwd?: string
    env?: Record<string, string | undefined>
    stdin?: string | Blob
    timeoutMs?: number
    signal?: AbortSignal
  },
) {
  const tmp = mkdtempSync(join(tmpdir(), 'duckdock-run-')) // sync: no exit between it and temps
  temps.add(tmp)
  const [out, err, rc, input] = ['out', 'err', 'rc', 'in'].map((f) => join(tmp, f)) as [string, string, string, string]
  try {
    if (typeof o.stdin === 'string') await writeFile(input, o.stdin)
    const p = Bun.spawn(['sh', '-c', 'rc=$1; shift; "$@"; echo $? > "$rc"', argv[0]!, rc, ...argv], {
      cwd: o.cwd,
      env: { ...process.env, ...o.env },
      stdin: o.stdin === undefined ? 'ignore' : typeof o.stdin === 'string' ? Bun.file(input) : o.stdin,
      stdout: Bun.file(out),
      stderr: Bun.file(err),
      detached: true, // own process group: the cap kills sh and what it runs
    })
    const kill = () => killGroup(p.pid, 'SIGKILL')
    running.add(p.pid)
    if (o.signal?.aborted) kill()
    o.signal?.addEventListener('abort', kill, { once: true })
    const code = await settle(rc, p.exited, kill, o.timeoutMs).finally(() => {
      running.delete(p.pid)
      o.signal?.removeEventListener('abort', kill)
    })
    const [stdout, stderr] = await Promise.all([readFile(out, 'utf8'), readFile(err, 'utf8')])
    return { code, stdout, stderr }
  } finally {
    await rm(tmp, { recursive: true, force: true })
    temps.delete(tmp)
  }
}

// Every process: pid, pgid and the last column asked for (it may hold spaces). -A, not -p: busybox has no -p.
// null when ps can't run (missing, failing). Async: a sync ps would stall hostd's event loop each tick.
export async function psRows(last: string): Promise<{ pid: number; pgid: number; rest: string }[] | null> {
  try {
    const r = await runFile(['ps', '-A', '-o', `pid=,pgid=,${last}=`], { timeoutMs: 30_000 })
    if (r.code !== 0) return null
    return r.stdout.split('\n').flatMap((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*\S)/.exec(l)
      return m ? [{ pid: Number(m[1]), pgid: Number(m[2]), rest: m[3]! }] : []
    })
  } catch {
    return null
  }
}

// Whether pid runs, asked without a process: a zombie counts as gone (an unreaped child is what a lost exit event
// leaves, and kill(pid, 0) still finds one). Linux reads /proc; macOS asks proc_pidinfo, which fails for a zombie
// as for a gone pid.
const mac =
  process.platform === 'darwin'
    ? dlopen('libc.dylib', {
        proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
        proc_listpids: { args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
      }).symbols
    : null
const BSDINFO = 136 // sizeof(struct proc_bsdinfo), PROC_PIDTBSDINFO = 3
// Linux: the fields after the command, from the state on (state ppid pgrp ...); null when gone.
const stat = (pid: number | string) => {
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)!.split(' ')
  } catch {
    return null
  }
}
const alive = (pid: number) =>
  mac
    ? mac.proc_pidinfo(pid, 3, 0n, ptr(new Uint32Array(BSDINFO / 4)), BSDINFO) === BSDINFO
    : (stat(pid)?.[0] ?? 'Z') !== 'Z'
// Whether a group has a running member, for this tick: Linux scans /proc once, macOS lists each group asked about.
function groupsNow(): (pgid: number) => boolean {
  if (mac) {
    const buf = new Int32Array(4096)
    return (pgid) =>
      [...buf.subarray(0, mac.proc_listpids(2, pgid, ptr(buf), buf.byteLength) / 4)].some((p) => p > 0 && alive(p)) // PROC_PGRP_ONLY
  }
  const live = new Set<number>()
  for (const d of readdirSync('/proc')) {
    const f = /^\d+$/.test(d) ? stat(d) : null
    if (f && f[0] !== 'Z') live.add(Number(f[2]))
  }
  return (pgid) => live.has(pgid)
}

// Every watcher each watchMs, while there are any.
interface Watcher {
  pid: number
  group: boolean
  gone: () => void
}
const watchers = new Set<Watcher>()
let ticker: ReturnType<typeof setInterval> | undefined
function unwatch(w: Watcher) {
  watchers.delete(w)
  if (watchers.size) return
  clearInterval(ticker)
  ticker = undefined
}
function tick() {
  mark('timer child watch')
  let groups: ((pgid: number) => boolean) | undefined
  for (const w of watchers) {
    if (w.group ? (groups ??= groupsNow())(w.pid) : alive(w.pid)) continue
    unwatch(w)
    w.gone()
  }
}

// Long-lived children: p's exit code from its exit event, or null once the poll finds it gone without one.
// group: wait for the child's whole process group (its exited waits for that too). One watch per p: a
// second call returns the first one's promise.
const exits = new WeakMap<object, Promise<number | null>>()
export function exitOf(p: { pid: number; exited: Promise<number | null> }, group = false): Promise<number | null> {
  let e = exits.get(p)
  if (e) return e
  e = new Promise((done) => {
    let seen = false
    // The event of a child that just exited may still be on its way; one coming later than pollMs after
    // the poll saw the child gone is dropped (its code with it).
    const w: Watcher = {
      pid: p.pid,
      group,
      gone: () =>
        setTimeout(() => {
          if (seen) return
          procStats.onLost(++procStats.polled)
          done(null)
        }, procLimits.pollMs).unref(),
    }
    watchers.add(w)
    if (!ticker) (ticker = setInterval(tick, procLimits.watchMs)).unref()
    void p.exited.then((c) => {
      seen = true
      unwatch(w)
      done(c)
    })
  })
  exits.set(p, e)
  return e
}

// The PATH of the user's login shell. hostd starts from `ssh host cmd` (no login shell: bash skips its profile and
// its .bashrc returns early, zsh reads only .zshenv) or from the desktop app, so agents in ~/.local/bin, nvm, bun
// and the like are missing from its own. Give it to a child's env: Bun ignores a later process.env.PATH. Read once, interactive and login as a terminal would (as VS Code Remote
// does), entries of the current PATH kept after it. The current PATH when the shell fails or takes over timeoutMs,
// and failed says why. 5 s where a start waits on it (the desktop kills a serve silent for 15 s); a read again in the
// background may wait longer (a loaded machine's rc files took over 5 s).
export async function loginPath(
  shell = process.env.SHELL || userInfo().shell,
  current = process.env.PATH ?? '',
  failed: (why: string) => void = () => {},
  timeoutMs = 5000,
): Promise<string> {
  if (!shell) return current
  const mark = '__duckdock_path__'
  const r = await runFile([shell, '-lic', `printf '\\n${mark}%s${mark}\\n' "$PATH"`], { timeoutMs }).catch(
    (e: Error) => e,
  )
  const got = r instanceof Error ? undefined : r.stdout.match(new RegExp(`${mark}(.*)${mark}`))?.[1]
  if (!got) {
    const why =
      r instanceof Error
        ? r.message
        : r.code === null
          ? `timed out after ${timeoutMs / 1000} s`
          : `exit ${r.code}: ${r.stderr.trim().split('\n').at(-1) ?? ''}`
    failed(`${shell} -lic gave no PATH (${why.slice(0, 200)})`)
    return current
  }
  const seen = new Set<string>()
  return [...got.split(':'), ...current.split(':')].filter((d) => d && !seen.has(d) && seen.add(d)).join(':')
}

// ~/.local/bin at the end of PATH when it exists: installers put tools there without always adding it to every
// shell's PATH (claude's only prints a hint; macOS shells don't add it).
export function withUserBin(path: string, home = homedir()) {
  const dir = join(home, '.local', 'bin')
  return existsSync(dir) && !path.split(':').includes(dir) ? `${path}:${dir}` : path
}
// hostd's PATH again, after an install it ran: Bun resolves bare names against the PATH it started with, so hostd's
// own lookups go through which() with the current one (or the PATH a child will run with).
export const reloadPath = async (log: (m: string) => void = () => {}) =>
  void (process.env.PATH = withUserBin(
    await loginPath(
      undefined,
      undefined,
      (why) => log(`duckdock hostd: login PATH not read, kept the current: ${why}`),
      15_000,
    ),
  ))
// Set in hostd's env by a start whose login shell gave no PATH: hostd reads it again itself.
export const PATH_STALE = 'DUCKDOCK_PATH_STALE'
export const which = (cmd: string, PATH = process.env.PATH ?? '') => Bun.which(cmd, { PATH })

export type Env = Record<string, string | undefined>
// A dir an env names: a ${secret:…} or relative one is no path.
const dirIn = (v: string | undefined) => (v && isAbsolute(v) && !usesSecret(v) ? v : undefined)
// $HOME, else hostd's own HOME.
export const userHome = (env: Env = process.env) => dirIn(env.HOME) ?? homedir()
// ~/x under the home; any other path as it is.
export const fromHome = (path: string) => (path.startsWith('~/') ? join(userHome(), path.slice(2)) : path)
// $XDG_CONFIG_HOME, else ~/.config: the XDG spec ignores an empty or relative one.
export const configHome = (env: Env = process.env) => dirIn(env.XDG_CONFIG_HOME) ?? join(userHome(env), '.config')
// $XDG_DATA_HOME, else ~/.local/share (xdg-basedir's, on macOS too).
export const dataHome = (env: Env = process.env) => dirIn(env.XDG_DATA_HOME) ?? join(userHome(env), '.local/share')

// The env an agent's chats get, as far as its home goes (dock.env names no home: none of it for one).
export const envOf = (
  s: HostSettings,
  a: AgentKind,
  shared: Record<string, string> = {},
): Record<string, string | undefined> => envOver({ process: process.env, shared, host: s, agent: a })
// An agent's home dir as env gives it (the host env over hostd's: envOver): its homeEnv's (a ${secret:…} one is no
// path), else its default under env's $HOME (homeDir) or config home (kit.config). The one rule for every agent dir.
export const agentHome = (a: AgentKind, env: Env) => {
  const t: AgentTraits = AGENT_TRAITS[a],
    v = env[t.homeEnv]
  if (v && !usesSecret(v)) return v
  if (t.homeDir) return join(userHome(env), t.homeDir)
  if (t.kit?.config) return join(configHome(env), t.kit.config)
  throw new Error(`${a} has no home dir of its own`) // agy: its kit has a dir (kit.dir), its history vendorData's
}
// Where its kits' parts go: a dir of its own under $HOME, else its home.
export const kitHome = (a: AgentKind, env: Env) => {
  const t: AgentTraits = AGENT_TRAITS[a]
  return t.kit?.dir ? join(userHome(env), t.kit.dir) : agentHome(a, env)
}

// Claude Code's global config (its login's profile, its user and local MCP servers): in $CLAUDE_CONFIG_DIR, else $HOME.
export const claudeJson = (env: Env) => join(env.CLAUDE_CONFIG_DIR || userHome(env), '.claude.json')

// Where opencode and agy keep their history, and agy its login, as env gives it. Tests point them away.
export const vendorData = {
  // OPENCODE_CONFIG_DIR (AGENT_TRAITS homeEnv) is its config, not this.
  opencode: (env: Env) => join(dataHome(env), 'opencode/opencode.db'),
  // agy 1.5.2 writes here whatever ANTIGRAVITY_APP_DATA_DIR or ANTIGRAVITY_GEMINI_DIR say (tried), and no doc names one.
  antigravity: (env: Env) => join(userHome(env), '.gemini/antigravity-cli/conversations'),
  // Its login file: the first on Linux, the other on macOS.
  agyLogins: (env: Env) =>
    ['antigravity-oauth-token-unified', 'antigravity-oauth-token'].map((f) =>
      join(userHome(env), '.gemini/antigravity-cli', f),
    ),
}

type Layer = Env | undefined
// Each path f gives for hostd's env and for each layer (host, agent, project, repo, chat) over it that sets one of vars,
// the env vars the path rests on. A layer with a ${secret:…} one has no known path.
const layered = (layers: Layer[], vars: string[], f: (e: Env) => string) => [
  ...new Set(
    [undefined, ...layers]
      .filter((e) => !e || (vars.some((k) => e[k]) && !vars.some((k) => usesSecret(e[k] ?? ''))))
      .map((e) => f({ ...process.env, ...e })),
  ),
]
// The agents' history roots: transcript dirs, opencode's DBs, agy's conversation dirs.
export const transcriptRoots = (layers: (a: AgentKind) => Layer[]) => {
  const home = (a: 'claude' | 'codex' | 'grok', sub: string) =>
    layered(layers(a), [AGENT_TRAITS[a].homeEnv, 'HOME'], (e) => join(agentHome(a, e), sub))
  return {
    claude: home('claude', 'projects'),
    codex: home('codex', 'sessions'),
    grok: home('grok', 'sessions'),
    opencode: layered(layers('opencode'), ['XDG_DATA_HOME', 'HOME'], vendorData.opencode),
    antigravity: layered(layers('antigravity'), ['HOME'], vendorData.antigravity),
  }
}
