import { rmSync } from 'node:fs'

// A remote agent login goes out through the host's network, though nobody sits at the host: the ssh that runs it
// also opens a SOCKS tunnel (-D), the login's browser opener is replaced by shims handing the URL back over the
// terminal as an OSC, and the client asks how to open it: through the host is a Chromium-family browser (which, and
// its profile: Settings › General) proxied through the tunnel, so the OAuth pages and the CLI's http://localhost
// callback both see the host. Used by serve (the app's login tab, local logins too: no tunnel) and the TUI
// (interactive with stdout piped).
import type { Subprocess } from 'bun'

import { exitOf } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { hostBrowse } from './browse.ts'
import { browserArgv, browserProfile, findBrowser, spawnBrowser, type HostBrowser } from './browser.ts'
import { terminalArgv } from './conn.ts'
import { ending, freePort, logins, logUrl, stop } from './held.ts'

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

export interface Relay {
  argv: string[]
  data(b: Uint8Array): void // the terminal's bytes; written on without the OSCs
  open(url: string): Promise<void> // through the host, in the chosen browser; rejects with why none started. Nothing after close
  close(): Promise<void> // the login ended: the browser is killed, a one-time profile removed. Final: nothing opens after
  kill?: () => void // ends the login itself (its ssh)
  attach(kill: () => void): void // by whoever spawned argv; a login closed meanwhile is killed at once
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
  if (ending()) throw new Error(t('login.ending'))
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
      await Promise.all(ps.map(stop))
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
