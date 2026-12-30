// Client prefs shared by the TUI and serve (for the web app): the loadout (and how the TUI notifies), in CONFIG/prefs.json on the
// machine running the client. Mock mode keeps it under the temp dir, never in the user's config.
import { existsSync, renameSync, mkdirSync, readFileSync, rmSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { langOf, t } from '../i18n/index.ts'
import { LABS, sharedLabs, type Lab } from '../lib/labs.ts'
import { withLockSync } from '../node/flock.ts'
import { merge } from '../node/settings-layers.ts'
import { BROWSER_IDS } from '../protocol/screen.ts'
import { steersOn } from '../protocol/turn.ts'
import { loadout } from '../schema/client.ts'
import {
  dockSettings,
  type DockSettings,
  isObj,
  parse,
  repoEntry,
  trackersFile,
  type Trackers,
} from '../schema/settings.ts'
import { normalize, type Slot } from './agents/models.ts'
import type { BoardMarks, MarksStore } from './board/board.ts'
import { CONFIG, HOSTS, readHosts } from './hosts/hosts.ts'
import type { LastStore } from './last.ts'
import { BROWSER_PROFILES, type BrowserProfile, OPEN_LINKS, type OpenLinks, PREF_LANGS, type PrefLang } from './look.ts'
import type { Client } from './types.ts'

export { type Lab }
export type { BrowserProfile, OpenLinks, PrefLang }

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
// A setting of one of these values, else its default.
const oneOf = <T>(all: readonly T[], v: unknown, or: T) => all.find((x) => x === v) ?? or
export const writeLoadout = (loadout: Slot[], file = PREFS) => writePrefs({ loadout: normalize(loadout) }, file)
// How the TUI calls the human to a chat off screen (tui/notify.ts): "notify": "off" | "bell"; else a desktop
// notification where the terminal shows one, the bell where not.
export type Notify = 'off' | 'bell' | 'notify'
const NOTIFY: Notify[] = ['off', 'bell', 'notify']
export const readNotify = () => oneOf(NOTIFY, prefs(PREFS).notify, 'notify')
const readLang = () => oneOf(PREF_LANGS, prefs(PREFS).lang, 'auto')
// The TUI's: DUCKDOCK_LANG, then the file's unless auto, then the locale in POSIX order (LC_ALL, LC_MESSAGES, LANG).
export const tuiLang = () => {
  const { DUCKDOCK_LANG, LC_ALL, LC_MESSAGES, LANG } = process.env,
    own = readLang()
  return langOf(DUCKDOCK_LANG || (own === 'auto' ? '' : own) || LC_ALL || LC_MESSAGES || LANG)
}
// How a link opens, in the app and the TUI: asked each time, the system browser, or through the link's host (the
// system browser for the local one). openLinks: a chat's, a log's, a login's page, duckdock's own; openGitLinks: a PR,
// a CI check, a tracker's ticket.
export const readOpenLinks = (file = PREFS) => oneOf(OPEN_LINKS, prefs(file).openLinks, 'ask')
export const readOpenGitLinks = () => oneOf(OPEN_LINKS, prefs(PREFS).openGitLinks, 'ask')
// Through the host (Settings › General): which browser (hosts/browser.ts BROWSERS; absent, unknown or not installed: the
// first found) and its profile: one-time (removed when it closes), per host, or one shared by every host.
export function readHostBrowser(file = PREFS): { browser?: string; profile: BrowserProfile } {
  const p = prefs(file)
  return {
    browser: BROWSER_IDS.find((x) => x === p.hostBrowser),
    profile: oneOf(BROWSER_PROFILES, p.browserProfile, 'host'),
  }
}
// undefined: never set here, or a file that does not read. The hosts then keep theirs (hosts/conn.ts).
export const readLabs = (file = PREFS): Lab[] | undefined =>
  ((l) => (Array.isArray(l) ? LABS.filter((x) => l.includes(x)) : undefined))(prefs(file).labs)
// Whose pool list this machine's clients give (box/pool-sync.ts): one word for serve and the TUI, made once.
export function clientId() {
  const file = join(dirname(PREFS), 'client-id')
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, crypto.randomUUID(), { mode: 0o600 })
  }
  return readFileSync(file, 'utf8').trim()
}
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
export function readStatusLine(): StatusField[] {
  const l: unknown = prefs(PREFS).statusLine
  const f = Array.isArray(l) ? [...new Set(l.filter((x): x is StatusField => STATUS_FIELDS.some((n) => n === x)))] : []
  return f.length ? f : STATUS_DEFAULT
}
export const writeStatusLine = (fields: StatusField[]) => writePrefs({ statusLine: fields })
export type Links = {
  lang?: PrefLang
  openLinks?: OpenLinks
  openGitLinks?: OpenLinks
  hostBrowser?: string
  browserProfile?: BrowserProfile
  labs?: Lab[]
}
// Only the keys given (undefined ones would drop the file's).
export const writeLinks = (v: Links, file = PREFS) => {
  const same = (a: Lab[], b: Lab[]) => JSON.stringify(sharedLabs(a)) === JSON.stringify(sharedLabs(b))
  if (v.labs && dockCopied(join(dirname(file), 'dock.json')) && !same(v.labs, readLabs(file) ?? []))
    throw new Error(t('settings.dockCopy'))
  writePrefs(Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)), file)
}

// serve --remote (serve/remote/remote.ts). port ("remotePort"): UDP for a direct connection (serve/remote/front-rtc.ts), TCP on
// 127.0.0.1 for the human's own proxy (serve/remote/front-proxy.ts); ownPort as set, absent: not set. at ("remoteAt", the client's):
// the host alias the panel runs on (serve/remote/panel.ts), absent: this machine.
// remotePort's range; 0, the system's pick, only by hand (tests): remote.addr takes panelPortOk's (lib/https-origin.ts).
export const remotePortOk = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 65535
// host ("remoteHost"): the address a router forwards the UDP port from, for a direct device outside its networks.
export const remoteHostOk = (v: string) =>
  /^\d{1,3}(\.\d{1,3}){3}$/.test(v)
    ? v.split('.').every((n) => Number(n) <= 255)
    : /^[0-9a-f:]+$/i.test(v) && URL.canParse(`http://[${v}]`)
// proxy ("remoteProxy"): the origin of the human's own domain, an HTTPS proxy that leads to the port.
// ways: how phones reach the panel (serve/remote/front.ts), the first a code's by default. The domain once it is set; directly
// unless turned off ("remoteDirect": false), which takes a domain: never none.
// anywhere ("remoteAnywhere"): direct access from other networks too, by the meeting service (serve/remote/relay.ts); relay
// ("remoteRelay"): the origin of the human's own, absent: duckdock's.
export const WAYS = ['proxy', 'rtc'] as const
export type WayId = (typeof WAYS)[number]
export function readRemote(file = PREFS): {
  port: number
  ownPort?: number
  at?: string
  host?: string
  proxy?: string
  anywhere: boolean
  relay?: string
  ways: WayId[]
} {
  const p = prefs(file),
    s = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  const ownPort = remotePortOk(p.remotePort) ? p.remotePort : undefined,
    proxy = s(p.remoteProxy)
  return {
    port: ownPort ?? 7787,
    ownPort,
    at: s(p.remoteAt),
    proxy,
    host: s(p.remoteHost) && remoteHostOk(p.remoteHost) ? p.remoteHost : undefined,
    anywhere: p.remoteAnywhere === true,
    relay: s(p.remoteRelay),
    ways: WAYS.filter((w) => (w === 'proxy' ? proxy : !proxy || p.remoteDirect !== false)),
  }
}
// The keys given; null drops one.
export const writePrefs = (v: Record<string, unknown>, file = PREFS) => {
  const p = { ...prefs(file), ...v }
  for (const k of Object.keys(v)) if (v[k] === null) delete p[k]
  write(file, JSON.stringify(p, null, 2) + '\n')
}
export const readPrefs = (): Record<string, unknown> => prefs(PREFS)

// The hosts turned off ("off"): kept (an alias stays in hosts, its block in ssh_config), not connected to.
export const readOff = (file = PREFS): string[] =>
  ((o) => (Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string') : []))(prefs(file).off)
// ponytail: read-modify-write of prefs.json without a lock: two clients toggling hosts at once may lose one's change;
// a lock (hosts.ts editOwn's) if that is ever seen.
export const writeOff = (names: string[]) => writePrefs({ off: [...new Set(names)] })
// The hosts a client connects to: "local" and the added ones, less those off.
export const hostNames = () => ((off) => ['local', ...readHosts()].filter((h) => !off.includes(h)))(readOff())
// A host turned off or back on, and the client's connection with it. Off: a local hostd is stopped held (its chats wait
// for the human's Deliver, its factory halted), after the off is written: from then no client starts one (hosts/conn.ts open);
// a remote one keeps running, headless. stop: the mock's own.
export async function setHostOn(
  name: string,
  on: boolean,
  client?: Pick<Client, 'addHost' | 'removeHost'>,
  stop = async () => void (await (await import('../node/bridge.ts')).shutdownHeld()),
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

// What the human read of a board and the labels muted (client/board/board.ts), the TUI's, by "host/projectId".
const boardMarksIn = (b: unknown, at: string): BoardMarks => {
  const m = (b as Record<string, Partial<BoardMarks>> | undefined)?.[at]
  return m && typeof m.read === 'object' && m.read !== null && Array.isArray(m.muted)
    ? (m as BoardMarks)
    : { read: {}, muted: [] }
}
export const fileMarks: MarksStore = {
  load: (at) => boardMarksIn(prefs(PREFS).board, at),
  save: (at, m) => writePrefs({ board: { ...(prefs(PREFS).board as object | undefined), [at]: m } }),
}
// Every board's marks in the file (the board domain's feed).
export function readAllMarks(): Record<string, BoardMarks> {
  const b: unknown = prefs(PREFS).board
  return b && typeof b === 'object' ? Object.fromEntries(Object.keys(b).map((at) => [at, boardMarksIn(b, at)])) : {}
}

// The TUI's last open chat (last.ts), beside the prefs.
const LAST = join(dirname(PREFS), 'last.json')
export const lastFile = (): LastStore => ({
  load: () => {
    try {
      return JSON.parse(readFileSync(LAST, 'utf8'))
    } catch {}
  },
  save: (l) => write(LAST, JSON.stringify(l)),
})
// The trackers' credentials (trackers/tickets.ts), beside the prefs: tokens, so only the user's to read. Read leniently: a repo
// map not of its shape drops whole (a field of it dropped could widen its listing), any other key off trackersFile's
// shape drops alone, each logged once. Missing counts as none set; unparseable too, but for trackers.set (refuse), whose
// save would erase it. log: none by default, the TUI's stderr is its screen; serve passes console.error.
export const TRACKERS = join(dirname(PREFS), 'trackers.json')
const logged = new Set<string>()
const once = (log: (s: string) => void, s: string) => !logged.has(s) && (logged.add(s), log(s))
export function readTrackers(file = TRACKERS, refuse = false, log: (s: string) => void = () => {}): Trackers {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const dropped: string[] = []
    const repos = isObj(raw) && isObj(raw.repos) ? raw.repos : {}
    for (const [k, v] of Object.entries(repos))
      if (!repoEntry.safeParse(v).success) (delete repos[k], dropped.push(`${file}.repos.${k}`))
    const c = parse(trackersFile, raw, file, dropped)
    if (dropped.length) once(log, `${file}: dropped ${dropped.join('; ')}`)
    return c
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return {}
    const why = `${file}: ${(e as Error)?.message ?? e}`
    if (refuse) throw new Error(`${why}: fix or remove it before saving trackers`)
    once(log, `${why}; read as no trackers set`)
    return {}
  }
}
// Whether trackers.json is there and reads: without one a client takes no tokens off the hosts (hosts/conn.ts syncOnce).
export const trackersKnown = () => {
  try {
    return isObj(JSON.parse(readFileSync(TRACKERS, 'utf8')))
  } catch {
    return false
  }
}
export const writeTrackers = (c: Trackers, file = TRACKERS) => write(file, JSON.stringify(c, null, 2) + '\n', 0o600)

// The app layer (settings.dock), beside the prefs: what every host gets under its own settings. Read leniently, as
// trackers.json: a key off dockSettings' shape drops alone, logged once; one under permissions or env makes it unparseable. Missing (or blank) and unparseable are
// undefined, so nothing is sent: a push of none would wipe every host's copy (the settings forms offer to take one back,
// dockRead). dock.set (refuse) starts a missing one from none and throws on an unparseable one. Two clients with
// different files overwrite each other on the hosts: one human, the last connect wins.
export const DOCK = join(dirname(PREFS), 'dock.json')
export function readDock(file: string | undefined, refuse: true, log?: (s: string) => void): DockSettings
export function readDock(file?: string, refuse?: boolean, log?: (s: string) => void): DockSettings | undefined
export function readDock(file = DOCK, refuse = false, log: (s: string) => void = () => {}): DockSettings | undefined {
  try {
    const text = readFileSync(file, 'utf8')
    if (!text.trim()) return refuse ? {} : undefined
    const raw: unknown = JSON.parse(text),
      dropped: string[] = []
    const c = parse(dockSettings, raw, file, dropped)
    // a rule dropped alone could be a deny: the hosts keep the copy they have till it is fixed
    // and without the shared variables, whole as they are, every chat would start without them
    const rules = dropped.filter((x) => /\.permissions\b/.test(x) || x.startsWith(`${file}.env`))
    if (rules.length) throw new Error(rules.join('; '))
    if (dropped.length) once(log, `${file}: dropped ${dropped.join('; ')}`)
    return c
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return refuse ? {} : undefined
    const why = `${file}: ${(e as Error)?.message ?? e}`
    if (refuse) throw new Error(`${why}: fix or remove it before saving app settings`)
    once(log, `${why}; not sent to the hosts`)
    return undefined
  }
}
// A moved panel's dock.json here is a copy of another computer's: read, never sent nor edited. Its mark (serve/remote/cli.ts
// take), void once the file is gone.
export const dockCopyMark = (file = DOCK) => `${file}.copy`
export const dockCopied = (file = DOCK) => existsSync(dockCopyMark(file)) && existsSync(file)
// What a client sends (hosts/conn.ts): null for a copy.
export const dockToSend = (log?: (s: string) => void) => (dockCopied() ? null : readDock(undefined, false, log))
// dock.json for the settings forms (serve's dock.get, the TUI): its layer ({} when missing or blank: then missing), or
// why it does not parse (then no form edits it).
export const dockRead = (): DockRead => {
  try {
    const dock = readDock(DOCK, true)
    if (dockCopied()) return { dock, copy: true }
    return readDock() === undefined ? { dock, missing: true } : { dock } // parsed: undefined is missing or blank
  } catch (e) {
    return { error: (e as Error).message }
  }
}
export type DockRead = { dock: DockSettings; missing?: true; copy?: true } | { error: string }
// A merge patch into dock.json (serve's dock.set, the TUI's All hosts), checked whole; refused when the file does not
// parse. ifEmpty (a host's copy taken back, takeFrom): refused too once the file has settings, whoever wrote them since.
export function patchDock(patch: unknown, file = DOCK, log?: (s: string) => void, ifEmpty = false): DockSettings {
  if (dockCopied(file)) throw new Error(t('settings.dockCopy'))
  const was = readDock(file, true, log)
  if (ifEmpty && Object.keys(was).length)
    throw new Error(`${file} has app settings now: not replaced by a host's copy; reopen the settings to see them`)
  const c = parse(dockSettings, merge(was, patch), 'dock')
  rmSync(dockCopyMark(file), { force: true }) // of a copy that is gone
  write(file, JSON.stringify(c, null, 2) + '\n', 0o600) // as trackers.json: an env may hold a value
  return c
}

// What each hub took of this client's dock.json and Labs last, their sha256 by host (hosts/conn.ts dockWait), kept over a
// restart. Its own file: no settings to lose in it, and nothing watches it. Best effort: one not written is sent again.
const HUB_TOOK = join(dirname(PREFS), 'hub-took.json')
const hubTook = (): Record<string, unknown> => prefs(HUB_TOOK)
export const readHubTook = (host: string): string | undefined => {
  const all = hubTook(),
    x = Object.hasOwn(all, host) ? all[host] : undefined
  return typeof x === 'string' ? x : undefined
}
export function writeHubTook(host: string, sha: string | null, log: (s: string) => void = () => {}) {
  if (readHubTook(host) === (sha ?? undefined)) return
  try {
    withLockSync(`${HUB_TOOK}.lock`, 1000, `${HUB_TOOK} is held`, () => {
      const { [host]: _, ...rest } = hubTook()
      write(HUB_TOOK, JSON.stringify({ ...rest, ...(sha && { [host]: sha }) }) + '\n', 0o600)
    })
  } catch (e) {
    log(`duckdock: ${(e as Error).message}`)
  }
}

// fn on every change of the file, whoever wrote it.
// ponytail: stat polling (250ms); fs.watch on the dir if that lag ever matters.
// What serve's loadout message and the TUI's prefs domain read from prefs.json and dock.json.
export function prefsNow(log?: (s: string) => void) {
  const { browser: hostBrowser, profile: browserProfile } = readHostBrowser()
  return {
    loadout: readLoadout(PREFS, log),
    lang: readLang(),
    openLinks: readOpenLinks(),
    openGitLinks: readOpenGitLinks(),
    hostBrowser,
    browserProfile,
    labs: readLabs(),
    off: readOff(),
    groupSteps: readDock()?.groupSteps !== false, // chats fold back-to-back steps into one line (chat/transcript.ts collapse)
    steer: steersOn(readDock()), // a send mid-turn goes into the running turn: for the composer's hint
    dockCopy: dockCopied(),
  }
}

export function watchLoadout(fn: () => void, file = PREFS) {
  const cb = () => fn()
  watchFile(file, { interval: 250 }, cb)
  return () => unwatchFile(file, cb)
}

// client's hosts as hostNames says, whoever changed it (another duckdock's removal, the CLI's on and off): serve's and
// the TUI's one owner. A file half written is not acted on: the list must read the same SETTLE_MS apart. With hosts
// missing or unreadable none goes by it; with prefs.json unreadable none comes back on.
const SETTLE_MS = 300
export function followHosts(client: Pick<Client, 'hosts' | 'addHost' | 'removeHost'>) {
  if (process.env.DUCKDOCK_MOCK) return () => {} // its hosts are made up: none in the hosts file
  const now = () => {
    const have = client.hosts().map((h) => h.name)
    let want = have
    try {
      if (existsSync(HOSTS)) want = ['local', ...readHosts()]
      else want = ['local', ...have]
    } catch {}
    try {
      const off = existsSync(PREFS) ? (JSON.parse(readFileSync(PREFS, 'utf8')), readOff()) : []
      return [...new Set(want)].filter((h) => !off.includes(h))
    } catch {
      return want.filter((h) => have.includes(h))
    }
  }
  let timer: Timer | undefined
  const settle = () => {
    clearTimeout(timer)
    const was = now().join('\n')
    timer = setTimeout(() => {
      const want = now(),
        have = client.hosts().map((h) => h.name)
      if (want.join('\n') !== was) return settle()
      for (const h of want) if (!have.includes(h)) void client.addHost(h)
      for (const h of have) if (!want.includes(h)) void client.removeHost(h)
    }, SETTLE_MS)
  }
  const stops = [watchLoadout(settle, HOSTS), watchLoadout(settle)]
  return () => (clearTimeout(timer), stops.forEach((f) => f()))
}
