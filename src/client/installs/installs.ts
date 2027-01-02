// Hidden installs and updates as hostd's queue has them (host.ops, hostd/host-ops.ts), and duckdock's own (SELF), run
// here. Both frontends render from here: a queued one's row says so, a running one's spins, a failed one keeps its
// log for the log view. followOps keeps each host's ops; what follows an op's end (the toasts) is decided here once,
// with the frontend's steps, for its own ops and another client's alike.
import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { t } from '../../i18n/index.ts'
import { INSTALLABLE, type Updatable } from '../../install-cmd.ts'
import { lastState } from '../../lib/redraw.ts'
import { type AcpId, type HostOp, isAcpId, isV1, OP_DONE, type Tool, toolOn, type ToolStatus } from '../../protocol.ts'
import { acpName, agentsOf } from '../agents/acp.ts'
import type { OpAt } from '../domains/installs.ts'
import { ANSI } from '../format.ts'
import { clear, notify } from '../notices.ts'
import {
  peekStatus,
  peekUpdates,
  loadUpdates,
  readModels,
  readSettings,
  refreshStatus,
  report,
  scope,
} from '../scope.ts'
import { changed, msg } from '../store.ts'
import type { Client } from '../types.ts'
import { upgradeCmd } from './install.ts'

// A frontend's steps, one set for all its ops (followOps): a failed run's log shown (by its key), or the old way, in a
// terminal (the app's tab, the TUI suspended; its run: terminal below). After a success hostd's status is read again.
type Up = { via?: ToolStatus['via'] } | undefined
export type Steps = { log: (key: string) => void; term: (host: string, tool: Updatable, up: Up) => unknown }
// duckdock's own update's (selfUpgrade): done restarts or quits.
type Acts = { done: () => unknown; log: (key: string) => void; term: () => void }
// code: set once it failed; sudo: it stopped at sudo's password (SUDO_EXIT); queued: it waits behind another op of
// its host; terminal: it runs in the human's terminal, holding its host's queue. retry runs it hidden again, term the
// old way.
export type Install = {
  host: string
  tool: Updatable | 'duckdock'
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
// hostd's ops are the installs domain's (domains/installs.ts); an emit folds at once, so a read after it sees it.
const S = () => scope.read('installs')
// duckdock's own run, the one run here: a module value, not state, as it holds its steps and its log grows in place. A
// run dropped or replaced meanwhile is still the one its own steps write to.
let self: Install | undefined
let client: Pick<Client, 'call'> | undefined
let steps: Steps = { log: () => {}, term: () => {} }

// A tool as a text names it.
export const toolName = (x: Updatable | 'duckdock') => (isAcpId(x) ? acpName(x) : x)
export const installKey = (host: string, tool: Updatable) => `${host}/${tool}`
export function installOf(key: string): Install | undefined {
  if (key === SELF) return self
  const x = S().ops[key],
    tool = x?.op.tool
  if (!x || !tool || x.op.state === 'ok') return undefined
  const { host, op } = x,
    name = toolName(tool),
    up = op.kind === 'update' ? {} : undefined,
    k = op.kind === 'update' ? 'update' : 'install'
  const error =
    op.state === 'password'
      ? t('install.sudo', { tool: name, host })
      : t(`${k}.${op.state === 'missing' ? 'missing' : 'fail'}`, { tool: name, host, code: op.code ?? -1 })
  return {
    host,
    tool,
    up: op.kind === 'update',
    log: S().logs[key] ?? '',
    ...(OP_DONE.has(op.state) && { code: op.code ?? -1, sudo: op.state === 'password', error }),
    queued: op.state === 'queued',
    terminal: op.state === 'terminal',
    retry: () => (client ? install(client, host, tool, up) : Promise.resolve()),
    term: () => void (!installing(key) && (dropInstall(key), steps.term(host, tool, up))),
    show: () => steps.log(key),
  }
}
export const installing = (key: string) =>
  key === SELF ? self !== undefined && self.code === undefined : !OP_DONE.has(S().ops[key]?.op.state ?? 'ok')
// The log as text: a progress line's last state (\r), no terminal escapes.
export const logText = (s: string) =>
  s
    .split('\n')
    .map((l) => lastState(l).replace(ANSI, ''))
    .join('\n')
    .trimEnd()

// An op's end, once: ok, its toast, the update check's answer (hostd ran it again), the host's status read again;
// else its log read, then its toast: the log's, or at sudo's password the terminal's. A terminal run's end: no toast,
// its frontend tells it (terminal). quiet: one that ended before this client saw it (its connect): the log only.
async function ended(c: Pick<Client, 'call'>, key: string, host: string, op: HostOp, tool: Updatable, quiet: boolean) {
  const k = op.kind === 'update' ? 'update' : 'install'
  if (op.state === 'ok') {
    scope.emit('installs.done', { key, at: Date.now() }).catch(report)
    // the catalog's install wrote the agent into the host's settings
    if (isAcpId(tool))
      await readSettings(c.call, host)
        .then(() => readModels(c.call, host, tool))
        .catch(report)
    if (quiet) return
    notify(t(`${k}.ok`, { tool: toolName(tool), host }), 'ok', { cause: `install:${key}` })
    if (op.kind === 'update') await loadUpdates(c, host)
    return refreshStatus(c.call, host)
  }
  const log = await c.call(host, 'host.opLog', { key: op.key }).then(
    (r) => r.text,
    (e: unknown) => msg(e),
  )
  if (S().down.includes(host)) return // it went off line meanwhile: its return reads the log again
  scope.emit('installs.logged', { key, text: log.slice(-LOG_MAX) }).catch(report)
  changed()
  const x = installOf(key)
  if (!x?.error || quiet) return // dropped meanwhile, or a terminal run's
  notify(x.error, 'error', {
    act: { label: t(x.sudo ? 'install.openTerm' : 'install.showLog'), run: x.sudo ? x.term : x.show },
    cause: `install:${key}`,
  })
}
// A host's ops as hostd said them (host.ops, a hostOps event): an older answer changes nothing; one that ends toasts.
// One that ended before this client saw it (its first connect) ends quietly; a late answer of a host off line is dropped.
function take(c: Pick<Client, 'call'>, host: string, list: HostOp[]) {
  const s = S()
  if (s.down.includes(host)) return
  const ops = { ...s.ops }, // as the list changes them: a key twice in it sees the first
    set: Record<string, OpAt> = {},
    clear: string[] = [],
    now: string[] = []
  for (const op of list) {
    const tool = op.tool
    if (!tool) continue // a kit's run: its kit's page shows it
    const key = installKey(host, tool),
      cur = ops[key]?.op,
      was = cur ?? s.away[key]?.op
    now.push(key)
    if (cur && (op.at < cur.at || (op.at === cur.at && op.state === cur.state))) continue
    ops[key] = set[key] = { host, op }
    if (was?.state !== op.state && !OP_DONE.has(op.state)) clear.push(key)
    if (OP_DONE.has(op.state) && (!was || !OP_DONE.has(was.state)) && (was || op.state !== 'ok'))
      void ended(c, key, host, op, tool, !was || was.state === 'terminal')
  }
  // nothing new: no render (a host's connect reads an empty list)
  const moved =
    Object.keys(set).length > 0 || Object.entries(s.ops).some(([k, x]) => x.host === host && !now.includes(k))
  scope.emit('installs.took', { host, set, clear, now }).catch(report)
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
        const mine = (k: string) => S().ops[k]?.host === h.name
        const gone = Object.keys(S().ops).some(mine) || Object.keys(S().doneAt).some((k) => k.startsWith(`${h.name}/`))
        scope.emit('installs.lost', { host: h.name }).catch(report)
        if (gone) changed()
      } else if (!read.has(h.name)) {
        scope.emit('installs.back', { host: h.name }).catch(report)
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
export async function install(c: Pick<Client, 'call'>, host: string, tool: Updatable, up: Up) {
  if (installing(installKey(host, tool))) return
  client = c
  await c
    .call(host, 'tool.install', { tool, ...(up && { up: true }) })
    .catch((e: unknown) => notify(e, 'error', { cause: `install:${installKey(host, tool)}` }))
}

// followOps' client, for a row that no frontend hands one (outdated.ts).
export const opsClient = () => client

// An install or update in the human's terminal (run: the app's tab, the TUI suspended; its exit, -1 when it did not
// run), at the head of its host's queue: the queue waits for it (tool.terminal), and hostd says what it left
// (tool.terminalDone). lost: the terminal did not run.
export async function terminal(
  c: Pick<Client, 'call'>,
  host: string,
  tool: Updatable,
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
  self = r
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
  if (code === 0) return ((self = undefined), changed(), await acts.done(), true)
  Object.assign(r, { code, sudo: false })
  changed()
  return false
}
// The failed run dropped (its toast or log closed for good, or its terminal run taken): a host's op from hostd too.
export function dropInstall(key: string) {
  clear(`install:${key}`)
  if (key === SELF && self) return void ((self = undefined), changed())
  const x = S().ops[key]
  if (!x || !OP_DONE.has(x.op.state)) return
  scope.emit('installs.drop', { key }).catch(report)
  changed()
  void client?.call(x.host, 'host.opDrop', { key: x.op.key }).catch(() => {})
}

// The tools and agents of a host with a newer version and no update under way (versionLook's avail), for its Update
// all; tip: them with their versions.
export function newerOf(host: string) {
  const st = peekStatus(host)
  const list = st
    ? [...INSTALLABLE, ...agentsOf(host).filter(isAcpId)].flatMap((tool) => {
        const x = toolOn(st, tool),
          l = versionLook(host, tool, x)
        return l.state === 'avail' ? [{ tool, v: l.next, via: x?.via }] : []
      })
    : []
  return { list, tip: t('hostCard.update', { list: list.map((x) => `${toolName(x.tool)} ${x.v}`).join(', ') }) }
}
export const updateAll = (c: Pick<Client, 'call'>, host: string) =>
  Promise.all(newerOf(host).list.map(({ tool, via }) => install(c, host, tool, { via })))

// A tool to (re)install: missing, or still on a v1 where only v2 works (opencode).
export const toInstall = (tool: string, x: { version?: string | null } | null | undefined) =>
  !x || (isAgent(tool) && AGENT_TRAITS[tool].needsV2 && isV1(x.version))

// A tool's version on a host as both frontends show it: up to date (none), a newer one there (avail, tool.updates),
// its op queued or running (run; run.queued) or failed (fail, its error), just done (DONE_MS), missing, or on a v1
// where only v2 works. next: the version a run goes to; run: the op, for its log; channel: the release channel an
// agent's update follows (tool.updates channels).
type VersionState = 'none' | 'avail' | 'run' | 'done' | 'fail' | 'missing' | 'v2'
export function versionLook(
  host: string,
  tool: Tool | AcpId,
  x: { version?: string | null } | null | undefined,
  now = Date.now(),
) {
  const key = installKey(host, tool)
  const run = installOf(key)
  const s: VersionState = run
    ? run.code === undefined
      ? 'run'
      : 'fail'
    : now - (S().doneAt[key] ?? -Infinity) < DONE_MS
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
    channel: isAgent(tool) ? peekUpdates(host)?.channels?.[tool]?.channel : undefined,
    error: run?.code === undefined ? undefined : (run.error ?? t('install.exit', { code: run.code })),
    run,
    left: s === 'done' ? DONE_MS - (now - S().doneAt[key]!) : undefined, // till done ends
  }
}
