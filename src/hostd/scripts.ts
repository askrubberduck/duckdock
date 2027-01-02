// Project scripts: setup/teardown around a worktree's life, named run scripts, and their ports.
// Commands are read from the gated settings each time one starts, never cached from approval time.
import { type ChildProcess, spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'

import { redactStream } from '../lib/redact.ts'
import { Duration } from '../lib/time.ts'
import { exitOf, killGroup, psRows, runFile } from '../node/proc.ts'
import type {
  Notifications,
  Params,
  ProgramStatus,
  ProjectId,
  Result,
  ScriptState,
  SetupState,
  Workspace,
  WorkspaceId,
} from '../protocol.ts'
import { outlives, programStatus } from '../protocol.ts'
import type { Db } from './db.ts'
import { failedFiles } from './factory/policy/verdict.ts'
import { inside } from './path.ts'
import { type Broadcast, type Settings } from './settings/settings.ts'

// Mutable for tests.
// Ports: below the OS ephemeral ranges (Linux 32768+, macOS 49152+), so outgoing connections don't take them.
export const limits = {
  teardownMs: 1 * Duration.Minute,
  killMs: 5_000,
  logChars: 1 << 20,
  portFirst: 20000,
  portLast: 30000,
}
// Output notifications are batched per script for NOTE_MS, or until NOTE_CHARS: a client gets a burst
// in pieces it can take, not one message bigger than its send cap.
const NOTE_MS = 50
const NOTE_CHARS = 64 << 10
const PORTS = 10

interface Proc {
  ws: WorkspaceId
  name: string
  child: ChildProcess
  exited: Promise<number | null>
  stopped?: true // by the human or hostd: its exit code says nothing of the script
}

// Groups left running by a hostd that died without stopping them. A pgid can't be reused while its group
// exists, so members with it are ours unless a live leader started at another time (a new group). An empty start
// time: hostd died before its ps answered; the group is taken as ours.
// Agents' long-lived children (opencode serve, codex app-server) are recorded here too.
async function reap(db: Db) {
  const recs = db.scriptProcs()
  if (!recs.length) return
  const rows = (await psRows('lstart')) ?? [] // lstart: the process start time, whole seconds
  for (const r of recs) {
    const leader = rows.find((x) => x.pid === r.pgid)
    if (rows.some((x) => x.pgid === r.pgid) && (!leader || !r.started || leader.rest === r.started)) {
      killGroup(r.pgid, 'SIGKILL')
    }
    db.removeScriptProc(r.pgid)
  }
}

// Free on the wildcard and loopback addresses alike (a dev server binds either).
function free(port: number) {
  for (const hostname of ['0.0.0.0', '127.0.0.1']) {
    try {
      Bun.listen({ hostname, port, socket: { data() {} } }).stop(true)
    } catch {
      return false
    }
  }
  return true
}

type Step = { name: string; command?: string; cwd?: string; secrets: boolean }
// What runNamed runs: its shell and each step's command and cwd; each step's env is resolved as it starts. A result
// kept for a run keys on these and the env (factory/cut.ts tested).
export function namedRun(settings: Settings, project: ProjectId, names: readonly string[], fresh = false) {
  const sc = settings.effective(project).scripts
  const steps: Step[] = [
    ...(fresh && sc?.setup ? [{ name: 'setup', command: sc.setup, secrets: false }] : []),
    ...names.map((name) => ({ name, ...sc?.run?.[name], secrets: true })),
  ]
  return { shell: settings.shell(project), steps }
}

// The factory's runs of the project's own scripts ([factory] check, [factory.merge] and [factory.release] test): each
// [scripts.run.<name>] of names in dir, in order, within ms for them all; fresh (a checkout no workspace set up):
// [scripts.setup] first, without secrets as a workspace's. The first that fails (exit, timeout, a name the project
// lacks, a cwd outside dir) ends it: its name, how and its own output, redacted. tail: the whole output's end, redacted.
// cap: the limit a timeout names (a later part of one check runs in what is left of it). extra: env over each step's.
// failed.code: its exit code, null timed out, absent when it never ran.
export async function runNamed(
  settings: Settings,
  project: ProjectId,
  names: readonly string[],
  dir: string,
  ms: number,
  fresh = false,
  cap = ms,
  extra?: Record<string, string>,
): Promise<{ tail: string; failed?: { name: string; how: string; out: string; code?: number | null } }> {
  const { shell, steps } = namedRun(settings, project, names, fresh)
  return runSteps(settings, project, shell, steps, dir, ms, cap, extra)
}
export async function runSteps(
  settings: Settings,
  project: ProjectId,
  shell: string,
  steps: Step[],
  dir: string,
  ms: number,
  cap = ms,
  extra?: Record<string, string>,
): ReturnType<typeof runNamed> {
  const used: Record<string, string> = {}
  return stepsBy(
    steps,
    dir,
    ms,
    cap,
    (x) => settings.redact(x, used),
    async (s, cwd, left) => {
      const { env, secrets } = settings.scriptEnv(project, s.secrets)
      Object.assign(used, secrets)
      const o = await runFile([shell, '-lc', s.command], { cwd, env: { ...env, ...extra }, timeoutMs: left })
      return { code: o.code, out: o.stdout + o.stderr }
    },
  )
}
// The steps by run, which gives each one's output and exit code (null: timed out). The automations' sandbox has a run of
// its own (automation/actions.ts).
export async function stepsBy(
  steps: Step[],
  dir: string,
  ms: number,
  cap: number,
  clean: (s: string) => string,
  run: (s: Step & { command: string }, cwd: string, left: number) => Promise<{ code: number | null; out: string }>,
): ReturnType<typeof runNamed> {
  const end = Date.now() + ms,
    out: string[] = []
  const tail = () => clean(out.join('').trim()).slice(-4000)
  for (const s of steps) {
    let own = ''
    const fail = (how: string, code?: number | null) => ({
      tail: tail(),
      failed: { name: s.name, how, out: clean(own), ...(code !== undefined && { code }) },
    })
    if (!s.command) return fail('no such script in [scripts.run]')
    const cwd = resolve(dir, s.cwd ?? '.')
    if (!inside(dir, cwd)) return fail(`cwd escapes the checkout: ${s.cwd}`)
    const o = await run({ ...s, command: s.command }, cwd, Math.max(1, end - Date.now()))
    own = o.out
    out.push(own)
    if (o.code === null) return fail(`timed out after ${cap / 1000} s`, null)
    if (o.code !== 0) return fail(`exit ${o.code}`, o.code)
  }
  return { tail: tail() }
}

// A factory check: runNamed; a step that exits non-zero, whose own output names failed test files beyond doubt
// (failedFiles), has those files alone run once more by `bun test` in its cwd and env, then the names after it, all in
// what is left of the one cap ms. That pass is a flake: flaky, the files and their first run's `(fail)` lines. Else, a
// rerun that fails or no time left: the first run's failure, with code null if the rerun ran out of time. fresh: runNamed's.
export async function runCheck(
  settings: Settings,
  project: ProjectId,
  names: readonly string[],
  dir: string,
  ms: number,
  fresh = false,
): Promise<{
  tail: string
  failed?: { name: string; how: string; code?: number | null }
  flaky?: { file: string; fails: string[] }[]
}> {
  const end = Date.now() + ms,
    o = await runNamed(settings, project, names, dir, ms, fresh),
    at = o.failed ? names.indexOf(o.failed.name) : -1,
    step = at >= 0 ? namedRun(settings, project, [names[at]!]).steps[0] : undefined,
    files = step && o.failed!.how.startsWith('exit ') ? failedFiles(o.failed!.out) : []
  const left = () => end - Date.now()
  if (!step || !files.length || left() <= 0) return o
  const { env, secrets } = settings.scriptEnv(project, true),
    again = await runFile(
      [settings.shell(project), '-lc', 'exec bun test "$@"', 'bun', ...files.map((f) => `./${f.file}`)],
      { cwd: resolve(dir, step.cwd ?? '.'), env, timeoutMs: Math.max(1, left()) },
    )
  if (again.code) return o // it failed again, however late: no flake
  // the first run's failure, but nobody knows whether it is a flake: code null, as of any run out of time
  if (again.code === null || left() <= 0) return { ...o, failed: { ...o.failed!, code: null } }
  const rest = await runNamed(settings, project, names.slice(at + 1), dir, left(), false, ms)
  if (rest.failed) return rest
  const rerun = settings.redact((again.stdout + again.stderr).trim(), secrets)
  return { tail: [o.tail, rerun, rest.tail].filter(Boolean).join('\n').slice(-4000), flaky: files }
}

export function createScripts(db: Db, settings: Settings, broadcast: Broadcast) {
  const reaped = reap(db).catch(() => {}) // the records are read now, before anything new is recorded; stopAll waits
  // Records a process group (its leader's pid) for that reap; the returned release drops the record once it is gone.
  const recording = new Set<Promise<boolean>>() // stopAll waits for these: a stop right after a start keeps the record
  function track(pid: number) {
    db.addScriptProc(pid, '') // at once: a crash before ps answers still leaves the record
    const rec = psRows('lstart')
      .then((rows) => {
        const started = rows?.find((x) => x.pid === pid)?.rest
        if (started) db.addScriptProc(pid, started)
        return true
      })
      .catch(() => true) // the db closed meanwhile
    recording.add(rec)
    void rec.then(() => recording.delete(rec))
    return () =>
      void rec.then((ok) => {
        try {
          if (ok) db.removeScriptProc(pid)
        } catch {}
      })
  }
  const procs = new Map<string, Proc>() // "ws/name" -> running process
  // "ws/name" -> output; chunks with their total length, trimmed from the front past limits.logChars.
  const logs = new Map<string, { chunks: string[]; len: number; truncated: boolean }>()
  const codes = new Map<string, number | null>() // "ws/name" -> last exit
  const times = new Map<string, { startedAt: number; endedAt?: number }>() // "ws/name" -> last run's
  const closing = new Set<string>() // workspaces being removed: nothing new starts
  let shutting = false // stopAll began: nothing new starts
  const key = (ws: WorkspaceId, name: string) => `${ws}/${name}`
  // Workspace.running: run scripts only (setup and teardown show as Workspace.setup and the archive).
  const isRun = (name: string) => name !== 'setup' && name !== 'teardown'
  const runs = (ws: WorkspaceId) => [...procs.values()].filter((p) => p.ws === ws && isRun(p.name)).length
  // Workspace.scriptStatus: what its run scripts said of themselves (OSC 7501), by workspace, then name. A workspace
  // with none has no entry.
  const statuses = new Map<WorkspaceId, Map<string, ProgramStatus>>()
  const unsay = (ws: WorkspaceId, name: string) => {
    const m = statuses.get(ws)
    if (m?.delete(name) && !m.size) statuses.delete(ws)
  }
  const statusOf = (ws: WorkspaceId) => {
    const m = statuses.get(ws)
    return m && Object.fromEntries(m)
  }
  const withRuns = (w: Workspace): Workspace => {
    const n = runs(w.id),
      st = statusOf(w.id)
    return n || st ? { ...w, ...(n && { running: n }), ...(st && { scriptStatus: st }) } : w
  }
  const runsChanged = (ws: WorkspaceId) => {
    const w = db.workspace(ws)
    if (w) broadcast('workspace', withRuns(w))
  }
  const text = (k: string) => logs.get(k)?.chunks.join('') ?? ''

  // Output notifications not yet sent, by "ws/name"; all go out together, and before any scriptExit.
  const notes = new Map<string, Notifications['script']>()
  let timer: ReturnType<typeof setTimeout> | undefined
  function sendNotes() {
    clearTimeout(timer)
    timer = undefined
    for (const n of notes.values()) broadcast('script', n)
    notes.clear()
  }

  // Synchronous: callers allocate and insert the workspace row in one tick, so two creates can't
  // pick the same block (the unique index backs this up).
  function allocPort() {
    const used = new Set(db.ports())
    for (let p = limits.portFirst; p + PORTS - 1 <= limits.portLast; p += PORTS) {
      if (used.has(p)) continue
      let ok = true
      for (let i = 0; i < PORTS && ok; i++) ok = free(p + i)
      if (ok) return p
    }
    throw new Error(`no free block of ${PORTS} ports in ${limits.portFirst}-${limits.portLast}`)
  }
  // Workspaces created before ports existed get theirs on first use.
  const portOf = (w: Workspace) => {
    if (w.port !== undefined) return w.port
    const p = allocPort()
    db.setPort(w.id, p)
    return p
  }

  function append(ws: WorkspaceId, name: string, chunk: string) {
    const k = key(ws, name)
    const l = logs.get(k) ?? { chunks: [], len: 0, truncated: false }
    l.chunks.push(chunk)
    l.len += chunk.length
    if (l.len > limits.logChars) {
      while (l.len - l.chunks[0]!.length >= limits.logChars) l.len -= l.chunks.shift()!.length
      l.chunks[0] = l.chunks[0]!.slice(l.len - limits.logChars)
      l.len = limits.logChars
      l.truncated = true
    }
    logs.set(k, l)
    const n = notes.get(k)
    if (n) n.chunk += chunk
    else notes.set(k, { workspace: ws, name, chunk })
    if ((n?.chunk.length ?? chunk.length) >= NOTE_CHARS) sendNotes()
    else timer ??= setTimeout(sendNotes, NOTE_MS)
  }

  // Throws (bad cwd, missing secret, shutting down) before anything runs. withSecrets: false for
  // setup/teardown, which run without the user asking.
  function launch(w: Workspace, name: string, command: string, withSecrets: boolean, cwd?: string): Proc {
    if (shutting) throw new Error('hostd is shutting down')
    const k = key(w.id, name)
    const root = realpathSync(w.dir)
    let dir = root
    if (cwd !== undefined) {
      try {
        dir = realpathSync(resolve(root, cwd))
      } catch {
        throw new Error(`script ${name}: no such cwd ${cwd}`)
      }
      if (!inside(root, dir)) throw new Error(`script ${name}: cwd escapes the workspace: ${cwd}`)
    }
    const { env, secrets } = settings.scriptEnv(w.projectId, withSecrets)
    // Output is redacted line by line (a multi-line secret per line too), with every stored secret.
    const shell = settings.shell(w.projectId)
    logs.delete(k)
    codes.delete(k)
    const time: { startedAt: number; endedAt?: number } = { startedAt: Date.now() }
    times.set(k, time)
    const child = spawn(shell, ['-lc', command], {
      cwd: dir,
      detached: true, // own process group: stop kills everything it started
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...env,
        DUCKDOCK_WORKSPACE_NAME: w.name,
        DUCKDOCK_WORKSPACE_PATH: w.dir,
        DUCKDOCK_ROOT_PATH: w.repoPath,
        DUCKDOCK_BRANCH: w.branch ?? '',
        DUCKDOCK_PORT: String(portOf(w)),
      },
    })
    const pid = child.pid
    const release = pid ? track(pid) : () => {}
    const rests: (() => void)[] = [] // each stream's unterminated last line, once it ends
    unsay(w.id, name) // a run's status is its own
    // A run script's OSC 7501 reports: out of its log, into Workspace.scriptStatus (setup and teardown's are dropped).
    const said = (st: ProgramStatus | null) => {
      if (!isRun(name) || JSON.stringify(st ?? undefined) === JSON.stringify(statuses.get(w.id)?.get(name))) return
      if (!st) unsay(w.id, name)
      else statuses.set(w.id, (statuses.get(w.id) ?? new Map<string, ProgramStatus>()).set(name, st))
      runsChanged(w.id)
    }
    for (const stream of [child.stdout!, child.stderr!]) {
      // Whole lines, a line over 4 KB in pieces (lib/redact.ts).
      const push = redactStream(
        () => settings.secretLines(secrets),
        (s) => append(w.id, name, s),
      )
      const osc = programStatus()
      const feed = (d: string, end = false) => {
        const r = osc(d, end)
        push(r.text, end)
        if (r.status !== undefined) said(r.status)
      }
      const rest = () => feed('', true)
      rests.push(rest)
      stream.setEncoding('utf8')
      stream.on('data', (d: string) => feed(d))
      stream.on('end', rest)
    }
    let failed: string | undefined
    child.on('error', (e) => (failed = e.message))
    // close: exited and its output drained. A spawn error closes with a negative errno. Bun can lose
    // close (#41024, see node/proc.ts): once the whole group is gone, the poll ends it with the exit code if
    // that event came, else null, and flushes output whose end never came.
    const closed = new Promise<number | null>((res) => child.on('close', res))
    const exited = (pid ? exitOf({ pid, exited: closed }, true) : closed).then((code) => {
      rests.forEach((f) => f())
      if (failed) append(w.id, name, settings.redact(`${failed}\n`, secrets))
      const c = failed ? null : (code ?? child.exitCode)
      codes.set(k, c)
      time.endedAt = Date.now()
      if (procs.get(k) === p) {
        procs.delete(k)
        const st = statuses.get(w.id)?.get(name)
        if (st && !outlives(st)) unsay(w.id, name)
      }
      release()
      sendNotes()
      broadcast('scriptExit', { workspace: w.id, name, code: p.stopped ? null : c, ...time })
      runsChanged(w.id)
      return c
    })
    const p: Proc = { ws: w.id, name, child, exited }
    procs.set(k, p)
    runsChanged(w.id)
    return p
  }

  // Reported like a script that ran and failed, so the log says why.
  function tryLaunch(w: Workspace, name: 'setup' | 'teardown', command: string) {
    try {
      return launch(w, name, command, false)
    } catch (e) {
      logs.delete(key(w.id, name))
      append(w.id, name, `${(e as Error).message}\n`)
      codes.set(key(w.id, name), null)
      sendNotes()
      broadcast('scriptExit', { workspace: w.id, name, code: null })
      return null
    }
  }

  const kill = (p: Proc, sig: NodeJS.Signals) => killGroup(p.child.pid!, sig) // a gone one: a no-op
  async function stop(p: Proc) {
    p.stopped = true
    if (p.child.pid === undefined) return void (await p.exited)
    kill(p, 'SIGTERM')
    await Promise.race([p.exited, Bun.sleep(limits.killMs)])
    kill(p, 'SIGKILL') // stragglers in the group, or a leader that ignored SIGTERM
    await p.exited
  }

  const setSetup = (id: WorkspaceId, s: SetupState) => {
    db.setSetup(id, s)
    const w = db.workspace(id)
    if (w) broadcast('workspace', withRuns(w))
  }

  function startSetup(w: Workspace, cmd: string) {
    setSetup(w.id, { state: 'running' })
    const p = tryLaunch(w, 'setup', cmd)
    if (!p) return setSetup(w.id, { state: 'failed', code: null })
    void p.exited.then((code) => setSetup(w.id, { state: code === 0 ? 'ok' : 'failed', code }))
  }

  const mustWs = (id: WorkspaceId) => {
    const w = db.workspace(id)
    if (!w) throw new Error(`no workspace ${id}`)
    if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
    if (closing.has(id)) throw new Error(`workspace ${w.name} is being removed`)
    return w
  }

  return {
    allocPort,
    track,

    // After workspace.create; returns at once. A folder workspace is the project dir, already set up.
    setup(w: Workspace) {
      if (w.mode !== 'worktree') return
      let cmd: string | undefined
      try {
        cmd = settings.effective(w.projectId).scripts?.setup
      } catch {
        return // invalid trusted file: workspace.create already refused it
      }
      if (cmd) startSetup(w, cmd)
    },

    // Before workspace.remove's cleanup: stops everything running in it, then teardown (worktrees),
    // stopped after limits.teardownMs. Never throws: removal goes on regardless.
    async teardown(w: Workspace) {
      closing.add(w.id)
      await Promise.all([...procs.values()].filter((p) => p.ws === w.id).map(stop))
      if (w.mode !== 'worktree') return
      let cmd: string | undefined
      try {
        cmd = settings.effective(w.projectId).scripts?.teardown
      } catch (e) {
        return console.warn(`duckdock hostd: teardown of ${w.name} skipped: ${settings.errorText(w.projectId, e)}`)
      }
      if (!cmd) return
      const p = tryLaunch(w, 'teardown', cmd)
      if (!p)
        return console.warn(
          `duckdock hostd: teardown of ${w.name} failed to start: ${text(key(w.id, 'teardown')).trim()}`,
        )
      const done = await Promise.race([p.exited.then(() => true), Bun.sleep(limits.teardownMs).then(() => false)])
      if (!done) {
        console.warn(`duckdock hostd: teardown of ${w.name} timed out after ${limits.teardownMs / 1000}s; stopping it`)
        append(w.id, 'teardown', `\n[timed out after ${limits.teardownMs / 1000}s; stopped]\n`)
        await stop(p)
      } else if (codes.get(key(w.id, 'teardown')) !== 0) {
        console.warn(`duckdock hostd: teardown of ${w.name} exited ${codes.get(key(w.id, 'teardown'))}`)
      }
    },

    // The workspace row is gone (its port with it).
    forget(ws: WorkspaceId) {
      for (const m of [logs, codes, times]) for (const k of m.keys()) if (k.startsWith(`${ws}/`)) m.delete(k)
      statuses.delete(ws)
      closing.delete(ws)
    },

    async run(p: Params<'script.run'>): Promise<ScriptState> {
      const w = mustWs(p.workspace)
      const sc = settings.effective(w.projectId).scripts
      // Asked for, in a folder workspace too; still without secrets, like the run after workspace.create.
      if (p.name === 'setup') {
        if (!sc?.setup) throw new Error('project has no setup script')
        const x = procs.get(key(w.id, 'setup'))
        if (x) await stop(x)
        startSetup(mustWs(w.id), sc.setup)
        return {
          name: 'setup',
          command: sc.setup,
          default: false,
          running: procs.has(key(w.id, 'setup')),
          ...times.get(key(w.id, 'setup')),
        }
      }
      const runs = sc?.run ?? {}
      const names = Object.keys(runs)
      const name = p.name ?? names.find((n) => runs[n]!.default) ?? (names.length === 1 ? names[0] : undefined)
      if (name === undefined)
        throw new Error(names.length ? 'no default run script; pass name' : 'project has no run scripts')
      const s = Object.hasOwn(runs, name) ? runs[name]! : undefined
      if (!s) throw new Error(`no run script ${name}`)
      // Restart in this workspace; nonconcurrent: the only instance across the project's workspaces.
      const conflict = () =>
        [...procs.values()].find(
          (x) =>
            x.name === name
            && (x.ws === w.id || (sc?.runMode === 'nonconcurrent' && db.workspace(x.ws)?.projectId === w.projectId)),
        )
      for (let x; (x = conflict());) await stop(x)
      mustWs(w.id)
      launch(w, name, s.command, true, s.cwd)
      return {
        name,
        ...(s.title?.trim() && { title: s.title.trim() }),
        command: s.command,
        default: !!s.default,
        running: true,
        ...times.get(key(w.id, name)),
      }
    },

    async stop(p: Params<'script.stop'>) {
      const x = procs.get(key(p.workspace, p.name))
      if (x) await stop(x)
      return {}
    },

    list(p: Params<'script.list'>): Result<'script.list'> {
      const w = mustWs(p.workspace)
      const sc = settings.effective(w.projectId).scripts
      const runs = sc?.run ?? {}
      const names = new Set([
        ...Object.keys(runs),
        ...[...procs.values()].filter((x) => x.ws === w.id && isRun(x.name)).map((x) => x.name),
      ])
      return {
        run: [...names].map((name) => {
          const k = key(w.id, name)
          const title = runs[name]?.title?.trim()
          return {
            name,
            ...(title && { title }),
            command: runs[name]?.command ?? '',
            default: !!runs[name]?.default,
            running: procs.has(k),
            ...(codes.has(k) && { code: codes.get(k) }),
            ...times.get(k),
          }
        }),
      }
    },

    log(p: Params<'script.log'>): Result<'script.log'> {
      const w = db.workspace(p.workspace)
      if (!w) throw new Error(`no workspace ${p.workspace}`)
      const k = key(w.id, p.name ?? 'setup')
      return { text: text(k), truncated: logs.get(k)?.truncated ?? false }
    },

    running: () => procs.size,
    // The running scripts' processes, each its workspace and name (host.procs).
    pids: () =>
      new Map(
        [...procs.values()].flatMap((p) =>
          p.child.pid ? [[p.child.pid, { workspace: p.ws, name: p.name }] as const] : [],
        ),
      ),
    runningIn: (ws: WorkspaceId) => [...procs.values()].filter((p) => p.ws === ws).length,
    withRuns,

    stopAll() {
      shutting = true
      return Promise.all([...[...procs.values()].map(stop), ...recording, reaped])
    },
  }
}
export type Scripts = ReturnType<typeof createScripts>
