import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// A remote agent login goes out through the host's network, though nobody sits at the host: the ssh that runs it
// also opens a SOCKS tunnel (-D), the login's browser opener is replaced by shims handing the URL back over the
// terminal as an OSC, and the client asks how to open it: through the host is a Chromium-family browser (which, and
// its profile: Settings › General) proxied through the tunnel, so the OAuth pages and the CLI's http://localhost
// callback both see the host. Used by serve (the app's login tab, local logins too: no tunnel) and the TUI
// (interactive with stdout piped).
import type { Subprocess } from 'bun'
import type { z } from 'zod'

import { browserPrefs } from '../client-schema.ts'
import { exitOf } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { terminalArgv } from './conn.ts'
import { ssh } from './deploy.ts'
import { readHostBrowser, type BrowserProfile } from './prefs.ts'

const OSC = '\x1b]1337;Duckdock'
const OPENERS = ['open', 'xdg-open', 'sensible-browser', 'x-www-browser', 'www-browser']
// The host's ~/.duckdock/login.log, private (0600, its dir 0700 when made here) and cut to its last 200 lines. A
// ~/.duckdock that can't be used costs the log, never the login: every write is silenced.
const TRIM =
  '{ L=$HOME/.duckdock/login.log; (umask 077; tail -n 200 "$L" > "$L.$$"); mv -f "$L.$$" "$L"; chmod 600 "$L"; } 2>/dev/null'
const LOG = (line: string) => `echo "$(date +%FT%T) ${line}" 2>/dev/null >> "$L"`
// Each opener (and $BROWSER): its last argument is the URL (macOS `open` may get flags first). It writes the OSC to
// the login's terminal by path (not /dev/tty: an opener spawned detached, claude's, has no controlling one). Where
// even that open fails (seen on an Ubuntu host: rc 2, cause unknown) the URL goes to a file in the shim dir, which the
// prelude's watcher hands over on the terminal it already holds. Its log line says which way went, and the error.
const SHIM_SH = `#!/bin/sh
t=@TTY@; D=\${0%/*}
for u; do :; done
how=tty
e=$({ printf '\\033]1337;DuckdockOpen=%s\\007' "$u" > "$t"; } 2>&1) || { how=file; { printf '%s\\n' "$u" > "$D/url.$$.tmp" && mv "$D/url.$$.tmp" "$D/url.$$"; } || how=none; }
L=$HOME/.duckdock/login.log; ${LOG('shim ${0##*/} via=$how tty=$t${e:+ error=$e}')}
[ "$(wc -l 2>/dev/null < "$L")" -le 200 ] 2>/dev/null || ${TRIM}
`
// As a printf format, so the remote command line has no newline or "!": a csh login shell rejects the one and
// expands the other. %s: the terminal's path.
const SHIM = SHIM_SH.replaceAll('\\', '\\\\')
  .replaceAll('%', '%%')
  .replaceAll('\n', '\\n')
  .replaceAll('!', '\\041')
  .replace('@TTY@', '%s')
// $1 the shim, then the login argv (maybe behind `env VAR=value`). Nothing is installed on the host: the shims live in a temp dir for the login's
// lifetime. An agent given by path gets its dir in PATH (withDir's job), after the shims: /usr/bin has xdg-open.
// Done on exit lets the client close the browser, whose open connections would keep ssh -D from exiting.
const PRELUDE = [
  's=$1; shift',
  // past an `env VAR=value` wrapper (an agent's home-dir override) to the executable
  'for a; do case $a in env|*=*) ;; */*) PATH=${a%/*}:$PATH; break ;; *) break ;; esac; done',
  // The log: one line per start, shim call and exit, for a login that doesn't open its page.
  '{ [ -d "$HOME/.duckdock" ] || (umask 077; mkdir -p "$HOME/.duckdock"); } 2>/dev/null',
  TRIM,
  `t=$(tty) || { ${LOG('no terminal: no relay, cmd=$1')}; exec "$@"; }`, // the login as is
  // DD_SHIM_TTY: where the shims write instead (a local TUI login, whose terminal is the user's own: a path that
  // fails sends the URL the file way, out on the stdout the client reads). Not passed over ssh.
  't=${DD_SHIM_TTY:-$t}',
  // Under ~/.duckdock, not /tmp: a /tmp mounted noexec makes every shim fail to run, silently (the CLI then just
  // prints its URL). hostd's own binary runs from ~/.duckdock, so that one executes; /tmp only if it can't be used.
  'd=$(mktemp -d "$HOME/.duckdock/login.XXXXXX" 2>/dev/null || mktemp -d) || exit 1',
  LOG('start tty=$t shell=$SHELL dir=$d cmd=$1'),
  `trap 'c=$?; kill "$(cat "$d/w" 2>/dev/null)" 2>/dev/null; rm -rf "$d"; printf "\\033]1337;DuckdockDone\\007" 2>/dev/null; ${LOG('exit rc=$c')}; ${TRIM}' EXIT`,
  "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM",
  `for n in ${OPENERS.join(' ')}; do printf "$s" "$t" > "$d/$n" && chmod +x "$d/$n" || exit 1; done`,
  // The watcher: URLs a shim left as files, as OSCs on the terminal this shell already holds (its stdout); it stops
  // within its 0.2 s poll once the login has gone. An OSC sent both ways is opened once (the client dedups by URL).
  // It writes its pid to $d/w for the EXIT trap to stop it ("$!" is out: csh); kill -0 covers a login killed outright.
  `(exec sh -c 'echo $$ > "$1/w"; while kill -0 "$2" 2>/dev/null; do for f in "$1"/url.*; do case $f in *.tmp) continue ;; esac; u=$(cat "$f" 2>/dev/null) && printf "\\033]1337;DuckdockOpen=%s\\007" "$u" && rm -f "$f"; done; sleep 0.2; done' sh "$d" $$) & :`,
  // gh splits GH_BROWSER like a shell (a HOME with a space would break the path): the bare name, which PATH finds
  // in the shims first. BROWSER is run as a path.
  'PATH=$d:$PATH BROWSER=$d/open GH_BROWSER=open "$@"',
  'exit $?',
].join('; ')

const relayArgv = (argv: string[]) => ['sh', '-c', PRELUDE, 'sh', SHIM, ...argv]
// terminalArgv plus the tunnel, before its -t. ExitOnForwardFailure: a port taken since freePort fails the login
// rather than proxying the browser through whatever holds it.
export function loginArgv(host: string, argv: string[], port: number) {
  const a = terminalArgv(host, relayArgv(argv))
  a.splice(-3, 0, '-D', `127.0.0.1:${port}`, '-o', 'ExitOnForwardFailure=yes')
  return a
}

export function freePort() {
  const s = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const port = s.port
  s.stop(true)
  return port
}

// id (the prefs' hostBrowser, the profiles' dir), the macOS app, the Linux commands.
const BROWSERS = [
  ['chrome', 'Google Chrome', ['google-chrome', 'google-chrome-stable']],
  ['chromium', 'Chromium', ['chromium', 'chromium-browser']],
  ['edge', 'Microsoft Edge', ['microsoft-edge']],
  ['brave', 'Brave Browser', ['brave-browser']],
] as const
export type Browser = { id: string; name: string; exe: string }
// The Chromium-family browsers on this machine: only those take a SOCKS proxy and a profile dir from flags.
// A Linux client with no display has none that can show: the URL and the proxy are shown instead.
export function findBrowsers(platform = process.platform, home = homedir(), env = process.env): Browser[] {
  if (platform !== 'darwin' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return []
  return BROWSERS.flatMap(([id, name, cmds]) => {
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
          process.env.HOME || homedir(),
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
// No url: the browser's own new-tab page (hostBrowse's bare browser).
export const browserArgv = (exe: string, profile: string, port: number, url?: string) => [
  exe,
  `--user-data-dir=${profile}`,
  `--proxy-server=socks5://127.0.0.1:${port}`,
  '--proxy-bypass-list=<-loopback>',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--disable-background-networking',
  '--no-first-run',
  '--no-default-browser-check',
  '--new-window',
  ...(url ? [url] : []),
]
const spawnBrowser = (argv: string[]) => Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'], env: process.env })

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM'
  }
}
// A browser still holding a kept profile (a crashed client's) would take a URL onto its own proxy: Chromium hands a
// start on a held profile to its holder. Its SingletonLock (hostname-pid) names it; one whose command line is this
// browser's executable with this exact profile is stopped first (a reused pid is not), anything else refuses the start.
// ponytail: the pid only, not the hostname: a profile on a home shared with another machine is not guarded.
async function freeProfile(dir: string, exe: string) {
  let lock: string
  try {
    lock = readlinkSync(join(dir, 'SingletonLock'))
  } catch {
    return
  }
  const pid = Number(lock.slice(lock.lastIndexOf('-') + 1))
  if (!(pid > 0) || !alive(pid)) return // stale: Chromium takes it over
  const cmd = Bun.spawnSync(['ps', '-o', 'command=', '-p', String(pid)])
    .stdout.toString()
    .trimEnd()
  if (!cmd.startsWith(`${exe} `) || !`${cmd} `.includes(` --user-data-dir=${dir} `))
    throw new Error(t('open.profileBusy', { dir, pid }))
  for (const [sig, ms] of [
    ['SIGTERM', 3000],
    ['SIGKILL', 1000],
  ] as const) {
    try {
      process.kill(pid, sig)
    } catch {}
    for (const end = Date.now() + ms; alive(pid) && Date.now() < end;) await Bun.sleep(50)
    if (!alive(pid)) return
  }
  throw new Error(t('open.profileBusy', { dir, pid }))
}

// A CLI that ignores both $BROWSER and the PATH shims (or opens nothing on a headless host) still prints its URL.
// This long after the last new one that looks like an authorization, with no OSC, it is asked about; a docs link
// alone is not (the client log lists them).
export const loginLimits = { fallbackMs: 3000 } // mutable for tests
const PRINTED = /https:\/\/[^\s\x1b\x07"'<>]+(?=[\s\x1b])/g
const AUTHISH = /auth|login|device|redirect_uri=/i // auth: authorize, oauth too
function authUrl(urls: string[]) {
  return urls.findLast((u) => {
    try {
      const x = new URL(u)
      return AUTHISH.test(x.pathname + x.search)
    } catch {
      return false
    }
  })
}

// Logins in progress, for a client exiting mid-login: its browser and profile must not outlive it. A login is
// registered before anything is spawned; once endLogins is called none can start (the caller is exiting), and it
// loops until none is left.
const logins = new Set<Pick<Relay, 'close' | 'kill'>>()
let ending = false
export async function endLogins() {
  ending = true
  while (logins.size) await Promise.all([...logins].map((r) => (r.kill?.(), r.close())))
}
export const resetLoginsForTests = () => void (ending = false)

export interface Relay {
  argv: string[]
  data(b: Uint8Array): void // the terminal's bytes; written on without the OSCs
  open(url: string): Promise<void> // through the host, in the chosen browser; rejects with why none started. Nothing after close
  close(): Promise<void> // the login ended: the browser is killed, a one-time profile removed. Final: nothing opens after
  kill?: () => void // ends the login itself (its ssh)
  attach(kill: () => void): void // by whoever spawned argv; a login closed meanwhile is killed at once
}

// The client's side of a login, one line per event, for a login that doesn't open its page (the host keeps its own
// in ~/.duckdock/login.log): ~/.config/duckdock/login.log, private, its last 200 lines kept. serve and the TUI pass it.
export function loginLog(line: string) {
  const f = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'duckdock', 'login.log')
  try {
    mkdirSync(dirname(f), { recursive: true, mode: 0o700 }) // the mode applies to dirs it makes
    const old = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).slice(-199) : []
    writeFileSync(f, [...old, `${new Date().toISOString()} ${line}`, ''].join('\n'), { mode: 0o600 })
    chmodSync(f, 0o600) // a file from before keeps its mode on write
  } catch {}
}
// A URL as logged: scheme, host and path; of the query only redirect_uri's origin (it tells the localhost callback
// from the manual-code page). No user info, other parameters or fragment.
export function logUrl(u: string) {
  try {
    const x = new URL(u)
    let r = ''
    try {
      r = ` redirect=${new URL(x.searchParams.get('redirect_uri') ?? '').origin}`
    } catch {}
    return `${x.protocol}//${x.host}${x.pathname}${r}`
  } catch {
    return '(not a URL)'
  }
}

// A URL the login wants opened, once each (serve: the app's ask; the TUI: the way picked before the login); viaHost
// opens it through the host (Relay.open).
export type Ask = (url: string, viaHost: () => Promise<void>) => void

// write: where the terminal's output goes, only the login's own. ask: by default through the host, a failure logged.
// Synchronous up to its registration: endLogins can't miss it.
export function hostLogin(
  host: string,
  argv: string[],
  write: (b: Uint8Array) => void,
  browser: HostBrowser | null = findBrowser(),
  log: (line: string) => void = () => {},
  ask?: Ask,
): Relay {
  if (ending) throw new Error(t('login.ending'))
  const port = freePort()
  log(
    `${host}: start ${argv[0]} port=${port} browser=${browser ? `${browser.exe} profile=${browser.profile}` : 'none'}`,
  )
  const procs: Subprocess[] = []
  let profile = '',
    held = '',
    seen = '',
    got = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    closing: Promise<void> | undefined
  const printed = new Set<string>()
  const asked = new Set<string>()
  const want = (url: string) => {
    // Once each: gh prints its URL, waits for Enter, then opens it, by which time the fallback may have asked.
    if (closing || !/^https?:\/\//.test(url) || asked.has(url)) return
    asked.add(url)
    log(`${host}: open ${logUrl(url)}`)
    ;(ask ?? ((_, via) => void via().catch(() => log(`${host}: not opened`))))(url, () => r.open(url)) // the error has the URL; the log never does
  }
  const fallback = () => {
    if (got || closing) return
    // A URL in the line still open is in a prompt (gh: "Press Enter to open <url> in your browser... "): the CLI opens
    // it once answered and goes on only then (gh polls for the device after that Enter). Asked again later.
    if (/https:\/\//.test(seen.slice(seen.lastIndexOf('\n') + 1)))
      return void (timer = setTimeout(fallback, loginLimits.fallbackMs))
    const url = authUrl([...printed])
    log(
      `${host}: no OSC ${loginLimits.fallbackMs} ms after a printed URL; fallback ${url ? logUrl(url) : `none of ${[...printed].map(logUrl).join(', ')}`}`,
    )
    if (url) want(url)
  }
  // One cleanup however often it is asked for; the relay stays registered until it is done, so endLogins waits too.
  const close = () =>
    (closing ??= (async () => {
      log(`${host}: close${got ? '' : ' (no OSC came)'}`)
      clearTimeout(timer)
      const ps = procs.splice(0)
      ps.forEach((p) => p.kill())
      await Promise.all(
        ps.map((p) => Promise.race([exitOf(p), Bun.sleep(3000).then(() => (p.kill('SIGKILL'), exitOf(p)))])),
      )
      if (profile) rmSync(profile, { recursive: true, force: true })
    })().finally(() => logins.delete(r)))
  const r: Relay = {
    argv: host === 'local' ? relayArgv(argv) : loginArgv(host, argv, port),
    close,
    async open(url) {
      if (closing) return
      if (host === 'local') throw new Error('no tunnel to the local host')
      if (!browser) throw new Error(t('login.noBrowser', { host, url, port }))
      try {
        // A kept profile's browser is the host's, on its link tunnel (hostBrowse): a login and chat links on one host
        // share it, and the login's end leaves it. A one-time one is the login's own, on its tunnel.
        if (browser.profile !== 'once') return await hostBrowse(host, url, browser, log)
        // A second URL goes to the same profile: Chromium hands it to the running instance.
        profile ||= browserProfile(browser, host)
        procs.push(spawnBrowser(browserArgv(browser.exe, profile, port, url)))
      } catch (e) {
        log(`${host}: browser failed: ${(e as Error)?.message ?? e}`)
        throw new Error(
          t('login.browserFailed', {
            browser: browser.exe,
            error: String((e as Error)?.message ?? e),
            host,
            url,
            port,
          }),
        )
      }
    },
    attach(kill) {
      r.kill = kill
      if (closing) kill()
    },
    data(b) {
      let s = held + Buffer.from(b).toString('latin1'),
        out = '' // latin1: bytes as they are
      held = ''
      for (let i; (i = s.indexOf(OSC)) >= 0;) {
        const j = s.indexOf('\x07', i)
        if (j < 0 && s.length - i < 4096) {
          held = s.slice(i)
          s = s.slice(0, i)
          break
        } // its end in the next chunk
        if (j < 0) {
          s = s.slice(0, i)
          break
        } // never ended: dropped, not shown
        const body = Buffer.from(s.slice(i + OSC.length, j), 'latin1').toString()
        out += s.slice(0, i)
        s = s.slice(j + 1)
        log(`${host}: OSC ${body.startsWith('Open=') ? 'Open' : body === 'Done' ? 'Done' : 'other'}`)
        if (!body.startsWith('Open=')) {
          if (body === 'Done') void close()
          continue
        }
        got = true
        clearTimeout(timer)
        want(body.slice(5))
      }
      for (let k = Math.min(OSC.length - 1, s.length); !held && k > 0; k--)
        if (OSC.startsWith(s.slice(-k))) ((held = s.slice(-k)), (s = s.slice(0, -k)))
      out += s
      // Not for a local login: a CLI that opens no shim there opened the page itself (codex on macOS asks the system
      // directly), and an ask would open it twice.
      if (!got && host !== 'local') {
        seen = (seen + out).slice(-4096)
        for (const [u] of seen.matchAll(PRINTED)) {
          if (printed.has(u)) continue
          printed.add(u)
          // Each new authorization-looking URL restarts the wait (one may come after a prompt); the first URL of any
          // kind starts it, for the log line when none qualifies.
          if (!authUrl([u]) && timer !== undefined) continue
          clearTimeout(timer)
          timer = setTimeout(fallback, loginLimits.fallbackMs)
        }
      }
      if (out) write(Buffer.from(out, 'latin1'))
    },
  }
  logins.add(r)
  return r
}

// The TUI's login: stdout piped through the relay, stdin and stderr stay the terminal's (ssh -t needs its tty). A local
// one's shims can't use that terminal (the user's, not a pty of the relay's): DD_SHIM_TTY.
export async function interactiveLogin(
  host: string,
  argv: string[],
  write = (b: Uint8Array) => void process.stdout.write(b),
  browser?: HostBrowser | null,
  log?: (line: string) => void,
  ask?: Ask,
) {
  const r = hostLogin(host, argv, write, browser, log, ask)
  try {
    const p = Bun.spawn(r.argv, {
      stdin: 'inherit',
      stdout: 'pipe',
      stderr: 'inherit',
      env: host === 'local' ? { ...process.env, DD_SHIM_TTY: '/dev/null/tty' } : undefined,
    })
    r.attach(() => p.kill())
    const rd = p.stdout.getReader()
    const copied = (async () => {
      for (let c; !(c = await rd.read()).done;) r.data(c.value)
    })().catch(() => {})
    const code = await exitOf(p)
    // As serve: the output's end, but not forever (Bun can lose the EOF, a background job can hold the pipe).
    await Promise.race([copied, Bun.sleep(1000)])
    void rd.cancel().catch(() => {})
    return code ?? -1
  } finally {
    await r.close()
  }
}

// Links through the host outside a login (a chat's), and a login's pages in a kept profile: one tunnel of their own
// per host (ssh -N -D) and one browser on it, which later links open in (Chromium hands a URL for a running profile to
// that instance, a tab). Both go when that browser exits; registered as a login is, so a client exiting closes them
// too. Resolves once the link is handed to the browser. A macOS browser whose windows are closed keeps running, and
// its tunnel with it, until quit: Chromium tells no one about its last window closing.
// One per profile: by its dir (a kept one: the browser and kind are in it), a one-time one by browser and host. A
// shared profile serves one host at a time: another host's link restarts its browser on that host's tunnel, the tabs
// restored. Opens of one profile run one after another, so none hands its URL to a browser on another proxy.
type Browse = { host: string; port: number; profile: string; procs: Subprocess[]; close(): Promise<void> }
const browsing = new Map<string, Browse>()
const queue = new Map<string, Promise<unknown>>() // ponytail: one settled promise kept per profile ever used
// No url: a bare browser on the tunnel (the host menu's Open a browser).
export async function hostBrowse(
  host: string,
  url: string | undefined,
  browser: HostBrowser | null = findBrowser(),
  log: (line: string) => void = () => {},
) {
  if (ending) throw new Error(t('login.ending'))
  if (url !== undefined && !/^https?:\/\//.test(url)) throw new Error(`refusing to open ${url}`)
  if (!browser) throw new Error(t('open.noBrowser', { host }))
  const key = browser.profile === 'once' ? `once ${browser.id} ${host}` : browserProfile(browser, host)
  const run = (queue.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (ending) throw new Error(t('login.ending'))
      const b = browsing.get(key)
      if (b?.host === host) {
        log(`${host}: browse ${url ? logUrl(url) : '(no url)'} (open browser)`)
        b.procs.push(spawnBrowser(browserArgv(browser.exe, b.profile, b.port, url).filter((a) => a !== '--new-window')))
        return
      }
      if (b) await b.close()
      await startBrowse(key, host, url, browser, !!b, log)
    })
  queue.set(key, run)
  await run
}

async function startBrowse(
  key: string,
  host: string,
  url: string | undefined,
  browser: HostBrowser,
  restore: boolean,
  log: (line: string) => void,
) {
  if (ending) throw new Error(t('login.ending')) // the client exited while the last browser closed
  const port = freePort(),
    procs: Subprocess[] = []
  log(`${host}: browse ${url ? logUrl(url) : '(no url)'} port=${port} profile=${browser.profile}`)
  const tunnel = Bun.spawn([...ssh(), '-N', '-D', `127.0.0.1:${port}`, '-o', 'ExitOnForwardFailure=yes', host], {
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const why = lastLine(tunnel.stderr)
  let closing: Promise<void> | undefined
  const close = () =>
    (closing ??= (async () => {
      if (browsing.get(key) === me) browsing.delete(key)
      tunnel.kill()
      procs.forEach((p) => p.kill())
      await Promise.all([
        exitOf(tunnel),
        ...procs.map((p) => Promise.race([exitOf(p), Bun.sleep(3000).then(() => (p.kill('SIGKILL'), exitOf(p)))])),
      ])
      if (browser.profile === 'once' && me.profile) rmSync(me.profile, { recursive: true, force: true })
      log(`${host}: browse closed`)
    })().finally(() => logins.delete(me)))
  const me: Browse = { host, port, profile: '', procs, close }
  logins.add(me)
  browsing.set(key, me)
  void exitOf(tunnel).then(close)
  // Up once its port takes a connection; ssh may still be asking the host for its keys.
  for (const end = Date.now() + 15_000; ; await Bun.sleep(100)) {
    if (closing || Date.now() > end) {
      await close()
      throw new Error(t('open.tunnelFailed', { host, error: await why }))
    }
    const up = await Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } }).then(
      (s) => (s.end(), true),
      () => false,
    )
    if (up) break
  }
  try {
    if (browser.profile !== 'once') await freeProfile(key, browser.exe)
    if (closing) throw new Error(t('login.ending')) // closed meanwhile (a client exiting): nothing starts after
    me.profile = browserProfile(browser, host) // after the last browser on it is gone: its prefs can't be saved over
    const argv = browserArgv(browser.exe, me.profile, port, url)
    if (restore) argv.splice(1, 0, '--restore-last-session')
    procs.push(spawnBrowser(argv))
  } catch (e) {
    await close()
    throw e
  }
  void exitOf(procs[0]!).then(close)
}

// A host's port here (a view's iframe, a loopback link opened in this machine's browser): one ssh -L per host and port, shared by refs (each
// hostForward one, given back by hostUnforward with its id) and closed when the last is; registered as a login is, so
// a client exiting closes it too. Resolves with the local port once it takes a connection, and the forward's id. The
// same number as the host's where free: a page may check its Host header (floorplan's serve answers 403 to another).
// Keepalive as conn.ts's bridge: a forward dead after sleep exits, and the next open starts another. v6: to the host's
// ::1, for a server that listens there only (sshd resolves localhost to 127.0.0.1 alone on some hosts).
type Forward = { id: number; refs: number; up: Promise<number>; close(): Promise<void> }
const forwards = new Map<string, Forward>()
const claimed = new Set<number>() // local ports picked by a forward still starting: another host's would see them free
let forwardId = 0
const connects = (port: number) =>
  Bun.connect({ hostname: '127.0.0.1', port, socket: { data() {} } }).then(
    (s) => (s.end(), true),
    () => false,
  )
export async function hostForward(host: string, port: number, log: (line: string) => void = () => {}, v6 = false) {
  if (ending) throw new Error(t('login.ending'))
  const key = `${host} ${port}${v6 ? ' v6' : ''}`
  let f = forwards.get(key)
  if (!f) {
    let tunnel: Subprocess | undefined, closing: Promise<void> | undefined
    const me: Forward = {
      id: ++forwardId,
      refs: 0,
      up: null!,
      close: () =>
        (closing ??= (async () => {
          if (forwards.get(key) === me) forwards.delete(key)
          tunnel?.kill()
          if (tunnel) await exitOf(tunnel)
          logins.delete(me)
        })()),
    }
    me.up = (async () => {
      // ponytail: a taken port falls back to a free one, whose Host header such a page refuses; a Host-rewriting proxy if it bites
      let at = !claimed.has(port) && !(await connects(port)) ? port : freePort()
      while (claimed.has(at)) at = freePort()
      claimed.add(at)
      try {
        if (closing || ending) throw new Error(t('login.ending'))
        log(`${host}: forward ${port} to ${at}`)
        const p = (tunnel = Bun.spawn(
          [
            ...ssh(),
            '-N',
            '-L',
            `127.0.0.1:${at}:${v6 ? '[::1]' : '127.0.0.1'}:${port}`,
            '-o',
            'ExitOnForwardFailure=yes',
            '-o',
            'ServerAliveInterval=15',
            '-o',
            'ServerAliveCountMax=2',
            host,
          ],
          { stdio: ['ignore', 'ignore', 'pipe'] },
        ))
        const why = lastLine(p.stderr)
        let exited = false
        void exitOf(p).then(() => ((exited = true), log(`${host}: forward ${port} closed`), me.close()))
        for (const end = Date.now() + 15_000; ; await Bun.sleep(100)) {
          if (exited || closing || Date.now() > end) {
            await me.close()
            throw new Error(t('open.tunnelFailed', { host, error: await why }))
          }
          if (await connects(at)) return at
        }
      } catch (e) {
        await me.close()
        throw e
      } finally {
        claimed.delete(at)
      }
    })()
    logins.add(me)
    forwards.set(key, me)
    f = me
  }
  f.refs++
  return { port: await f.up, id: f.id }
}
// A ref given back: by its forward's id, so one held on a forward since gone never closes its successor.
export function hostUnforward(host: string, port: number, id: number) {
  const f = forwards.get(`${host} ${port}`)
  if (f?.id === id && --f.refs <= 0) void f.close()
}

// A process's stderr read to its end, its last line kept for an error: Bun would hold all a long-lived ssh writes.
async function lastLine(s: ReadableStream<Uint8Array>) {
  let last = '',
    rest = ''
  const d = new TextDecoder()
  for await (const c of s) {
    const lines = (rest + d.decode(c, { stream: true })).split('\n')
    rest = lines.pop()!
    last = lines.findLast((l) => l.trim()) ?? last
  }
  return (rest.trim() || last).trim()
}
