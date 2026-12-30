import { rmSync } from 'node:fs'

import type { Subprocess } from 'bun'

import { t } from '../../i18n/index.ts'
import { exitOf } from '../../node/proc.ts'
import {
  browserArgv,
  browserProfile,
  findBrowser,
  holder,
  showBrowser,
  spawnBrowser,
  type HostBrowser,
} from '../browser.ts'
import { alive, ending, logins, logUrl, stop } from '../held.ts'
import { keeperFile, keeperOf, startKeeper } from './browse-keeper.ts'

// The holder stopped, then its keeper (true: either was there, tabs to restore): never the keeper first, a browser
// without its port's owner could leave the host. No holder: a keeper still there (another host's, its browser still
// starting or gone) is stopped; its exit waits for the browsers on its port first. Each waited for: the next keeper
// starts with the last one's port and tunnel gone.
async function freeProfile(dir: string) {
  const h = holder(dir),
    k = keeperOf(dir)
  if (h) {
    for (const sig of ['SIGTERM', 'SIGKILL'] as const)
      if (alive(h.pid)) {
        try {
          process.kill(h.pid, sig)
        } catch {}
        for (const end = Date.now() + (sig === 'SIGTERM' ? 3000 : 1000); alive(h.pid) && Date.now() < end;)
          await Bun.sleep(50)
      }
    if (alive(h.pid)) throw new Error(t('open.profileBusy', { dir, pid: h.pid }))
  }
  if (k && (!h || k.port === h.port)) {
    try {
      process.kill(k.pid)
    } catch {}
    for (const end = Date.now() + 8000; alive(k.pid) && Date.now() < end;) await Bun.sleep(50)
  }
  return !!(h || k)
}

// Links through the host outside a login (a chat's), and a login's pages in a kept profile: one browser per profile on
// a keeper of its own (hosts/browse-keeper.ts: it owns the browser's proxy port, with ssh -N -D behind it, started again
// while the browser lives), which later links open in (Chromium hands a URL for a running profile to that instance, a
// tab). Fail closed: the keeper starts before the browser and stops after it, so the port is never free while the
// browser could use it; a keeper gone first takes its browser with it. A kept profile's state is on disk alone: its
// holder (SingletonLock) and its keeper's file, read again at each link, whichever client started them. A one-time
// profile's browser and keeper go with the client (registered as a login is). Resolves once the link is handed to the
// browser. A macOS browser whose windows are closed keeps running, and its keeper with it, until quit: Chromium tells
// no one about its last window closing.
// A shared profile serves one host at a time: another host's link restarts its browser on that host's keeper, the tabs
// restored. Opens of one profile run one after another, so none hands its URL to a browser on another proxy.
// ponytail: two clients starting one profile at the same moment are not locked against each other; a lock file if it bites.
const queue = new Map<string, Promise<unknown>>() // ponytail: one settled promise kept per profile ever used
const turn = (key: string, fn: () => Promise<unknown>) => {
  const run = (queue.get(key) ?? Promise.resolve()).catch(() => {}).then(fn)
  queue.set(key, run)
  return run
}
// No url: a bare browser on the tunnel (the host menu's Open a browser).
export async function hostBrowse(
  host: string,
  url: string | undefined,
  browser: HostBrowser | null = findBrowser(),
  log: (line: string) => void = () => {},
  own?: Own,
) {
  if (ending()) throw new Error(t('login.ending'))
  if (url !== undefined && !/^https?:\/\//.test(url)) throw new Error(`refusing to open ${url}`)
  if (!browser) throw new Error(t('open.noBrowser', { host }))
  if (browser.profile === 'once') return void (await onceBrowse(host, url, browser, log, own))
  const dir = browserProfile(browser, host)
  watch(dir)
  await turn(dir, async () => {
    if (ending()) throw new Error(t('login.ending'))
    if (own && !own.wanted()) return // its login ended while it waited its turn
    // Its keeper for this host, and its browser on that port or still starting (no lock yet), or none in the keeper's
    // grace: a start there is handed to the holder, or becomes it. Either way through that keeper.
    const running = () => {
      const h = holder(dir),
        k = keeperOf(dir)
      return k?.host === host && (!h || h.port === k.port) ? { pid: h?.pid, port: k.port } : null
    }
    if (!url && (await show(host, running()?.pid, log))) return
    const r = running() // read after the show: the browser and its keeper can go meanwhile
    if (r) return hand(host, dir, r.port, browser.exe, url, log)
    const restore = await freeProfile(dir)
    if (ending()) throw new Error(t('login.ending')) // the client exited while the last browser closed
    await launch(host, keeperFile(dir), url, browser, restore, log, { procs: [] }, ending)
  })
}
// A kept profile's keeper killed outright (SIGKILL: any other exit stops its browsers itself) leaves its browser on a
// free port: while a client runs, its watcher stops that browser. Over the profiles this client opened; it ends with
// the client.
const watched = new Set<string>()
let watcher: { close(): Promise<void> } | null = null
function watch(dir: string) {
  watched.add(dir)
  if (watcher) return
  const tick = setInterval(() => {
    for (const d of watched)
      void turn(d, async () => {
        const h = holder(d)
        if (h && keeperOf(d)?.port !== h.port) await freeProfile(d)
      }).catch(() => {})
  }, 2000)
  tick.unref()
  const me = {
    close: async () => {
      clearInterval(tick)
      watched.clear()
      logins.delete(me)
      watcher = null
    },
  }
  watcher = me
  logins.add(me)
}
// A login's own one-time browser: tag tells it from another login's and from the host's (its pages never share a
// throwaway profile); wanted: the login still runs. A kept profile is the host's, whoever opens it.
type Own = { tag: string; wanted: () => boolean }
const onceKey = (host: string, browser: HostBrowser, own?: Own) =>
  `once ${browser.id} ${host}${own ? ` ${own.tag}` : ''}`
// A login's one-time browser closed with it.
export async function endBrowse(host: string, browser: HostBrowser, own: Own) {
  await browsing.get(onceKey(host, browser, own))?.close()
}
// A bare browser asked for again: the running one's window, none started.
async function show(host: string, pid: number | undefined, log: (line: string) => void) {
  const shown = !!pid && (await showBrowser(pid))
  if (shown) log(`${host}: browse (no url) (shown)`)
  else if (ending()) throw new Error(t('login.ending')) // the client exited meanwhile: no browser starts
  return shown
}
// A link to a running browser: a start on its profile, which Chromium hands to it. No url: a blank tab, as a start with
// none opens one more window. Sync: no await between the check that its keeper lives and the spawn.
function hand(
  host: string,
  dir: string,
  port: number,
  exe: string,
  url: string | undefined,
  log: (line: string) => void,
) {
  log(`${host}: browse ${url ? logUrl(url) : '(no url)'} (open browser)`)
  return spawnBrowser(browserArgv(exe, dir, port, url ?? 'about:blank', host).filter((a) => a !== '--new-window'))
}
// What a start holds: its keeper, its browsers, the profile and port they use.
type Run = { keeper?: Subprocess; procs: Subprocess[]; profile: string; port: number }
// A keeper for host (file: its file in a kept profile, none for a one-time one), then a browser on its port. stopped:
// the start is called off (the client exits): its keeper stops, nothing starts after.
async function launch(
  host: string,
  file: string,
  url: string | undefined,
  browser: HostBrowser,
  restore: boolean,
  log: (line: string) => void,
  r: Pick<Run, 'keeper' | 'procs'> & Partial<Run>,
  stopped: () => boolean,
) {
  const k = startKeeper(host, file)
  r.keeper = k.proc
  const { port, why } = await k.word
  if (!port || stopped()) {
    k.proc.kill()
    throw new Error(
      ending() || stopped() ? t('login.ending') : t('open.tunnelFailed', { host, error: why || 'no keeper' }),
    )
  }
  r.port = port
  log(`${host}: browse ${url ? logUrl(url) : '(no url)'} port=${port} profile=${browser.profile}`)
  r.profile = browserProfile(browser, host) // after the last browser on it is gone: its prefs can't be saved over
  const argv = browserArgv(browser.exe, r.profile, port, url, host)
  if (restore) argv.splice(1, 0, '--restore-last-session')
  r.procs.push(spawnBrowser(argv))
}

// A one-time profile's browser, one per browser and host (and login): this client's alone, closed with it.
// live: its keeper still owns the port (a link handed to it otherwise could leave the host).
type Browse = Run & { host: string; live(): boolean; close(): Promise<void> }
const browsing = new Map<string, Browse>()
function onceBrowse(
  host: string,
  url: string | undefined,
  browser: HostBrowser,
  log: (line: string) => void,
  own?: Own,
) {
  const key = onceKey(host, browser, own)
  return turn(key, async () => {
    if (ending()) throw new Error(t('login.ending'))
    if (own && !own.wanted()) return // its login ended while it waited its turn
    const was = browsing.get(key)
    if (!url && was?.live() && (await show(host, was.procs[0]?.pid, log))) return
    const b = browsing.get(key) // read after the show: the browser and its keeper can go meanwhile
    if (b?.live()) return void b.procs.push(hand(host, b.profile, b.port, browser.exe, url, log))
    if (b) await b.close()
    await startBrowse(key, host, url, browser, log)
  })
}
async function startBrowse(
  key: string,
  host: string,
  url: string | undefined,
  browser: HostBrowser,
  log: (line: string) => void,
) {
  if (ending()) throw new Error(t('login.ending')) // the client exited while the last browser closed
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= (async () => {
      if (browsing.get(key) === me) browsing.delete(key)
      await Promise.all(me.procs.map(stop))
      me.keeper?.kill() // after its browsers
      if (me.keeper) await exitOf(me.keeper)
      if (me.profile) rmSync(me.profile, { recursive: true, force: true })
      log(`${host}: browse closed`)
    })().finally(() => logins.delete(me)))
  const me: Browse = {
    host,
    port: 0,
    profile: '',
    procs: [],
    live: () => !!me.keeper && me.keeper.exitCode === null && me.keeper.signalCode === null,
    close,
  }
  logins.add(me)
  browsing.set(key, me)
  try {
    await launch(host, '', url, browser, false, log, me, () => !!closing)
    void exitOf(me.keeper!).then(close)
  } catch (e) {
    await close()
    throw e
  }
  void exitOf(me.procs[0]!).then(close)
}
