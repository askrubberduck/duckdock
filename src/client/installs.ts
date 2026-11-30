// Hidden installs and updates as hostd's queue has them (host.ops, hostd/host-ops.ts), and duckdock's own (SELF), run
// here. Both frontends render from here: a queued one's row says so, a running one's spins, a failed one keeps its
// log for the log view. followOps keeps each host's ops; what follows an op's end (the toasts) is decided here once,
// with the frontend's steps, for its own ops and another client's alike.
import { AGENT_TRAITS, isAgent } from '../agents.ts'
import { t } from '../i18n/index.ts'
import type { Installable } from '../install-cmd.ts'
import { type HostOp, isV1, OP_DONE, type ToolStatus } from '../protocol.ts'
import { upgradeCmd } from './install.ts'
import { peekUpdates, loadUpdates, refreshStatus } from './scope.ts'
import { ANSI, changed, msg, notify, notifyAct } from './store.ts'
import type { Client } from './types.ts'

// A frontend's steps, one set for all its ops (followOps): a failed run's log shown (by its key), or the old way, in a
// terminal (the app's tab, the TUI suspended; its run: terminal below). After a success hostd's status is read again.
type Up = { via?: ToolStatus['via'] } | undefined
export type Steps = { log: (key: string) => void; term: (host: string, tool: Installable, up: Up) => unknown }
// duckdock's own update's (selfUpgrade): done restarts or quits.
type Acts = { done: () => unknown; log: (key: string) => void; term: () => void }
// code: set once it failed; sudo: it stopped at sudo's password (SUDO_EXIT); queued: it waits behind another op of
// its host; terminal: it runs in the human's terminal, holding its host's queue. retry runs it hidden again, term the
// old way.
export type Install = {
  host: string
  tool: Installable | 'duckdock'
  up: boolean
  version?: string // duckdock's own: the version it updates to
  log: string
  code?: number
  sudo?: boolean
  error?: string // a failed run's message, its toast's text
  queued: boolean
  terminal: boolean
  retry: () => Promise<unknown>
  term: () => void
  show: () => void // its log view
}

export const SELF = 'self'
const LOG_MAX = 256 * 1024 // the log's tail kept
const DONE_MS = 5000 // how long a run's success shows
const self = new Map<string, Install>() // duckdock's own run, the one run here
const ops = new Map<string, { host: string; op: HostOp }>() // hostd's installs and updates, by installKey
const logs = new Map<string, string>() // a failed op's, from host.opLog
const doneAt = new Map<string, number>()
// A host off line: its ops not shown (#831), kept aside so its return's list ends the ones that ended meanwhile.
const down = new Set<string>()
const away = new Map<string, { host: string; op: HostOp }>()
let client: Pick<Client, 'call'> | undefined
let steps: Steps = { log: () => {}, term: () => {} }

export const installKey = (host: string, tool: Installable) => `${host}/${tool}`
export function installOf(key: string): Install | undefined {
  if (key === SELF) return self.get(key)
  const x = ops.get(key),
    tool = x?.op.tool
  if (!x || !tool || x.op.state === 'ok') return undefined
  const { host, op } = x,
    up = op.kind === 'update' ? {} : undefined,
    k = op.kind === 'update' ? 'update' : 'install'
  const error =
    op.state === 'password'
      ? t('install.sudo', { tool, host })
      : t(`${k}.${op.state === 'missing' ? 'missing' : 'fail'}`, { tool, host, code: op.code ?? -1 })
  return {
    host,
    tool,
    up: op.kind === 'update',
    log: logs.get(key) ?? '',
    ...(OP_DONE.has(op.state) && { code: op.code ?? -1, sudo: op.state === 'password', error }),
    queued: op.state === 'queued',
    terminal: op.state === 'terminal',
    retry: () => (client ? install(client, host, tool, up) : Promise.resolve()),
    term: () => void (!installing(key) && (dropInstall(key), steps.term(host, tool, up))),
    show: () => steps.log(key),
  }
}
export const installing = (key: string) =>
  key === SELF ? self.has(key) && self.get(key)!.code === undefined : !OP_DONE.has(ops.get(key)?.op.state ?? 'ok')
// The log as text: a progress line's last state (\r), no terminal escapes.
export const logText = (s: string) =>
  s
    .split('\n')
    .map((l) => (l.split('\r').findLast(Boolean) ?? '').replace(ANSI, ''))
    .join('\n')
    .trimEnd()

// An op's end, once: ok, its toast, the update check's answer (hostd ran it again), the host's status read again;
// else its log read, then its toast: the log's, or at sudo's password the terminal's. A terminal run's end: no toast,
// its frontend tells it (terminal). quiet: one that ended before this client saw it (its connect): the log only.
async function ended(
  c: Pick<Client, 'call'>,
  key: string,
  host: string,
  op: HostOp,
  tool: Installable,
  quiet: boolean,
) {
  const k = op.kind === 'update' ? 'update' : 'install'
  if (op.state === 'ok') {
    doneAt.set(key, Date.now())
    if (quiet) return
    notify(t(`${k}.ok`, { tool, host }), 'ok')
    if (op.kind === 'update') await loadUpdates(c, host)
    return refreshStatus(c.call, host)
  }
  const log = await c.call(host, 'host.opLog', { key: op.key }).then(
    (r) => r.text,
    (e: unknown) => msg(e),
  )
  if (down.has(host)) return // it went off line meanwhile: its return reads the log again
  logs.set(key, log.slice(-LOG_MAX))
  changed()
  const x = installOf(key)
  if (!x?.error || quiet) return // dropped meanwhile, or a terminal run's
  notifyAct(x.error, 'error', t(x.sudo ? 'install.openTerm' : 'install.showLog'), x.sudo ? x.term : x.show)
}
// A host's ops as hostd said them (host.ops, a hostOps event): an older answer changes nothing; one that ends toasts.
// One that ended before this client saw it (its first connect) ends quietly; a late answer of a host off line is dropped.
function take(c: Pick<Client, 'call'>, host: string, list: HostOp[]) {
  if (down.has(host)) return
  const now = new Set<string>()
  let moved = false // nothing new: no render (a host's connect reads an empty list)
  for (const op of list) {
    const tool = op.tool
    if (!tool) continue // a kit's run: its kit's page shows it
    const key = installKey(host, tool),
      cur = ops.get(key)?.op,
      was = cur ?? away.get(key)?.op
    now.add(key)
    if (cur && (op.at < cur.at || (op.at === cur.at && op.state === cur.state))) continue
    ops.set(key, { host, op })
    moved = true
    if (was?.state !== op.state && !OP_DONE.has(op.state)) logs.delete(key)
    if (OP_DONE.has(op.state) && (!was || !OP_DONE.has(was.state)) && (was || op.state !== 'ok'))
      void ended(c, key, host, op, tool, !was || was.state === 'terminal')
  }
  for (const [key, x] of ops) if (x.host === host && !now.has(key)) (ops.delete(key), logs.delete(key), (moved = true))
  for (const [key, x] of away) if (x.host === host) away.delete(key)
  if (moved) changed()
}

// Each host's ops: read at its connect, then kept by its hostOps events; a host's loss drops them till it is back (an
// answer of a host off line is not shown, #831). Each frontend calls it once, with its steps (s).
export function followOps(c: Pick<Client, 'call' | 'on' | 'hosts'>, s: Steps) {
  client = c
  steps = s
  const read = new Set<string>()
  const sync = () => {
    for (const h of c.hosts()) {
      if (!h.connected) {
        read.delete(h.name)
        down.add(h.name)
        let gone = false
        for (const [key, x] of ops)
          if (x.host === h.name) (away.set(key, x), ops.delete(key), logs.delete(key), (gone = true))
        for (const key of doneAt.keys()) if (key.startsWith(`${h.name}/`)) (doneAt.delete(key), (gone = true))
        if (gone) changed()
      } else if (!read.has(h.name)) {
        down.delete(h.name)
        read.add(h.name)
        void c.call(h.name, 'host.ops', {}).then(
          (l) => take(c, h.name, l),
          () => read.delete(h.name),
        )
      }
    }
  }
  const off = c.on(
    (u) => void (u.type === 'hostOps' ? take(c, u.host, u.ops) : u.type === 'hosts' && !u.change && sync()),
  )
  sync()
  return off
}

// A missing tool installed, or one updated (up: the way it was installed, as hostd finds it), hidden, as an op of the
// host's queue: one queued or running for it already takes no second. Resolves once hostd took it (its end: ended).
export async function install(c: Pick<Client, 'call'>, host: string, tool: Installable, up: Up) {
  if (installing(installKey(host, tool))) return
  client = c
  await c.call(host, 'tool.install', { tool, ...(up && { up: true }) }).catch((e: unknown) => notify(msg(e), 'error'))
}

// An install or update in the human's terminal (run: the app's tab, the TUI suspended; its exit, -1 when it did not
// run), at the head of its host's queue: the queue waits for it (tool.terminal), and hostd says what it left
// (tool.terminalDone). lost: the terminal did not run.
export async function terminal(
  c: Pick<Client, 'call'>,
  host: string,
  tool: Installable,
  up: boolean,
  run: (argv: string[]) => Promise<number>,
) {
  const { run: id, argv } = await c.call(host, 'tool.terminal', { tool, ...(up && { up: true }) })
  const code = await run(argv).catch(() => -1)
  const { state } = await c.call(host, 'tool.terminalDone', { tool, run: id, code })
  return { r: code === -1 ? 'lost' : state === 'failed' ? 'fail' : state, code } as const
}

// duckdock's own, run here: its output kept; resolves to its exit code (-1: the run failed, its error in the log). Its
// terminal run drops it first; not while a retry runs.
async function go(
  x: Omit<Install, 'log' | 'term' | 'queued' | 'terminal'>,
  argv: string[],
  c: Pick<Client, 'hidden'>,
  a: Acts,
) {
  const r: Install = {
    ...x,
    log: '',
    queued: false,
    terminal: false,
    term: () => void (!installing(SELF) && (dropInstall(SELF), a.term())),
  }
  self.set(SELF, r)
  changed()
  const code = await c
    .hidden(x.host, argv, (s) => void (r.log = (r.log + s).slice(-LOG_MAX)))
    .catch((e) => ((r.log += `\n${msg(e)}`), -1))
  return { r, code }
}

// A newer duckdock (latest) by brew, hidden, on this machine (local), not through hostd: it works with local's hostd
// off, and replaces hostd's binary. Resolves true once installed: the frontend restarts or quits (acts.done). Failed:
// the update's own box shows it, with its log (no toast).
export async function selfUpgrade(
  client: Pick<Client, 'hidden'>,
  latest: string,
  brew: 'cask' | 'formula',
  acts: Acts,
) {
  if (installing(SELF)) return false
  const x: Omit<Install, 'log' | 'term' | 'queued' | 'terminal'> = {
    host: 'local',
    tool: 'duckdock',
    up: true,
    version: latest,
    retry: () => selfUpgrade(client, latest, brew, acts),
    show: () => acts.log(SELF),
  }
  const { r, code } = await go(x, upgradeCmd(brew, { hidden: true }), client, acts)
  if (code === 0) return (self.delete(SELF), changed(), await acts.done(), true)
  Object.assign(r, { code, sudo: false })
  changed()
  return false
}
// The failed run dropped (its toast or log closed for good, or its terminal run taken): a host's op from hostd too.
export function dropInstall(key: string) {
  if (self.delete(key)) return void changed()
  const x = ops.get(key)
  if (!x || !OP_DONE.has(x.op.state)) return
  ops.delete(key)
  logs.delete(key)
  changed()
  void client?.call(x.host, 'host.opDrop', { key: x.op.key }).catch(() => {})
}

// A tool to (re)install: missing, or still on a v1 where only v2 works (opencode).
export const toInstall = (tool: string, x: { version?: string | null } | null | undefined) =>
  !x || (isAgent(tool) && AGENT_TRAITS[tool].needsV2 && isV1(x.version))

// A tool's version on a host as both frontends show it: up to date (none), a newer one there (avail, tool.updates),
// its op queued or running (run; run.queued) or failed (fail, its error), just done (DONE_MS), missing, or on a v1
// where only v2 works. next: the version a run goes to; run: the op, for its log.
export type VersionState = 'none' | 'avail' | 'run' | 'done' | 'fail' | 'missing' | 'v2'
export function versionLook(
  host: string,
  tool: Installable,
  x: { version?: string | null } | null | undefined,
  now = Date.now(),
) {
  const key = installKey(host, tool)
  const run = installOf(key)
  const s: VersionState = run
    ? run.code === undefined
      ? 'run'
      : 'fail'
    : now - (doneAt.get(key) ?? -Infinity) < DONE_MS
      ? 'done'
      : !x
        ? 'missing'
        : toInstall(tool, x)
          ? 'v2'
          : peekUpdates(host)?.latest[tool]
            ? 'avail'
            : 'none'
  return {
    state: s,
    current: x?.version ?? undefined,
    next: peekUpdates(host)?.latest[tool],
    error: run?.code === undefined ? undefined : (run.error ?? t('install.exit', { code: run.code })),
    run,
    left: s === 'done' ? DONE_MS - (now - doneAt.get(key)!) : undefined, // till done ends
  }
}
