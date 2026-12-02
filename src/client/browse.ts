import { rmSync } from 'node:fs'

import type { Subprocess } from 'bun'

import { exitOf } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { keeperFile, keeperOf, startKeeper } from './browse-keeper.ts'
import { browserArgv, browserProfile, findBrowser, holder, spawnBrowser, type HostBrowser } from './browser.ts'
import { alive, ending, logins, logUrl, stop } from './held.ts'

// The holder stopped (true: there was one), then its keeper: never the keeper first, a browser without its port's
// owner could leave the host.
async function freeProfile(dir: string) {
  const h = holder(dir)
  if (!h) return false
  const k = keeperOf(dir)?.port === h.port ? keeperOf(dir) : null,
    pid = h.pid
  for (const [sig, ms] of [
    ['SIGTERM', 3000],
    ['SIGKILL', 1000],
  ] as const) {
    try {
      process.kill(pid, sig)
    } catch {}
    for (const end = Date.now() + ms; alive(pid) && Date.now() < end;) await Bun.sleep(50)
    if (alive(pid)) continue
    if (k)
      try {
        process.kill(k.pid)
      } catch {}
    return true
  }
  throw new Error(t('open.profileBusy', { dir, pid }))
}

// Links through the host outside a login (a chat's), and a login's pages in a kept profile: one browser per profile on
// a keeper of its own (browse-keeper.ts: it owns the browser's proxy port, with ssh -N -D behind it, started again
// while the browser lives), which later links open in (Chromium hands a URL for a running profile to that instance, a
// tab). Fail closed: the keeper starts before the browser and stops after it, so the port is never free while the
// browser could use it; a keeper gone first takes its browser with it. A one-time profile's browser and keeper go with
// the client (registered as a login is). A kept one's stay: the next client adopts them by the keeper's file in the
// profile. Resolves once the link is handed to the browser. A macOS browser whose windows are closed keeps running, and
// its keeper with it, until quit: Chromium tells no one about its last window closing.
// One per profile: by its dir (a kept one: the browser and kind are in it), a one-time one by browser and host. A
// shared profile serves one host at a time: another host's link restarts its browser on that host's keeper, the tabs
// restored. Opens of one profile run one after another, so none hands its URL to a browser on another proxy.
// live: its keeper still owns the port (a link handed to it otherwise could leave the host).
type Browse = {
  host: string
  port: number
  profile: string
  procs: Subprocess[]
  live(): boolean
  close(): Promise<void>
}
const browsing = new Map<string, Browse>()
const queue = new Map<string, Promise<unknown>>() // ponytail: one settled promise kept per profile ever used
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
  const key = browser.profile === 'once' ? onceKey(host, browser, own) : browserProfile(browser, host)
  const run = (queue.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (ending()) throw new Error(t('login.ending'))
      if (own && !own.wanted()) return // its login ended while it waited its turn
      const b = browsing.get(key)
      if (b?.host === host && b.live() && onPort(b)) return hand(b, browser.exe, url, log)
      if (b) await b.close()
      else if (browser.profile !== 'once' && adopt(key, host, browser.exe, url, log)) return
      await startBrowse(key, host, url, browser, !!b, log)
    })
  queue.set(key, run)
  await run
}
// The profile's holder is this entry's browser (none yet: still starting), not one another client started since on
// another host's keeper: a link handed to that one would leave through that host.
// ponytail: two clients starting one profile at the same moment are not locked against each other; a lock file if it bites.
function onPort(b: Browse) {
  try {
    const h = holder(b.profile)
    return !h || h.port === b.port
  } catch {
    return false
  }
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
// A link to a running browser: a start on its profile, which Chromium hands to it.
function hand(b: Browse, exe: string, url: string | undefined, log: (line: string) => void) {
  log(`${b.host}: browse ${url ? logUrl(url) : '(no url)'} (open browser)`)
  b.procs.push(spawnBrowser(browserArgv(exe, b.profile, b.port, url, b.host).filter((a) => a !== '--new-window')))
}
// A kept profile's browser that another client started (or one that exited): on its keeper for this host, it takes the
// link. Its keeper gone (a SIGKILL: any other exit stops it itself), the browser is stopped. false: none to adopt.
function adopt(key: string, host: string, exe: string, url: string | undefined, log: (line: string) => void) {
  const h = holder(key),
    k = h && keeperOf(key)
  if (!k || k.host !== host || k.port !== h.port) return false
  const procs: Subprocess[] = []
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= (async () => {
      clearInterval(watch)
      if (browsing.get(key) === me) browsing.delete(key)
      procs.forEach((p) => p.kill())
      if (!alive(k.pid)) await freeProfile(key).catch(() => {})
      log(`${host}: browse closed`)
    })())
  const me: Browse = { host, port: k.port, profile: key, procs, live: () => alive(k.pid), close }
  const watch = setInterval(() => alive(k.pid) || void close(), 2000)
  watch.unref()
  browsing.set(key, me)
  log(`${host}: browse adopted port=${k.port}`)
  hand(me, exe, url, log)
  return true
}

async function startBrowse(
  key: string,
  host: string,
  url: string | undefined,
  browser: HostBrowser,
  restore: boolean,
  log: (line: string) => void,
) {
  if (ending()) throw new Error(t('login.ending')) // the client exited while the last browser closed
  const procs: Subprocess[] = []
  let closing: Promise<void> | undefined, keeper: Subprocess | undefined
  const close = () =>
    (closing ??= (async () => {
      if (browsing.get(key) === me) browsing.delete(key)
      await Promise.all(procs.map(stop))
      keeper?.kill() // after its browsers
      if (keeper) await exitOf(keeper)
      if (browser.profile === 'once' && me.profile) rmSync(me.profile, { recursive: true, force: true })
      log(`${host}: browse closed`)
    })().finally(() => logins.delete(me)))
  const me: Browse = {
    host,
    port: 0,
    profile: '',
    procs,
    live: () => !!keeper && keeper.exitCode === null && keeper.signalCode === null,
    close,
  }
  logins.add(me)
  browsing.set(key, me)
  try {
    if (browser.profile !== 'once') restore = (await freeProfile(key)) || restore
    if (closing) throw new Error(t('login.ending')) // closed meanwhile (a client exiting): nothing starts after
    const k = startKeeper(host, browser.profile === 'once' ? '' : keeperFile(key))
    keeper = k.proc
    void exitOf(k.proc).then(close)
    const { port, why } = await k.word
    if (!port)
      throw new Error(
        ending() || closing ? t('login.ending') : t('open.tunnelFailed', { host, error: why || 'no keeper' }),
      )
    me.port = port
    log(`${host}: browse ${url ? logUrl(url) : '(no url)'} port=${port} profile=${browser.profile}`)
    if (closing) throw new Error(t('login.ending'))
    me.profile = browserProfile(browser, host) // after the last browser on it is gone: its prefs can't be saved over
    const argv = browserArgv(browser.exe, me.profile, port, url, host)
    if (restore) argv.splice(1, 0, '--restore-last-session')
    procs.push(spawnBrowser(argv))
  } catch (e) {
    await close()
    throw e
  }
  if (browser.profile !== 'once') logins.delete(me) // kept: outlives the client, with its keeper
  void exitOf(procs[0]!).then(close)
}
