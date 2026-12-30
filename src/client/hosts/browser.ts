import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import type { z } from 'zod'

import { t } from '../../i18n/index.ts'
import { exitOf, userHome } from '../../node/proc.ts'
import { BROWSER_NAMES } from '../../protocol.ts'
import { browserPrefs } from '../../schema/client.ts'
import { readHostBrowser, type BrowserProfile } from '../prefs.ts'
import { alive, commandOf } from './held.ts'

// The Chromium-family browser on this machine that goes through a host: which, its profile, its flags, its holder.
// id (the prefs' hostBrowser, the profiles' dir), the Linux commands; its name is the macOS app's.
const BROWSERS = [
  ['chrome', ['google-chrome', 'google-chrome-stable']],
  ['chromium', ['chromium', 'chromium-browser']],
  ['edge', ['microsoft-edge']],
  ['brave', ['brave-browser']],
] as const
type Browser = { id: string; name: string; exe: string }
// The Chromium-family browsers on this machine: only those take a SOCKS proxy and a profile dir from flags.
// A Linux client with no display has none that can show: a login through the host is refused, with its URL.
export const findBrowsers = (platform = process.platform, home = homedir(), env = process.env): Browser[] =>
  platform !== 'darwin' && !env.DISPLAY && !env.WAYLAND_DISPLAY ? [] : installedBrowsers(platform, home, env)
// With a display or without: a screen's Chrome (hostd/screens/web.ts) shows no window.
export function installedBrowsers(platform = process.platform, home = homedir(), env = process.env): Browser[] {
  return BROWSERS.flatMap(([id, cmds]) => {
    const name = BROWSER_NAMES[id]
    const exe =
      platform === 'darwin'
        ? ['/Applications', join(home, 'Applications')]
            .map((d) => join(d, `${name}.app/Contents/MacOS/${name}`))
            .find((p) => existsSync(p))
        : cmds.map((n) => Bun.which(n, { PATH: env.PATH ?? '' })).find(Boolean) // Bun resolves against its startup PATH otherwise (serve/env.ts)
    return exe ? [{ id, name, exe }] : []
  })
}
export type HostBrowser = Browser & { profile: BrowserProfile }
// The one Settings › General picked (prefs.json, shared with the TUI), else the first found; with its profile kind.
export function findBrowser(
  platform = process.platform,
  home = homedir(),
  env = process.env,
  want = readHostBrowser(),
): HostBrowser | null {
  const all = findBrowsers(platform, home, env),
    b = all.find((x) => x.id === want.browser) ?? all[0]
  return b ? { ...b, profile: want.profile } : null
}

// Nothing may leave from this machine's own IP. <-loopback> drops Chromium's implicit localhost bypass (the CLI's
// callback server is on the host); socks5 sends names to the host; WebRTC gets no UDP outside the proxy, which
// carries none (the old --force-webrtc-ip-handling-policy is ignored by current Chrome); fewer background requests.
// No --host-resolver-rules: Chrome shows an "unsupported command-line flag" bar for it; the profile's no-prediction
// pref (browserProfile) covers prefetch and preconnect instead.
// The profile, network prediction off (2: never): no DNS prefetch or preconnect of its own. A pref, not a flag, so
// written again right before every start (a browser exiting may save its own over it). One-time: a temp dir. Kept:
// ~/.duckdock/browser/<id>/h-<host, URI-encoded: no "..", no two hosts alike> or <id>/shared, per browser (its
// cookies are encrypted with that browser's own keychain key).
export function browserProfile(b?: HostBrowser, host = '') {
  const dir =
    !b || b.profile === 'once'
      ? mkdtempSync(join(tmpdir(), 'duckdock-login-'))
      : join(
          userHome(),
          '.duckdock',
          'browser',
          b.id,
          b.profile === 'shared' ? 'shared' : `h-${encodeURIComponent(host)}`,
        )
  mkdirSync(join(dir, 'Default'), { recursive: true, mode: 0o700 })
  const f = join(dir, 'Default', 'Preferences')
  let p: z.output<typeof browserPrefs> = { net: {} }
  try {
    p = browserPrefs.parse(JSON.parse(readFileSync(f, 'utf8'))) // zod's own: its output has net caught
  } catch {}
  writeFileSync(f, JSON.stringify({ ...p, net: { ...p.net, network_prediction_options: 2 } }))
  return dir
}
// A browser's one route out: its keeper's port (hosts/browse-keeper.ts finds its browsers by it, holder() reads it back).
export const proxyFlag = (port: number) => `--proxy-server=socks5://127.0.0.1:${port}`
const proxyPort = (cmd: string) => Number(/ --proxy-server=socks5:\/\/127\.0\.0\.1:(\d+) /.exec(`${cmd} `)?.[1])
// No url: the browser's own new-tab page (hostBrowse's bare browser). host: its window's name, so two hosts' windows
// tell apart (the Window menu, Mission Control).
export const browserArgv = (exe: string, profile: string, port: number, url?: string, host?: string) => [
  exe,
  `--user-data-dir=${profile}`,
  proxyFlag(port),
  '--proxy-bypass-list=<-loopback>',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-background-networking',
  '--no-first-run',
  '--no-default-browser-check',
  '--new-window',
  ...(host ? [`--window-name=${host}`] : []),
  ...(url ? [url] : []),
]
// detached: a kept profile's browser outlives a closed terminal (SIGHUP), as its keeper does
export const spawnBrowser = (argv: string[]) =>
  Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'], env: process.env, detached: true })

// A running browser's window brought forward (true), one made when all are closed: macOS alone (osascript). By pid:
// another Chrome of the same app stays as it is. JXA's Application(pid) can't: it knows no reopen, and its activate
// reaches another instance. reopen does not raise an open window, so NSRunningApplication does. false: no osascript,
// the human refused the Apple events, or their prompt waits (killed: it must not hold the profile's queue).
const SHOW = `ObjC.import('AppKit')
function run([pid]) {
  const to = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(Number(pid))
  const [aevt, rapp] = [0x61657674, 0x72617070] // the reopen event's codes
  const reopen = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(aevt, rapp, to, -1, 0)
  if (reopen.sendEventWithOptionsTimeoutError(3, 4, null).isNil()) throw new Error('reopen refused')
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pid))
  if (!app.activateWithOptions(2)) throw new Error('not activated')
}`
export async function showBrowser(pid: number) {
  const exe = Bun.which('osascript', { PATH: process.env.PATH ?? '' })
  if (!exe) return false
  const p = Bun.spawn([exe, '-l', 'JavaScript', '-e', SHOW, String(pid)], {
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 5000,
    killSignal: 'SIGKILL',
  })
  return (await exitOf(p)) === 0
}

// A browser still holding a kept profile (another client's, or one a client left on exit) gets a start on that
// profile: Chromium hands it to the holder, onto the holder's proxy. Its SingletonLock (hostname-pid) names it; one
// whose command line has this exact profile is ours (a reused pid is not): its pid and proxy port. Not by the
// executable: a Linux browser starts through a wrapper script (/usr/bin/google-chrome runs /opt/google/chrome/chrome).
// Anything else refuses the start. null: none holds it.
// ponytail: the pid only, not the hostname: a profile on a home shared with another machine is not guarded.
export function holder(dir: string) {
  let lock: string
  try {
    lock = readlinkSync(join(dir, 'SingletonLock'))
  } catch {
    return null
  }
  const pid = Number(lock.slice(lock.lastIndexOf('-') + 1))
  if (!(pid > 0) || !alive(pid)) return null // stale: Chromium takes it over
  const cmd = commandOf(pid)
  if (!`${cmd} `.includes(` --user-data-dir=${dir} `)) throw new Error(t('open.profileBusy', { dir, pid }))
  return { pid, port: proxyPort(cmd) }
}
