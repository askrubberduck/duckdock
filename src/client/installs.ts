// Hidden installs and updates (client/install.ts): one run per host and tool, and duckdock's own (SELF). Both
// frontends render from here: a running one's row spins, a failed one keeps its log for the log view. It runs through
// Client.hidden: the app's a PTY through serve that no tab shows, the TUI's a spawn without a terminal. What follows
// the exit (installDone, the toasts) is decided here once.
import { AGENT_TRAITS, isAgent } from '../agents.ts'
import { t } from '../i18n/index.ts'
import { isV1, type ToolStatus } from '../protocol.ts'
import { installArgv, installDone, SUDO_EXIT, upgradeCmd, type Installable } from './install.ts'
import { ANSI, changed, loadUpdates, msg, notify, notifyAct, state } from './store.ts'
import type { Client } from './types.ts'

// The frontend's steps: done after a success (a retry's too), a failed run's log shown (by its key), or the old way,
// in a terminal (the app's tab, the TUI suspended).
export type Acts = { done: () => unknown; log: (key: string) => void; term: () => void }
// code: set once it failed; sudo: it stopped at sudo's password (SUDO_EXIT). retry runs it hidden again, term the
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
  retry: () => Promise<boolean>
  term: () => void
  show: () => void // its log view
}

export const SELF = 'self'
const LOG_MAX = 256 * 1024 // the log's tail kept
const DONE_MS = 5000 // how long a run's success shows
const runs = new Map<string, Install>(),
  done = new Map<string, number>(),
  doneAt = new Map<string, number>()
export const installKey = (host: string, tool: Installable) => `${host}/${tool}`
export const installOf = (key: string) => runs.get(key)
export const installing = (key: string) => runs.has(key) && runs.get(key)!.code === undefined
// How many runs succeeded on host: a page that shows its tools reads its status again when this moves.
export const installed = (host: string) => done.get(host) ?? 0
// The log as text: a progress line's last state (\r), no terminal escapes.
export const logText = (s: string) =>
  s
    .split('\n')
    .map((l) => (l.split('\r').findLast(Boolean) ?? '').replace(ANSI, ''))
    .join('\n')
    .trimEnd()

// Runs it, its output kept; resolves to its exit code (-1: the run failed, its error in the log). Its terminal run
// drops it first; not while a retry runs.
async function go(
  key: string,
  x: Omit<Install, 'log' | 'term'>,
  argv: string[],
  client: Pick<Client, 'hidden'>,
  acts: Acts,
) {
  const r: Install = { ...x, log: '', term: () => void (!installing(key) && (dropInstall(key), acts.term())) }
  runs.set(key, r)
  changed()
  const code = await client
    .hidden(x.host, argv, (s) => void (r.log = (r.log + s).slice(-LOG_MAX)))
    .catch((e) => ((r.log += `\n${msg(e)}`), -1))
  return { r, code }
}
const failed = (r: Install, code: number, error?: string, sudo = false) => (
  Object.assign(r, { code, error, sudo }),
  changed()
)

// A missing tool installed, or one updated (up: the way it was installed), hidden. Then hostd re-reads its login
// PATH and says whether the tool is there (installDone); after an update, hostd checks for updates again. Failed: an
// error toast with its log, or, stopped at sudo's password, with the terminal. Resolves true once installed.
export async function install(
  client: Pick<Client, 'call' | 'hidden'>,
  host: string,
  tool: Installable,
  up: { via?: ToolStatus['via'] } | undefined,
  acts: Acts,
): Promise<boolean> {
  const key = installKey(host, tool)
  if (installing(key)) return false
  const argv = await installArgv(client, host, tool, up, { hidden: true })
  if (!argv || installing(key)) return false // floorplan's argv waits on settings.get: a second click meanwhile
  const k = up ? 'update' : 'install'
  const retry = () => install(client, host, tool, up, acts)
  const show = () => acts.log(key)
  const { r, code } = await go(key, { host, tool, up: !!up, retry, show }, argv, client, acts)
  if (code === SUDO_EXIT) {
    const e = t('install.sudo', { tool, host })
    failed(r, code, e, true)
    notifyAct(e, 'error', t('install.openTerm'), r.term)
    return false
  }
  const res = await installDone(client, host, tool, code, !!up)
  if (res !== 'ok') {
    const e = t(`${k}.${res}`, { tool, host, code })
    failed(r, code, e)
    notifyAct(e, 'error', t('install.showLog'), show)
    return false
  }
  runs.delete(key)
  doneAt.set(key, Date.now())
  done.set(host, installed(host) + 1)
  notify(t(`${k}.ok`, { tool, host }), 'ok')
  if (up) await loadUpdates(client, host, true)
  await acts.done()
  return true
}

// A newer duckdock (latest) by brew, hidden, on this machine (local). Resolves true once installed: the frontend
// restarts or quits (acts.done). Failed: the update's own box shows it, with its log (no toast).
export async function selfUpgrade(
  client: Pick<Client, 'hidden'>,
  latest: string,
  brew: 'cask' | 'formula',
  acts: Acts,
) {
  if (installing(SELF)) return false
  const x: Omit<Install, 'log' | 'term'> = {
    host: 'local',
    tool: 'duckdock',
    up: true,
    version: latest,
    retry: () => selfUpgrade(client, latest, brew, acts),
    show: () => acts.log(SELF),
  }
  const { r, code } = await go(SELF, x, upgradeCmd(brew, { hidden: true }), client, acts)
  if (code === 0) return (runs.delete(SELF), changed(), await acts.done(), true)
  failed(r, code)
  return false
}
// The failed run dropped (its toast or log closed for good, or its terminal run taken).
export const dropInstall = (key: string) => void (runs.delete(key) && changed())

// A tool to (re)install: missing, or still on a v1 where only v2 works (opencode).
export const toInstall = (tool: string, x: { version?: string | null } | null | undefined) =>
  !x || (isAgent(tool) && AGENT_TRAITS[tool].needsV2 && isV1(x.version))

// A tool's version on a host as both frontends show it: up to date (none), a newer one there (avail, tool.updates),
// its hidden run going (run) or failed (fail, its error), just done (DONE_MS), missing, or on a v1 where only v2 works.
// next: the version a run goes to; run: the hidden run, for its log.
export type VersionState = 'none' | 'avail' | 'run' | 'done' | 'fail' | 'missing' | 'v2'
export function versionLook(
  host: string,
  tool: Installable,
  x: { version?: string | null } | null | undefined,
  now = Date.now(),
) {
  const key = installKey(host, tool)
  const run = runs.get(key)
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
          : state.updates.get(host)?.latest[tool]
            ? 'avail'
            : 'none'
  return {
    state: s,
    current: x?.version ?? undefined,
    next: state.updates.get(host)?.latest[tool],
    error: run?.code === undefined ? undefined : (run.error ?? t('install.exit', { code: run.code })),
    run,
    left: s === 'done' ? DONE_MS - (now - doneAt.get(key)!) : undefined, // till done ends
  }
}
