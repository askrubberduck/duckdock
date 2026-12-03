// Client prefs shared by the TUI and serve (for the web app): the loadout (and how the TUI notifies), in CONFIG/prefs.json on the
// machine running the client. Mock mode keeps it under the temp dir, never in the user's config.
import { renameSync, mkdirSync, readFileSync, rmSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

import { loadout } from '../client-schema.ts'
import { merge } from '../hostd/settings.ts'
import { dockSettings, type DockSettings, isObj, parse, trackersFile, type Trackers } from '../settings-schema.ts'
import type { BoardMarks } from './board.ts'
import { CONFIG, readHosts } from './hosts.ts'
import { LABS, type Lab } from './labs.ts'
import type { LastStore } from './last.ts'
import { tipsOn } from './look.ts'
import { normalize, type Slot } from './models.ts'
import type { Client } from './types.ts'

export { LABS, type Lab }

export const PREFS = join(process.env.DUCKDOCK_MOCK ? join(tmpdir(), 'duckdock-mock') : CONFIG, 'prefs.json')

// undefined: never set (seed it). A corrupt file counts as never set, and is logged.
export function readLoadout(file = PREFS, log: (s: string) => void = console.error): Slot[] | undefined {
  let p: { loadout?: unknown }
  try {
    p = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT')
      log(`${file}: ${(e as Error)?.message ?? e}; seeding the loadout again`)
    return
  }
  if (p?.loadout === undefined) return
  try {
    return parse(loadout, p.loadout, 'loadout')
  } catch (e) {
    log(`${file}: ${(e as Error).message}; seeding it again`)
  }
}

function write(file: string, text: string, mode?: number) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, text, { mode })
    renameSync(tmp, file) // atomic: a reader sees the old file or the new one
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  } // never left beside it, whole or cut (a moved panel's prefs: the client's)
}
const prefs = (file: string) => {
  try {
    const p = JSON.parse(readFileSync(file, 'utf8'))
    return p?.constructor === Object ? p : {}
  } catch {
    return {}
  }
}
export const writeLoadout = (loadout: Slot[], file = PREFS) =>
  write(file, JSON.stringify({ ...prefs(file), loadout: normalize(loadout) }, null, 2) + '\n')
// How the TUI calls the human to a chat off screen (tui/notify.ts): "notify": "off" | "bell"; else a desktop
// notification where the terminal shows one, the bell where not.
export type Notify = 'off' | 'bell' | 'notify'
const NOTIFY: Notify[] = ['off', 'bell', 'notify']
export const readNotify = (file = PREFS): Notify =>
  NOTIFY.includes(prefs(file).notify) ? prefs(file).notify : 'notify'
// The TUI's working line shows a tip unless "tips": false (look.ts tipsOn).
export const readTips = (file = PREFS) => tipsOn(prefs(file).tips)
// How a link opens, in the app and the TUI: asked each time, the system browser, or through the link's host (the
// system browser for the local one). openLinks: a chat's, a log's, a login's page, duckdock's own; openGitLinks: a PR,
// a CI check, a tracker's ticket.
export type OpenLinks = 'ask' | 'system' | 'host'
export const OPEN_LINKS: OpenLinks[] = ['ask', 'system', 'host']
export const readOpenLinks = (file = PREFS): OpenLinks =>
  OPEN_LINKS.includes(prefs(file).openLinks) ? prefs(file).openLinks : 'ask'
export const readOpenGitLinks = (file = PREFS): OpenLinks =>
  OPEN_LINKS.includes(prefs(file).openGitLinks) ? prefs(file).openGitLinks : 'ask'
// Through the host (Settings › General): which browser (browser.ts BROWSERS; absent, unknown or not installed: the
// first found) and its profile: one-time (removed when it closes), per host, or one shared by every host.
export const BROWSER_IDS = ['chrome', 'chromium', 'edge', 'brave']
export type BrowserProfile = 'once' | 'host' | 'shared'
export const BROWSER_PROFILES: BrowserProfile[] = ['once', 'host', 'shared']
export function readHostBrowser(file = PREFS): { browser?: string; profile: BrowserProfile } {
  const p = prefs(file)
  return {
    browser: BROWSER_IDS.includes(p.hostBrowser) ? p.hostBrowser : undefined,
    profile: BROWSER_PROFILES.includes(p.browserProfile) ? p.browserProfile : 'host',
  }
}
export const readLabs = (file = PREFS): Lab[] =>
  ((l) => (Array.isArray(l) ? LABS.filter((x) => l.includes(x)) : []))(prefs(file).labs)
// The TUI chat's status line (tui keys.ts statusSegs): its fields in order, the drop order when it does not fit.
// "statusLine": unknown names drop; missing or empty is the default, the line as it was before the list.
export const STATUS_FIELDS = [
  'model',
  'bg',
  'todos',
  'context',
  'limits',
  'cost',
  'age',
  'agent',
  'host',
  'permission',
  'branch',
  'tokens',
] as const
export type StatusField = (typeof STATUS_FIELDS)[number]
export const STATUS_DEFAULT: StatusField[] = ['model', 'bg', 'todos', 'context', 'limits', 'cost', 'age']
export function readStatusLine(file = PREFS): StatusField[] {
  const l: unknown = prefs(file).statusLine
  const f = Array.isArray(l) ? [...new Set(l.filter((x): x is StatusField => STATUS_FIELDS.some((n) => n === x)))] : []
  return f.length ? f : STATUS_DEFAULT
}
export const writeStatusLine = (fields: StatusField[], file = PREFS) => writePrefs({ statusLine: fields }, file)
export type Links = {
  openLinks?: OpenLinks
  openGitLinks?: OpenLinks
  hostBrowser?: string
  browserProfile?: BrowserProfile
  labs?: Lab[]
}
// Only the keys given (undefined ones would drop the file's).
export const writeLinks = (v: Links, file = PREFS) =>
  write(
    file,
    JSON.stringify(
      { ...prefs(file), ...Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) },
      null,
      2,
    ) + '\n',
  )

// serve --remote (serve/remote.ts): its port on 127.0.0.1, which `tailscale serve` fronts ("remotePort"), and the one
// page origin it lets in ("remoteOrigin", https://<node>.ts.net) and the one Tailscale login that may pair
// ("remoteLogin"); absent: what the panel's own tailnet node reports (serve/tsnode.ts). at ("remoteAt", the client's):
// the host alias the panel runs on (serve/panel.ts), absent: this machine. name ("remoteNode"): that node's hostname,
// the one address phones keep wherever it runs; absent: duckdock-<user>.
export function readRemote(file = PREFS): { port: number; origin?: string; login?: string; at?: string; name: string } {
  const p = prefs(file),
    s = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const name =
    s(p.remoteNode) && /^[a-z0-9][a-z0-9-]{0,62}$/.test(p.remoteNode)
      ? p.remoteNode
      : `duckdock-${
          userInfo()
            .username.toLowerCase()
            .replace(/[^a-z0-9-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 50) || 'panel'
        }`
  return {
    port: Number.isInteger(p.remotePort) && p.remotePort >= 0 && p.remotePort < 65536 ? p.remotePort : 7787,
    origin: s(p.remoteOrigin),
    login: s(p.remoteLogin),
    at: s(p.remoteAt),
    name,
  }
}
// The keys given; null drops one.
export const writePrefs = (v: Record<string, unknown>, file = PREFS) => {
  const p = { ...prefs(file), ...v }
  for (const k of Object.keys(v)) if (v[k] === null) delete p[k]
  write(file, JSON.stringify(p, null, 2) + '\n')
}
export const readPrefs = (file = PREFS): Record<string, unknown> => prefs(file)

// The hosts turned off ("off"): kept (an alias stays in hosts, its block in ssh_config), not connected to.
export const readOff = (file = PREFS): string[] =>
  ((o) => (Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string') : []))(prefs(file).off)
// ponytail: read-modify-write of prefs.json without a lock: two clients toggling hosts at once may lose one's change;
// a lock (hosts.ts editOwn's) if that is ever seen.
export const writeOff = (names: string[], file = PREFS) => writePrefs({ off: [...new Set(names)] }, file)
// The hosts a client connects to: "local" and the added ones, less those off.
export const hostNames = (file = PREFS) =>
  ((off) => ['local', ...readHosts()].filter((h) => !off.includes(h)))(readOff(file))
// A host turned off or back on, and the client's connection with it. Off: a local hostd is stopped held (its chats wait
// for the human's Deliver, its factory halted), after the off is written: from then no client starts one (conn.ts open);
// a remote one keeps running, headless. stop: the mock's own.
export async function setHostOn(
  name: string,
  on: boolean,
  client?: Pick<Client, 'addHost' | 'removeHost'>,
  stop = async () => void (await (await import('../hostd/bridge.ts')).shutdownHeld()),
) {
  const was = readOff()
  writeOff(on ? was.filter((h) => h !== name) : [...was, name])
  if (!on && name === 'local')
    await stop().catch((e: unknown) => {
      writeOff(was) // still running: not off
      throw e
    })
  await (on ? client?.addHost(name) : client?.removeHost(name))
}

// What the human read of a board and the labels muted (client/board.ts), the TUI's, by "host/projectId".
export function readBoardMarks(at: string, file = PREFS): BoardMarks {
  const b = prefs(file).board as Record<string, Partial<BoardMarks>> | undefined,
    m = b?.[at]
  return m && typeof m.read === 'object' && m.read !== null && Array.isArray(m.muted)
    ? (m as BoardMarks)
    : { read: {}, muted: [] }
}
export const writeBoardMarks = (at: string, m: BoardMarks, file = PREFS) =>
  writePrefs({ board: { ...(prefs(file).board as object | undefined), [at]: m } }, file)

// The TUI's last open chat (last.ts), beside the prefs.
export const lastFile = (file = join(dirname(PREFS), 'last.json')): LastStore => ({
  load: () => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {}
  },
  save: (l) => write(file, JSON.stringify(l)),
})
// Linear and Jira credentials (tickets.ts), beside the prefs: tokens, so only the user's to read. Read leniently: a repo
// map not of its shape drops whole (a field of it dropped could widen its listing), any other key off trackersFile's
// shape drops alone, each logged once. Missing counts as none set; unparseable too, but for trackers.set (refuse), whose
// save would erase it. log: none by default, the TUI's stderr is its screen; serve passes console.error.
export const TRACKERS = join(dirname(PREFS), 'trackers.json')
const logged = new Set<string>()
const repoMap = trackersFile.shape.repos.unwrap().valueType
export function readTrackers(file = TRACKERS, refuse = false, log: (s: string) => void = () => {}): Trackers {
  const say = (s: string) => !logged.has(s) && (logged.add(s), log(s))
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const dropped: string[] = []
    const repos = isObj(raw) && isObj(raw.repos) ? raw.repos : {}
    for (const [k, v] of Object.entries(repos))
      if (!repoMap.safeParse(v).success) (delete repos[k], dropped.push(`${file}.repos.${k}`))
    const c = parse(trackersFile, raw, file, dropped)
    if (dropped.length) say(`${file}: dropped ${dropped.join('; ')}`)
    return c
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return {}
    const why = `${file}: ${(e as Error)?.message ?? e}`
    if (refuse) throw new Error(`${why}: fix or remove it before saving trackers`)
    say(`${why}; read as no trackers set`)
    return {}
  }
}
// Whether trackers.json is there and reads: without one a client takes no tokens off the hosts (conn.ts syncOnce).
export const trackersKnown = (file = TRACKERS) => {
  try {
    return isObj(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return false
  }
}
export const writeTrackers = (c: Trackers, file = TRACKERS) => write(file, JSON.stringify(c, null, 2) + '\n', 0o600)

// The app layer (settings.dock), beside the prefs: what every host gets under its own settings. Read leniently, as
// trackers.json: a key off dockSettings' shape drops alone, logged once; one under permissions makes it unparseable. Missing (or blank) and unparseable are
// undefined, so nothing is sent: a push of none would wipe every host's copy (the settings forms offer to take one back,
// dockRead). dock.set (refuse) starts a missing one from none and throws on an unparseable one. Two clients with
// different files overwrite each other on the hosts: one human, the last connect wins.
export const DOCK = join(dirname(PREFS), 'dock.json')
export function readDock(file: string | undefined, refuse: true, log?: (s: string) => void): DockSettings
export function readDock(file?: string, refuse?: boolean, log?: (s: string) => void): DockSettings | undefined
export function readDock(file = DOCK, refuse = false, log: (s: string) => void = () => {}): DockSettings | undefined {
  const say = (s: string) => !logged.has(s) && (logged.add(s), log(s))
  try {
    const text = readFileSync(file, 'utf8')
    if (!text.trim()) return refuse ? {} : undefined
    const dropped: string[] = []
    const c = parse(dockSettings, JSON.parse(text), file, dropped)
    // a rule dropped alone could be a deny: the hosts keep the copy they have till it is fixed
    const rules = dropped.filter((x) => /\.permissions\b/.test(x))
    if (rules.length) throw new Error(rules.join('; '))
    if (dropped.length) say(`${file}: dropped ${dropped.join('; ')}`)
    return c
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return refuse ? {} : undefined
    const why = `${file}: ${(e as Error)?.message ?? e}`
    if (refuse) throw new Error(`${why}: fix or remove it before saving app settings`)
    say(`${why}; not sent to the hosts`)
    return undefined
  }
}
// Chats fold back-to-back steps into one line (transcript.ts collapse): unless dock.json says false.
export const readGroupSteps = (file = DOCK) => readDock(file)?.groupSteps !== false
// dock.json for the settings forms (serve's dock.get, the TUI): its layer ({} when missing or blank: then missing), or
// why it does not parse (then no form edits it).
export const dockRead = (file = DOCK): DockRead => {
  try {
    const dock = readDock(file, true)
    return readDock(file) === undefined ? { dock, missing: true } : { dock } // parsed: undefined is missing or blank
  } catch (e) {
    return { error: (e as Error).message }
  }
}
export type DockRead = { dock: DockSettings; missing?: true } | { error: string }
// A merge patch into dock.json (serve's dock.set, the TUI's All hosts), checked whole; refused when the file does not
// parse. ifEmpty (a host's copy taken back, takeFrom): refused too once the file has settings, whoever wrote them since.
export function patchDock(patch: unknown, file = DOCK, log?: (s: string) => void, ifEmpty = false): DockSettings {
  const was = readDock(file, true, log)
  if (ifEmpty && Object.keys(was).length)
    throw new Error(`${file} has app settings now: not replaced by a host's copy; reopen the settings to see them`)
  const c = parse(dockSettings, merge(was, patch), 'dock')
  write(file, JSON.stringify(c, null, 2) + '\n', 0o600) // as trackers.json: an env may hold a value
  return c
}

// fn on every change of the file, whoever wrote it.
// ponytail: stat polling (250ms); fs.watch on the dir if that lag ever matters.
export function watchLoadout(fn: () => void, file = PREFS) {
  const cb = () => fn()
  watchFile(file, { interval: 250 }, cb)
  return () => unwatchFile(file, cb)
}
