import { afterAll, afterEach, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'

import { exitOf } from '../hostd/proc.ts'
import { t } from '../i18n/index.ts'
import { alive, sh, until } from '../test-hostd.ts'
import { hostBrowse } from './browse.ts'
import { browserArgv, browserProfile, findBrowser, findBrowsers, type HostBrowser } from './browser.ts'
import { endLogins, loginLog, resetLoginsForTests } from './held.ts'
import { hostLogin, interactiveLogin, loginLimits } from './hostlogin.ts'
import { loginCmd } from './native.ts'
import { readHostBrowser, writeLinks, type BrowserProfile } from './prefs.ts'

const dir = mkdtempSync(join(tmpdir(), 'dd-hostlogin-'))
const fake = (exe: string, profile: BrowserProfile = 'once'): HostBrowser => ({
  id: 'fake',
  name: 'Fake',
  exe,
  profile,
})
// ssh stand-in: records its argv, runs the remote command line with the login shell ($DD_SHELL, else sh) as the host
// would, in the host user's home (a temp one: the login keeps its shims under ~/.duckdock).
const ssh = sh(
  dir,
  'ssh',
  `case " $* " in *" -N "*) exec "${dir}/ssh-tunnel" "$@";; esac
printf '%s\\n' "$@" > "${dir}/ssh.args"\necho $$ > "${dir}/ssh.pid"\nexport HOME="\${DD_HOME:-${dir}/home}"\nfor a; do :; done\n"\${DD_SHELL:-sh}" -c "$a"`,
)
// Browser stand-in, as Chromium: a start on a profile whose SingletonLock names a live process hands its URL to it
// ("fwd <pid> <url>" in launches) and exits; otherwise it takes the lock ("start <pid> <proxy> <url> <its
// Preferences>"). It records its argv, plays the user finishing the login (the callback reaches the CLI), then stays
// up until killed; on TERM, term first. TERM is trapped before its start line and its browser.pid: a test waits for
// either. browser.args and browser.pid come whole, by mv: a test reads them as soon as they are there.
const chromish = (name: string, term = '') =>
  fake(
    sh(
      dir,
      name,
      `printf '%s\\n' "$@" > "${dir}/browser.args.$$"; mv "${dir}/browser.args.$$" "${dir}/browser.args"
for a; do case $a in --user-data-dir=*) d=\${a#*=};; --proxy-server=*) px=\${a#*=};; esac; done
for u; do :; done
o=$(readlink "$d/SingletonLock" 2>/dev/null); o=\${o##*-}
if [ -n "$o" ] && kill -0 "$o" 2>/dev/null; then echo "fwd $o $u" >> "${dir}/launches"; exit 0; fi
trap 'kill $! 2>/dev/null; ${term} exit 0' TERM
ln -sf "$(hostname)-$$" "$d/SingletonLock"; touch "$d/Local State"
echo "start $$ $px $u $(cat "$d/Default/Preferences" 2>/dev/null)" >> "${dir}/launches"
echo $$ > "${dir}/browser.pid.new"; mv "${dir}/browser.pid.new" "${dir}/browser.pid"
curl -s "$u" > /dev/null
sleep 60 & wait`,
    ),
  )
const browser = chromish('browser')
// Agent CLI stand-in: opens its callback URL through $BROWSER or xdg-open, then waits for the callback. The opener runs
// detached (setsid), as claude's `open` package spawns it: no controlling terminal, so no /dev/tty.
const cli = join(dir, 'cli.ts')
writeFileSync(
  cli,
  `const done = Promise.withResolvers();
const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => (done.resolve(), new Response("ok")) });
const url = "http://127.0.0.1:" + s.port + "/cb";
console.log("waiting for the browser");
Bun.spawn(process.argv[2] === "browser" ? [process.env.BROWSER, url] : ["xdg-open", url], { stdio: ["ignore", "ignore", "inherit"], detached: true });
await done.promise;
console.log("logged in");
process.exit(0);`,
)
const was = { ssh: process.env.DUCKDOCK_SSH, fallbackMs: loginLimits.fallbackMs }
process.env.DUCKDOCK_SSH = ssh
const FALLBACK_MS = (loginLimits.fallbackMs = 1000)
// A test that feeds data() itself has no process to race the fallback: it takes a short one.
const FAST_MS = 300
const fast = () => void (loginLimits.fallbackMs = FAST_MS)
afterEach(() => void (loginLimits.fallbackMs = FALLBACK_MS))
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(gdir, { recursive: true, force: true })
  if (was.ssh === undefined) delete process.env.DUCKDOCK_SSH
  else process.env.DUCKDOCK_SSH = was.ssh
  loginLimits.fallbackMs = was.fallbackMs
})
afterEach(resetLoginsForTests) // endLogins closes admission for good: the client is exiting
const lines = (f: string) => readFileSync(join(dir, f), 'utf8').trimEnd().split('\n')
const has = (f: string) => existsSync(join(dir, f))
// The URL the browser stand-in was last started with, once it is.

// gh's device login, as the app runs it on a remote host: its stand-in and the user's browser, in a dir of their own.
const gdir = mkdtempSync(join(tmpdir(), 'dd-ghlogin-'))
// gh stand-in: records its calls. `auth login --web` shows a device code, waits for Enter, opens the device page
// with $GH_BROWSER (before $BROWSER, as gh does), then polls for the user's approval (no callback: device flow).
const gh = sh(
  gdir,
  'gh',
  `printf '%s\\n' "$*" >> "${gdir}/gh.calls"
echo "! First copy your one-time code: ABCD-1234"
printf 'Press Enter to open https://github.com/login/device in your browser... '
read x
"\${GH_BROWSER:-$BROWSER}" https://github.com/login/device
for i in 1 2 3 4 5 6 7 8 9 10; do [ -f "${gdir}/approved" ] && exit 0; sleep 0.2; done
echo "authorization timed out"; exit 1`,
)
// The user's browser: records the URL and approves the device.
const ghBrowser = {
  id: 'fake',
  name: 'Fake',
  exe: sh(
    gdir,
    'browser',
    `for u; do :; done\necho "$u" > "${gdir}/browser.url"\ntouch "${gdir}/approved"\nexec sleep 30`,
  ),
  profile: 'once' as const,
}
// pause: how long the user takes to press Enter at gh's prompt.
async function ghLogin(withBrowser: boolean, pause = 0) {
  for (const f of ['gh.calls', 'browser.url', 'approved']) rmSync(join(gdir, f), { force: true })
  let out = ''
  const r = hostLogin(
    'box',
    loginCmd('gh', gh),
    (b) => void (out += Buffer.from(b).toString()),
    withBrowser ? ghBrowser : null,
  )
  // A host where GH_BROWSER is set to something else: the login's own wins.
  const p = Bun.spawn(r.argv, {
    env: { ...process.env, GH_BROWSER: '/bin/false' },
    terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) },
  })
  await until(() => out.includes('Press Enter'), 5000, "gh's prompt")
  await Bun.sleep(pause)
  const early = existsSync(join(gdir, 'browser.url'))
  p.terminal!.write('\r')
  const code = await exitOf(p)
  await r.close()
  return { code, out, early, calls: readFileSync(join(gdir, 'gh.calls'), 'utf8').trim().split('\n') }
}

test("remote relay: the CLI's browser call comes back as an OSC; the browser goes through the tunnel; both ends log, privately; the shims, the watcher and the TUI's stream hold; a page is asked about", async () => {
  {
    // remote login: the CLI's browser call reaches this side as an OSC, the browser goes through the tunnel and dies with the login
    for (const how of ['browser', 'xdg-open']) {
      rmSync(join(dir, 'browser.args'), { force: true })
      let out = ''
      // As serve runs it: in a PTY, so the shims' /dev/tty is the terminal.
      const r = await hostLogin(
        'box',
        [process.execPath, cli, how],
        (b) => void (out += Buffer.from(b).toString()),
        browser,
      )
      const p = Bun.spawn(r.argv, { terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } })
      expect(await exitOf(p)).toBe(0)
      await until(() => out.includes('logged in'), 5000, "the login's last output")
      await r.close()

      expect(out).toContain('waiting for the browser')
      expect(out).toContain('logged in')
      expect(out).not.toContain('duckdock') // the login's own output only
      expect(out).not.toContain('1337;Duckdock')
      const sa = lines('ssh.args')
      expect(sa).not.toContain('-D') // the browser's tunnel is its keeper's, never the login's ssh
      expect(sa.slice(-3, -1)).toEqual(['-t', 'box'])
      expect(sa.length).toBe(sa.indexOf('box') + 2) // the remote command: one line, no "!" (csh)
      expect(sa.at(-1)).not.toContain('!')
      const ba = lines('browser.args')
      const profile = ba[0]!.replace('--user-data-dir=', '')
      expect(profile.startsWith(join(tmpdir(), 'duckdock-login-'))).toBe(true)
      const port = portOf(ba[1]!)
      expect(ba.slice(1, -1)).toEqual([
        `--proxy-server=socks5://127.0.0.1:${port}`,
        '--proxy-bypass-list=<-loopback>',
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-background-networking',
        '--no-first-run',
        '--no-default-browser-check',
        '--new-window',
        '--window-name=box',
      ])
      expect(lines('tunnels').at(-1)!.startsWith('box ')).toBe(true) // through a keeper's tunnel to the host
      expect(ba.at(-1)).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cb$/)
      expect(existsSync(profile)).toBe(false)
      expect(alive(Number(lines('browser.pid')[0]))).toBe(false)
    }
  }
  {
    resetLoginsForTests()
    // both ends log the login: the host's ~/.duckdock/login.log and the client's log callback
    rmSync(join(dir, 'home/.duckdock/login.log'), { force: true })
    const log: string[] = []
    const r = hostLogin(
      'box',
      [process.execPath, cli, 'browser'],
      () => {},
      browser,
      (l) => void log.push(l),
    )
    const p = Bun.spawn(r.argv, { terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } })
    expect(await exitOf(p)).toBe(0)
    await r.close()
    const host = readFileSync(join(dir, 'home/.duckdock/login.log'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => l.replace(/^\S+ /, ''))
    expect(host[0]).toMatch(/^start tty=\/dev\/\S+ shell=\S* dir=\S+\/\.duckdock\/login\.\w+ cmd=\S+$/)
    expect(host[1]).toMatch(/^shim open via=tty tty=\/dev\/\S+$/)
    expect(host.at(-1)).toBe('exit rc=0')
    expect(log[0]).toMatch(/^box: start \S+ browser=\S+ profile=once$/)
    expect(log.slice(1, 3).map((l) => l.replace(/\d+/g, 'N'))).toEqual([
      'box: OSC Open',
      'box: open http://N.N.N.N:N/cb',
    ])
    expect(log).toContain('box: OSC Done')
    expect(log.slice(-2)).toEqual(['box: close', 'box: browse closed']) // a one-time profile's browser ends with its login
  }
  {
    resetLoginsForTests()
    // logged URLs: none on the host; the client's has scheme, host, path and redirect_uri's origin; the URL opened stays whole
    const url =
      'https://u:pw@auth.example/oauth/authorize?code=SECRET&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fcb&state=S#frag'
    const { code, out, log, host } = await relayed(`"$BROWSER" '${url}'`)
    expect(code).toBe(0)
    expect(out).not.toContain(url) // no note in the terminal
    const shim = host.find((l) => l.includes(' shim '))!
    expect(shim.replace(/^\S+ /, '').replace(/tty=\S+/, 'tty=T')).toBe('shim open via=tty tty=T')
    expect(host.filter((l) => l.includes('auth.example'))).toEqual([]) // no URL on the host: the call and its write only
    expect(log).toContain('box: open https://auth.example/oauth/authorize redirect=http://localhost:1455')
    for (const secret of ['SECRET', 'u:pw@', 'state=S', '#frag'])
      expect([secret, [...host, ...log].some((l) => l.includes(secret))]).toEqual([secret, false])
  }
  {
    resetLoginsForTests()
    // the logs are private: 0600 files, a 0700 dir where made, also for a file that was there
    const home = join(dir, 'home-perm')
    const { hostLog } = await relayed('"$BROWSER" https://auth.example/oauth/x', {}, home)
    expect((statSync(hostLog).mode & 0o777).toString(8)).toBe('600')
    expect((statSync(join(home, '.duckdock')).mode & 0o777).toString(8)).toBe('700')
    const xdg = join(dir, 'xdg')
    const old = process.env.XDG_CONFIG_HOME
    process.env.XDG_CONFIG_HOME = xdg
    try {
      loginLog('first')
      expect((statSync(join(xdg, 'duckdock')).mode & 0o777).toString(8)).toBe('700')
      chmodSync(join(xdg, 'duckdock/login.log'), 0o644)
      loginLog('second')
      expect((statSync(join(xdg, 'duckdock/login.log')).mode & 0o777).toString(8)).toBe('600')
    } finally {
      if (old === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = old
    }
  }
  {
    resetLoginsForTests()
    // a ~/.duckdock that can't be written costs the log, not the login: shims from mktemp, no errors shown
    const home = join(dir, 'home-ro')
    rmSync(home, { recursive: true, force: true })
    mkdirSync(join(home, '.duckdock'), { recursive: true })
    chmodSync(join(home, '.duckdock'), 0o500)
    try {
      const { code, out, log, host } = await relayed(
        '"$BROWSER" https://auth.example/oauth/x; echo done',
        {},
        home,
        false,
      )
      expect(code).toBe(0)
      expect(log).toContain('box: OSC Open')
      expect(out).toContain('done')
      expect(out).not.toMatch(/denied|cannot|No such file/i)
      expect(host).toEqual([])
    } finally {
      chmodSync(join(home, '.duckdock'), 0o700)
    }
  }
  {
    resetLoginsForTests()
    // an opener that can't write the terminal: the URL arrives through the watcher, once; the log says why
    // An opener that can't open the terminal by path (an Ubuntu host's claude: rc 2, cause unknown): here the CLI makes
    // its tty unwritable first. The URL still arrives, once, through the shim dir and the prelude's watcher.
    const { code, log, host } = await relayed(
      't=$(tty); chmod u-w "$t"; "$BROWSER" https://auth.example/oauth/x; sleep 1; chmod u+w "$t"',
    )
    expect(code).toBe(0)
    expect(log.filter((l) => l === 'box: OSC Open')).toEqual(['box: OSC Open'])
    expect(log).toContain('box: open https://auth.example/oauth/x')
    const shim = host.find((l) => l.includes(' shim '))!
    expect(shim).toMatch(/ shim open via=file tty=\S+ error=.*(denied|Permission)/i)
  }
  {
    resetLoginsForTests()
    // an unwritable shim dir with a writable terminal: the URL goes straight to the terminal (via=tty)
    // The stderr capture must not veto the tty write: a shim dir the opener can't write into leaves the write as is.
    const { code, log, host } = await relayed(
      'd=${BROWSER%/*}; chmod u-w "$d"; "$BROWSER" https://auth.example/oauth/y; chmod u+w "$d"',
    )
    expect(code).toBe(0)
    expect(log.filter((l) => l === 'box: OSC Open')).toEqual(['box: OSC Open'])
    expect(host.find((l) => l.includes(' shim '))).toMatch(/ shim open via=tty tty=\S+$/)
  }
  {
    resetLoginsForTests()
    // the watcher is stopped by the login's exit, not left to its poll
    // The watcher stops with the login, at once: the EXIT trap kills it by the pid it wrote (its kill -0 poll alone
    // would leave it up to 0.2 s, and for good while a dead login waits unreaped).
    const home = join(dir, 'home')
    rmSync(join(home, 'w.pid'), { force: true })
    const r = hostLogin('box', ['sh', '-c', 'sleep 0.5; cp "${BROWSER%/*}/w" "$HOME/w.pid"'], () => {}, null)
    const p = Bun.spawn(r.argv, {
      env: { ...process.env, DD_HOME: home },
      terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) },
    })
    expect(await exitOf(p)).toBe(0)
    const pid = Number(readFileSync(join(home, 'w.pid'), 'utf8'))
    expect([pid > 0, alive(pid)]).toEqual([true, false])
    await r.close()
  }
  {
    resetLoginsForTests()
    // the host log stays at 200 lines through a login that calls the browser 300 times
    const { host } = await relayed(
      'i=0; while [ $i -lt 300 ]; do "$BROWSER" https://auth.example/oauth/x; i=$((i+1)); done',
    )
    expect(host.length).toBeLessThanOrEqual(200)
    expect(host.at(-1)).toMatch(/ exit rc=0$/)
  }
  {
    resetLoginsForTests()
    // gh's GH_BROWSER survives a HOME with a space (gh splits it like a shell)
    // gh stand-in: GH_BROWSER split on blanks, as shlex does for an unquoted path.
    const { log, host } = await relayed(
      'set -- $GH_BROWSER; "$@" https://github.com/login/device',
      {},
      join(dir, 'home with space'),
    )
    expect(host.some((l) => / shim open via=tty tty=\S+$/.test(l))).toBe(true)
    expect(log).toContain('box: open https://github.com/login/device')
  }
  {
    resetLoginsForTests()
    // no Chromium-family browser: opening through the host says why, with the URL and no proxy; nothing in the terminal
    let out = ''
    const errs: string[] = []
    const r = await hostLogin(
      'box',
      ['sh', '-c', '"$BROWSER" https://auth.example/x; echo after'],
      (b) => void (out += Buffer.from(b).toString()),
      null,
      undefined,
      (_, via) => void via().catch((e) => errs.push((e as Error).message)),
    )
    const p = Bun.spawn(r.argv, { terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) } })
    expect(await exitOf(p)).toBe(0)
    await until(() => out.includes('after') && errs.length, 5000, 'the output and the refusal')
    await r.close()
    expect(errs).toEqual([t('login.noBrowser', { host: 'box', url: 'https://auth.example/x' })])
    expect(out).toContain('after')
    expect(out).not.toContain('socks5')
  }
  {
    resetLoginsForTests()
    // TUI: stdout reaches the terminal byte for byte, without the OSC (split across writes)
    rmSync(join(dir, 'browser.args'), { force: true })
    const chunks: Uint8Array[] = []
    const osc = '\\033]1337;DuckdockOpen=https://auth.example/y\\007'
    const code = await interactiveLogin(
      'box',
      [
        'sh',
        '-c',
        // as a CLI: it waits for its page to open (the browser on its keeper takes a moment)
        `printf 'привет \\033[31mred\\033[0m ${osc.slice(0, 9)}'; sleep 0.2; printf '${osc.slice(9)} end\\n'; i=0; until [ -s '${dir}/browser.args' ] || [ $i -gt 150 ]; do sleep 0.1; i=$((i+1)); done`,
      ],
      (b) => void chunks.push(b),
      browser,
    )
    expect(code).toBe(0)
    const got = Buffer.concat(chunks).toString()
    expect(got).toBe('привет \x1b[31mred\x1b[0m  end\n')
    expect(lines('browser.args').at(-1)).toBe('https://auth.example/y')
  }
  {
    resetLoginsForTests()
    // a login's page is asked about: nothing opens and nothing is written until the answer; through the host opens the tunnel browser
    rmSync(join(dir, 'browser.args'), { force: true })
    let out = ''
    const asked: [string, boolean][] = []
    const r = hostLogin(
      'box',
      [process.execPath, cli, 'browser'],
      (b) => void (out += Buffer.from(b).toString()),
      browser,
      undefined,
      (u, via) => {
        asked.push([u, existsSync(join(dir, 'browser.args'))])
        setTimeout(via, 300) // the user answering
      },
    )
    const p = Bun.spawn(r.argv, { terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) } })
    expect(await exitOf(p)).toBe(0)
    await r.close()
    expect(asked.length).toBe(1)
    expect(asked[0]![0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/cb$/)
    expect(asked[0]![1]).toBe(false) // no browser before the answer
    expect(lines('browser.args').at(-1)).toBe(asked[0]![0])
    expect(lines('tunnels').at(-1)!.startsWith('box ')).toBe(true) // the tunnel browser: on a keeper's tunnel to the host
    expect(out.replace(/\s+/g, ' ').trim()).toBe('waiting for the browser logged in') // the CLI's lines, nothing of duckdock's
  }
  {
    resetLoginsForTests()
    // a local login is relayed too, without ssh: its page is asked about
    rmSync(join(dir, 'ssh.args'), { force: true })
    const asked: string[] = []
    let out = ''
    const r = hostLogin(
      'local',
      ['sh', '-c', '"$BROWSER" https://auth.example/local; echo done'],
      (b) => void (out += Buffer.from(b).toString()),
      browser,
      undefined,
      (u) => void asked.push(u),
    )
    expect(r.argv[0]).toBe('sh')
    const p = Bun.spawn(r.argv, {
      env: { ...process.env, HOME: join(dir, 'home') },
      terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) },
    })
    expect(await exitOf(p)).toBe(0)
    await r.close()
    expect(asked).toEqual(['https://auth.example/local'])
    expect(existsSync(join(dir, 'ssh.args'))).toBe(false)
    expect(out.trim()).toBe('done')
    await r.open('https://auth.example/local') // closed: nothing opens, no error
  }
  {
    resetLoginsForTests()
    // links through the host: one tunnel of their own (ssh -N -D) and one browser per host, later links in it; both gone when it closes
    const was = process.env.DUCKDOCK_SSH
    process.env.DUCKDOCK_SSH = tunnel
    try {
      for (const f of ['browser.args', 'browser.pid', 'tunnels']) rmSync(join(dir, f), { force: true })
      await hostBrowse('box', 'http://127.0.0.1:1/page', browser)
      const ta = lines('tunnel.args'),
        inner = ta[ta.indexOf('-D') + 1]!.slice(10)
      expect(ta.slice(-14)).toEqual([
        '-N',
        '-D',
        `127.0.0.1:${inner}`,
        '-o',
        'ExitOnForwardFailure=yes',
        '-o',
        'ServerAliveInterval=15',
        '-o',
        'ServerAliveCountMax=2',
        '-o',
        'ControlMaster=no',
        '-o',
        'ControlPath=none',
        'box',
      ])
      await until(() => has('browser.pid'), 5000, 'the browser')
      const ba = lines('browser.args'),
        profile = ba[0]!.replace('--user-data-dir=', ''),
        port = portOf(ba.find((a) => a.startsWith('--proxy-server='))!)
      expect(port).not.toBe(inner) // the keeper's own port, the tunnel behind it
      expect(await via(port)).toBe('box')
      expect(ba.slice(-2)).toEqual(['--window-name=box', 'http://127.0.0.1:1/page'])
      const first = Number(lines('browser.pid')[0])
      await hostBrowse('box', 'http://127.0.0.1:1/second', browser) // the same tunnel and profile, a tab (no --new-window)
      await until(() => lines('browser.args').at(-1) === 'http://127.0.0.1:1/second', 5000, 'the second link')
      expect(lines('browser.args').slice(0, -1)).toEqual(ba.slice(0, -1).filter((a) => a !== '--new-window'))
      expect(lines('tunnels').length).toBe(1)
      const second = Number(lines('browser.pid')[0])
      process.kill(first) // the user quits the browser
      await until(
        () => !alive(second) && !alive(Number(lines('tunnel.pid')[0])) && !existsSync(profile),
        5000,
        'the tunnel, browser and profile to go',
      )
      expect(lines('tunnels').length).toBe(1)

      await hostBrowse('box', 'http://127.0.0.1:1/again', browser) // a client exiting closes it too
      const pid = Number(lines('tunnel.pid')[0])
      await endLogins()
      expect(alive(pid)).toBe(false)

      process.env.DUCKDOCK_SSH = sh(dir, 'ssh-fails', "echo 'Permission denied (publickey).' >&2; exit 255")
      resetLoginsForTests()
      await expect(hostBrowse('box', 'http://127.0.0.1:1/x', browser)).rejects.toThrow(
        t('open.tunnelFailed', { host: 'box', error: 'Permission denied (publickey).' }),
      )
      await expect(hostBrowse('box', 'http://127.0.0.1:1/x', null)).rejects.toThrow(
        t('open.noBrowser', { host: 'box' }),
      )
    } finally {
      process.env.DUCKDOCK_SSH = was
    }
  }
  {
    resetLoginsForTests()
    // TUI: a local login is relayed too: its page is asked about, though the terminal is the user's
    // As the TUI runs it: in the user's own terminal (a PTY here), stdout piped.
    const script = join(dir, 'tui-local.ts')
    writeFileSync(
      script,
      `import { interactiveLogin } from ${JSON.stringify(join(import.meta.dir, 'hostlogin.ts'))};
  const code = await interactiveLogin("local", ["sh", "-c", '"$BROWSER" https://auth.example/tui; sleep 0.5; echo done'], (b) => void process.stdout.write(b), null, undefined, (u) => console.log("ASKED " + u));
  console.log("EXIT " + code);`,
    )
    let out = ''
    const p = Bun.spawn([process.execPath, script], {
      env: { ...process.env, HOME: join(dir, 'home') },
      terminal: { cols: 200, rows: 24, data: (_, b) => void (out += Buffer.from(b).toString()) },
    })
    await exitOf(p)
    expect(out).toContain('ASKED https://auth.example/tui')
    expect(out).toContain('done')
    expect(out).toContain('EXIT 0')
    expect(out).not.toContain('1337;Duckdock')
  }
  // GitHub's device login through the relay (loginCmd("gh")): the page opens, the code stays visible; the page waits
  // for gh's Enter (a page opened before got approved while gh sat on its prompt); nobody approves: it fails.
  {
    resetLoginsForTests()
    const { code, out, calls } = await ghLogin(true)
    expect(code).toBe(0)
    expect(readFileSync(join(gdir, 'browser.url'), 'utf8').trim()).toBe('https://github.com/login/device')
    expect(out).toContain('ABCD-1234')
    expect(out).not.toContain('1337;Duckdock')
    expect(calls).toEqual(['auth login --web --git-protocol https --hostname github.com']) // git: gh's own question decides
  }
  {
    resetLoginsForTests()
    const { code, early } = await ghLogin(true, loginLimits.fallbackMs + 1000)
    expect(early).toBe(false)
    expect(code).toBe(0)
    expect(readFileSync(join(gdir, 'browser.url'), 'utf8').trim()).toBe('https://github.com/login/device')
  }
  {
    resetLoginsForTests()
    const { code, out, calls } = await ghLogin(false) // nobody approves the device
    expect(code).toBe(1)
    expect(out).toContain('https://github.com/login/device') // gh's own prompt
    expect(out).not.toContain('duckdock')
    expect(existsSync(join(gdir, 'approved'))).toBe(false)
    expect(calls).toEqual(['auth login --web --git-protocol https --hostname github.com'])
  }
}, 250000)
// Runs `script` on the "host" through the relay as serve does; its client log lines, output and the host's log.
async function relayed(script: string, env: Record<string, string> = {}, home = join(dir, 'home'), fresh = true) {
  if (fresh) rmSync(join(home, '.duckdock'), { recursive: true, force: true })
  const log: string[] = []
  let out = ''
  const r = hostLogin(
    'box',
    ['sh', '-c', script],
    (b) => void (out += Buffer.from(b).toString()),
    null,
    (l) => void log.push(l),
  )
  const p = Bun.spawn(r.argv, {
    env: { ...process.env, DD_HOME: home, ...env },
    terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) },
  })
  const code = await exitOf(p)
  await r.close()
  const hostLog = join(home, '.duckdock/login.log')
  return { code, out, log, hostLog, host: existsSync(hostLog) ? readFileSync(hostLog, 'utf8').trim().split('\n') : [] }
}

test("printed-URL fallback: a CLI that ignores the shims has its latest authorization URL opened after a pause, a waiting prompt's only after it, unless an OSC came; never on a local login", async () => {
  {
    // a CLI that ignores the shims: its printed URL opens after a pause, unless an OSC came
    fast()
    rmSync(join(dir, 'browser.args'), { force: true })
    const r = await hostLogin('box', [], () => {}, browser)
    r.data(Buffer.from('Open this URL: https://auth.example/oauth/authorize?x=1\r\n'))
    await Bun.sleep(FAST_MS / 2)
    expect(existsSync(join(dir, 'browser.args'))).toBe(false)
    await until(() => has('browser.args'), 5000, 'the fallback')
    expect(lines('browser.args').at(-1)).toBe('https://auth.example/oauth/authorize?x=1')
    await r.close()

    rmSync(join(dir, 'browser.args'), { force: true })
    const q = await hostLogin('box', [], () => {}, null)
    q.data(Buffer.from('https://auth.example/printed\r\n\x1b]1337;DuckdockOpen=https://auth.example/osc\x07'))
    await Bun.sleep(FAST_MS + 300)
    expect(existsSync(join(dir, 'browser.args'))).toBe(false)
    await q.close()
  }
  {
    resetLoginsForTests()
    loginLimits.fallbackMs = FALLBACK_MS
    // fallback: a URL in a prompt still waiting for its answer opens only after it, if no OSC came then
    rmSync(join(dir, 'browser.args'), { force: true })
    fast()
    const r = hostLogin('box', [], () => {}, browser)
    r.data(Buffer.from('Press Enter to open https://auth.example/login/device in your browser... '))
    await Bun.sleep(FAST_MS + 300)
    expect(existsSync(join(dir, 'browser.args'))).toBe(false)
    r.data(Buffer.from('\r\n'))
    await until(() => has('browser.args'), 5000, 'the fallback')
    expect(lines('browser.args').at(-1)).toBe('https://auth.example/login/device')
    await r.close()
  }
  {
    resetLoginsForTests()
    loginLimits.fallbackMs = FALLBACK_MS
    // printed-URL fallback: the latest authorization-looking URL, not a docs link; none: nothing opens, nothing is added
    fast()
    rmSync(join(dir, 'browser.args'), { force: true })
    const r = await hostLogin('box', [], () => {}, browser)
    r.data(
      Buffer.from(
        'Docs: https://docs.example/getting-started\r\nOpen https://auth.example/oauth/authorize?client_id=1\r\n',
      ),
    )
    r.data(
      Buffer.from(
        'or https://example.com/x?redirect_uri=http%3A%2F%2Flocalhost%3A1455 then see https://docs.example/faq\r\n',
      ),
    )
    await until(() => has('browser.args'), 5000, 'the fallback')
    expect(lines('browser.args').at(-1)).toBe('https://example.com/x?redirect_uri=http%3A%2F%2Flocalhost%3A1455')
    await r.close()

    rmSync(join(dir, 'browser.args'), { force: true })
    let out = ''
    const q = await hostLogin('box', [], (b) => void (out += Buffer.from(b).toString()), browser)
    q.data(Buffer.from('Docs: https://docs.example/getting-started and https://example.com/pricing\r\n'))
    await Bun.sleep(FAST_MS + 500)
    expect(existsSync(join(dir, 'browser.args'))).toBe(false)
    expect(out).toBe('Docs: https://docs.example/getting-started and https://example.com/pricing\r\n')
    await q.close()
  }
  {
    resetLoginsForTests()
    loginLimits.fallbackMs = FALLBACK_MS
    // fallback: an authorization URL printed after the first wait still opens, the whole wait after it
    fast()
    rmSync(join(dir, 'browser.args'), { force: true })
    let out = ''
    const r = await hostLogin('box', [], (b) => void (out += Buffer.from(b).toString()), browser)
    r.data(Buffer.from('Docs: https://docs.example/start\r\nPress Enter to continue\r\n'))
    await Bun.sleep(FAST_MS + 300)
    expect(out).toBe('Docs: https://docs.example/start\r\nPress Enter to continue\r\n')
    r.data(Buffer.from('Open https://auth.example/oauth/authorize?c=1\r\n'))
    await Bun.sleep(FAST_MS / 2)
    expect(existsSync(join(dir, 'browser.args'))).toBe(false) // debounced from this URL, not the first
    await until(() => has('browser.args'), 5000, 'the fallback')
    expect(lines('browser.args').at(-1)).toBe('https://auth.example/oauth/authorize?c=1')
    await r.close()
  }
  {
    resetLoginsForTests()
    loginLimits.fallbackMs = FALLBACK_MS
    // a local login has no printed-URL fallback: a CLI that opened its page itself is not asked about again
    fast()
    rmSync(join(dir, 'browser.args'), { force: true })
    const asked: string[] = []
    const r = hostLogin(
      'local',
      [],
      () => {},
      browser,
      undefined,
      (u, via) => (asked.push(u), void via()),
    )
    r.data(Buffer.from('If your browser did not open, navigate to: https://auth.example/oauth/authorize?x=1\r\n'))
    await Bun.sleep(FAST_MS + 300)
    await r.close()
    expect(asked).toEqual([])
    expect(existsSync(join(dir, 'browser.args'))).toBe(false)
  }
}, 75000)
test('findBrowser: macOS app bundles, Linux PATH with a display, else none; the one prefs.json picks, else the first', () => {
  const home = join(dir, 'home'),
    app = join(home, 'Applications/Chromium.app/Contents/MacOS'),
    any = { profile: 'host' as const }
  mkdirSync(app, { recursive: true })
  writeFileSync(join(app, 'Chromium'), '')
  expect(findBrowser('darwin', home, {}, any)?.exe).toMatch(/\/Applications\/.*\.app\/Contents\/MacOS\//) // /Applications first, if it has one
  expect(findBrowser('linux', home, { PATH: dir, DISPLAY: ':0' }, any)).toBeNull()
  sh(dir, 'chromium', '')
  expect(findBrowser('linux', home, { PATH: dir, DISPLAY: ':0' }, any)?.exe).toBe(join(dir, 'chromium'))
  expect(findBrowser('linux', home, { PATH: dir, WAYLAND_DISPLAY: 'wayland-0' }, any)?.exe).toBe(join(dir, 'chromium'))
  expect(findBrowser('linux', home, { PATH: dir }, any)).toBeNull() // no display: the URL and proxy note instead
  sh(dir, 'brave-browser', '')
  const env = { PATH: dir, DISPLAY: ':0' }
  expect(findBrowsers('linux', home, env).map((b) => b.id)).toEqual(['chromium', 'brave'])
  // Settings › General writes prefs.json (the TUI's too): its pick, with the profile kind.
  const prefs = join(dir, 'prefs.json')
  expect(findBrowser('linux', home, env, readHostBrowser(prefs))).toEqual({
    id: 'chromium',
    name: 'Chromium',
    exe: join(dir, 'chromium'),
    profile: 'host',
  }) // default
  writeLinks({ hostBrowser: 'brave', browserProfile: 'shared' }, prefs)
  writeLinks({ openLinks: 'host' }, prefs) // other keys stay
  expect(findBrowser('linux', home, env, readHostBrowser(prefs))).toEqual({
    id: 'brave',
    name: 'Brave Browser',
    exe: join(dir, 'brave-browser'),
    profile: 'shared',
  })
  writeLinks({ hostBrowser: 'edge' }, prefs) // not installed: the first found
  expect(findBrowser('linux', home, env, readHostBrowser(prefs))?.id).toBe('chromium')
  rmSync(join(dir, 'brave-browser'))
})

// An agent's home-dir override comes as `env VAR=value <exe> …`: the executable's dir still goes first in PATH, for a
// node-script agent (nvm) whose `#!/usr/bin/env node` finds its node next to it.
test("a login behind an env wrapper still gets its executable's dir in PATH", async () => {
  const bin = join(dir, 'agentbin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'agent'), `#!/bin/sh\necho "path=$PATH home=$X_HOME"\n`, { mode: 0o755 })
  let out = ''
  const r = await hostLogin(
    'box',
    ['env', 'X_HOME=/alt/x', join(bin, 'agent'), 'login'],
    (b) => void (out += Buffer.from(b).toString()),
    browser,
  )
  const p = Bun.spawn(r.argv, { terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) } })
  expect(await exitOf(p)).toBe(0)
  await r.close()
  expect(out).toContain('home=/alt/x')
  expect(out.match(/path=(\S*)/)?.[1]?.split(':')).toContain(bin)
}, 15000)

test('the remote command line works under any login shell: sh, bash, zsh, csh, tcsh', async () => {
  for (const shell of ['sh', 'bash', 'zsh', 'csh', 'tcsh']) {
    if (!Bun.which(shell)) {
      console.warn(`skip ${shell}: not installed`)
      continue
    }
    let out = ''
    const r = await hostLogin(
      'box',
      [process.execPath, cli, 'browser'],
      (b) => void (out += Buffer.from(b).toString()),
      browser,
    )
    const p = Bun.spawn(r.argv, {
      env: { ...process.env, DD_SHELL: shell },
      terminal: { cols: 80, rows: 24, data: (_, b) => r.data(b) },
    })
    expect([shell, await exitOf(p)]).toEqual([shell, 0])
    await r.close()
    expect([
      shell,
      out.includes('logged in'),
      lines('browser.args').at(-1)!.endsWith('/cb'),
      out.includes('1337;Duckdock'),
    ]).toEqual([shell, true, true, false])
  }
}, 30000)

test('client exit: a login ends with its ssh, browser and profile; close is final; endLogins waits and refuses what comes during and after it', async () => {
  {
    // TUI: a login whose stdout never closes still returns once it exits
    const chunks: Uint8Array[] = []
    const t0 = Date.now()
    // The background sleep holds the pipe open: the same as an EOF Bun lost.
    const code = await interactiveLogin(
      'box',
      ['sh', '-c', 'echo hi; sleep 5 & exit 3'],
      (b) => void chunks.push(b),
      browser,
    )
    expect(code).toBe(3)
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(Buffer.concat(chunks).toString()).toContain('hi')
  }
  {
    resetLoginsForTests()
    // a client exiting mid-login ends it: ssh, browser and profile
    for (const f of ['browser.args', 'browser.pid']) rmSync(join(dir, f), { force: true })
    const login = interactiveLogin(
      'box',
      ['sh', '-c', 'printf "\\033]1337;DuckdockOpen=https://auth.example/z\\007"; exec sleep 30'],
      () => {},
      browser,
    )
    await until(() => has('browser.pid'), 15000, 'the browser') // its keeper's tunnel first
    const profile = lines('browser.args')[0]!.replace('--user-data-dir=', '')
    const t0 = Date.now()
    await endLogins()
    expect(await login).not.toBe(0)
    expect(Date.now() - t0).toBeLessThan(8000)
    expect(alive(Number(lines('browser.pid')[0]))).toBe(false)
    expect(existsSync(profile)).toBe(false)
  }
  {
    resetLoginsForTests()
    // close is final: an Open after Done launches nothing
    fast()
    rmSync(join(dir, 'browser.args'), { force: true })
    const r = await hostLogin('box', [], () => {}, browser)
    r.data(Buffer.from(`\x1b]1337;DuckdockDone\x07${OPEN('https://auth.example/late')}`))
    await r.close()
    r.data(Buffer.from(`${OPEN('https://auth.example/later')}https://auth.example/oauth/x\r\n`))
    await Bun.sleep(FAST_MS + 300)
    expect(existsSync(join(dir, 'browser.args'))).toBe(false)
  }
  {
    resetLoginsForTests()
    // endLogins waits for a close already in progress
    for (const f of ['browser.args', 'browser.pid']) rmSync(join(dir, f), { force: true })
    const q = await hostLogin('box', [], () => {}, slow)
    q.data(Buffer.from(OPEN('https://auth.example/z')))
    await until(() => has('browser.pid'), 5000, 'the browser')
    const profile = lines('browser.args')[0]!.replace('--user-data-dir=', '')
    void q.close() // e.g. the login's Done, still awaiting the browser's death
    const t0 = Date.now()
    await endLogins()
    expect(Date.now() - t0).toBeGreaterThan(500)
    expect(alive(Number(lines('browser.pid')[0]))).toBe(false)
    expect(existsSync(profile)).toBe(false)
  }
  {
    resetLoginsForTests()
    // an OSC start that never ends is dropped, not shown
    let out = ''
    const r = await hostLogin('box', [], (b) => void (out += Buffer.from(b).toString('latin1')), null)
    r.data(Buffer.from(`before \x1b]1337;DuckdockOpen=${'x'.repeat(5000)}`))
    r.data(Buffer.from('after'))
    await r.close()
    expect(out).toBe('before after')
  }
  {
    resetLoginsForTests()
    // a login starting while endLogins runs is refused: no ssh, browser or profile of it outlives the client
    rmSync(join(dir, 'browser.pid'), { force: true })
    const a = hostLogin('box', [], () => {}, slow)
    a.data(Buffer.from(OPEN('https://auth.example/a')))
    await until(() => has('browser.pid'), 5000, 'the browser')
    for (const f of ['ssh.pid', 'b.pid', 'b.args']) rmSync(join(dir, f), { force: true })
    const browserB = fake(
      sh(dir, 'browser-b', `printf '%s\\n' "$@" > "${dir}/b.args"\necho $$ > "${dir}/b.pid"\nexec sleep 30`),
    )
    const ending = endLogins() // A's browser takes a second to die
    const b = (async () =>
      interactiveLogin(
        'box',
        ['sh', '-c', 'printf "\\033]1337;DuckdockOpen=https://auth.example/b\\007"; exec sleep 30'],
        () => {},
        browserB,
      ))().catch((e: Error) => e)
    await ending
    // B is refused before it spawns: settled, nothing of it may be left. An admitted B would run its sleep 30 out.
    const refused = String(await b)
    const pid = (f: string) => (existsSync(join(dir, f)) ? Number(lines(f)[0]) : 0)
    const left = {
      ssh: !!pid('ssh.pid') && alive(pid('ssh.pid')),
      browser: !!pid('b.pid') && alive(pid('b.pid')),
      profile: existsSync(join(dir, 'b.args')) && existsSync(lines('b.args')[0]!.replace('--user-data-dir=', '')),
    }
    await endLogins() // the old code's escapee, so the suite goes on
    expect(left).toEqual({ ssh: false, browser: false, profile: false })
    expect(refused).toContain(t('login.ending'))
  }
  {
    resetLoginsForTests()
    // a login closed before its ssh is attached kills that ssh at once
    const r = hostLogin('box', [], () => {}, null)
    void r.close()
    let killed = false
    r.attach(() => void (killed = true))
    expect(killed).toBe(true)
  }
  {
    resetLoginsForTests()
    // a browser that can't start: opening says why, with the URL and no proxy to set by hand; output keeps flowing
    const gone = sh(dir, 'gone-browser', '')
    rmSync(gone)
    let out = '',
      err = ''
    const r = hostLogin(
      'box',
      [],
      (b) => void (out += Buffer.from(b).toString()),
      fake(gone),
      undefined,
      (_, via) => void via().catch((e) => (err = (e as Error).message)),
    )
    expect(() => r.data(Buffer.from(`before ${OPEN('https://auth.example/c')} after`))).not.toThrow()
    r.data(Buffer.from(' more'))
    await until(() => err, 10000, 'the error') // after its keeper is up
    await r.close()
    expect(out).toBe('before  after more')
    expect(err).toContain('https://auth.example/c')
    expect(err).not.toContain('socks5://')
    expect(err).toContain(gone)
  }
  {
    resetLoginsForTests()
    // a login queued behind endLogins stays refused after it resolves
    rmSync(join(dir, 'ssh.pid'), { force: true })
    const queued = endLogins()
      .then(() => interactiveLogin('box', ['sh', '-c', 'exec sleep 30'], () => {}, null))
      .catch((e: Error) => e)
    expect(String(await queued)).toContain(t('login.ending'))
    expect(() => hostLogin('box', [], () => {}, null)).toThrow(t('login.ending'))
    expect(existsSync(join(dir, 'ssh.pid'))).toBe(false)
  }
}, 100000)
// SOCKS5 stand-in for the host: records each CONNECT (atyp 3 = a name the host resolves) and serves a page over http.
function socksStub(page: string) {
  const connects: { atyp: number; host: string; port: number }[] = [],
    requests: string[] = []
  const st = new Map<unknown, { stage: number; buf: Buffer; host?: string }>()
  const srv = Bun.listen<undefined>({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      data(sock, d) {
        const c = st.get(sock) ?? { stage: 0, buf: Buffer.alloc(0) }
        st.set(sock, c)
        c.buf = Buffer.concat([c.buf, d])
        for (;;) {
          if (c.stage === 0 && c.buf.length >= 2 && c.buf.length >= 2 + c.buf[1]!) {
            c.buf = c.buf.subarray(2 + c.buf[1]!)
            sock.write(Buffer.from([5, 0]))
            c.stage = 1
          } else if (c.stage === 1 && c.buf.length >= 5) {
            const atyp = c.buf[3]!,
              alen = atyp === 3 ? 1 + c.buf[4]! : atyp === 1 ? 4 : 16
            if (c.buf.length < 4 + alen + 2) return
            const a = c.buf.subarray(4, 4 + alen)
            const host = atyp === 3 ? a.subarray(1).toString() : atyp === 1 ? [...a].join('.') : a.toString('hex')
            connects.push({ atyp, host, port: c.buf.readUInt16BE(4 + alen) })
            c.host = host
            c.buf = c.buf.subarray(4 + alen + 2)
            sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
            c.stage = 2
          } else if (c.stage === 2 && c.buf.includes('\r\n\r\n')) {
            const line = c.buf.toString().split('\r\n')[0]!
            requests.push(`${c.host} ${line}`)
            const body = line.includes('/authorize') ? page : ''
            sock.end(
              `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
            )
            return
          } else if (c.stage === 2 && c.buf[0] === 0x16) return void sock.end() // TLS: the CONNECT is all we need
          else return
        }
      },
      close(sock) {
        st.delete(sock)
      },
    },
  })
  return { port: srv.port, connects, requests, stop: () => srv.stop(true) }
}

// A real Chromium-family browser with the launch flags: everything goes to the proxy by name, WebRTC sends nothing.
const chrome = findBrowser(undefined, undefined, undefined, { profile: 'once' })
if (!chrome) console.warn('skip the real-browser leak test: no Chrome, Chromium, Edge or Brave installed')
// Twice on one kept profile: the second start is on what the browser itself saved, as a per-host or shared one is.
test.skipIf(!chrome)(
  'real browser: OAuth host, unknown names and the localhost callback go through the proxy; WebRTC leaks nothing; a kept profile too',
  async () => {
    const was = process.env.HOME
    process.env.HOME = join(dir, 'real-home')
    try {
      for (const round of [1, 2]) await leakCheck(browserProfile({ ...chrome!, profile: 'host' }, 'leak-test'), round)
    } finally {
      process.env.HOME = was
      rmSync(join(dir, 'real-home'), { recursive: true, force: true })
    }
  },
  60000,
)
async function leakCheck(profile: string, round: number) {
  const udp: string[] = []
  const stun = await Bun.udpSocket({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data: (_s, _b, port, addr) => void udp.push(`${addr}:${port}`) },
  })
  const page = `<link rel="preconnect" href="https://preconnect-dd.example"><script>
const c = [], img = (u) => (new Image().src = u);
img("http://localhost:4567/callback?code=1"); img("http://nonexistent-dd.invalid/x"); img("https://secure.example.test/x");
let sent = false;
const done = () => sent || ((sent = true), img("http://report.test/r?c=" + encodeURIComponent(JSON.stringify(c))));
const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${stun.port}" }] });
pc.createDataChannel("x");
pc.onicecandidate = (e) => (e.candidate ? c.push(e.candidate.candidate) : done());
pc.createOffer().then((o) => pc.setLocalDescription(o));
setTimeout(done, 4000);
</script>`
  const s = socksStub(page)
  const argv = browserArgv(chrome!.exe, profile, s.port, 'http://oauth.example.test/authorize?client_id=1')
  argv.splice(-1, 0, '--headless=new', '--use-mock-keychain') // never the login keychain's "Safe Storage" key
  const p = Bun.spawn(argv, { stdio: ['ignore', 'ignore', 'ignore'] })
  try {
    for (const end = Date.now() + 20000; !s.requests.some((r) => r.includes('report.test')); await Bun.sleep(100))
      if (Date.now() > end) throw new Error(`no report; requests ${JSON.stringify(s.requests)}`)
  } finally {
    p.kill()
    await exitOf(p)
    s.stop()
    stun.close()
  }
  if (round === 2) expect(existsSync(join(profile, 'Default', 'Preferences'))).toBe(true)
  const names = s.connects.map((c) => `${c.atyp === 3 ? 'name' : 'ip'} ${c.host}:${c.port}`)
  for (const want of [
    'name oauth.example.test:80',
    'name localhost:4567',
    'name nonexistent-dd.invalid:80',
    'name secure.example.test:443',
  ])
    expect(names).toContain(want)
  expect(names.filter((n) => !n.startsWith('name'))).toEqual([])
  expect(names.filter((n) => n.includes('preconnect-dd'))).toEqual([]) // the profile's no-prediction pref
  const cands: string[] = JSON.parse(
    decodeURIComponent(
      s.requests
        .find((r) => r.includes('report.test'))!
        .split('c=')[1]!
        .split(' ')[0]!,
    ),
  )
  expect(cands.filter((x) => / udp /i.test(x) || / typ (host|srflx) /.test(x))).toEqual([])
  expect(udp).toEqual([])
}

// Chrome's "unsupported command-line flag" bar (it came with --host-resolver-rules) takes room from the page: the
// page's outer minus inner height with the launch flags must match a launch with none. Headful, so it opens a
// window for a few seconds: only with DUCKDOCK_TEST_HEADFUL=1.
const headful = !!chrome && !!process.env.DUCKDOCK_TEST_HEADFUL
test.skipIf(!headful)(
  'real browser, headful: the launch flags raise no infobar',
  async () => {
    const chrome_ = chrome!.exe
    const bar = async (flags: (profile: string, port: number, url: string) => string[]) => {
      const got = Promise.withResolvers<number>()
      const page = `<script>setTimeout(() => (new Image().src = "http://report.test/r?" + (outerHeight - innerHeight)), 2500)</script>`
      const s = socksStub(page)
      const srv = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (req) => {
          const q = new URL(req.url).search.slice(1)
          if (q) got.resolve(Number(q))
          return new Response(q ? '' : page.replace('http://report.test/r', '/r'), {
            headers: { 'content-type': 'text/html' },
          })
        },
      })
      const profile = browserProfile()
      const p = Bun.spawn(flags(profile, s.port, `http://127.0.0.1:${srv.port}/authorize`), {
        stdio: ['ignore', 'ignore', 'ignore'],
      })
      const poll = setInterval(() => {
        const r = s.requests.find((x) => x.includes('report.test'))
        if (r) got.resolve(Number(r.split('?')[1]!.split(' ')[0]))
      }, 100)
      try {
        return await Promise.race([got.promise, Bun.sleep(20000).then(() => -1)])
      } finally {
        clearInterval(poll)
        p.kill()
        await exitOf(p)
        s.stop()
        void srv.stop(true)
        rmSync(profile, { recursive: true, force: true })
      }
    }
    const size = ['--window-position=0,0', '--window-size=700,500']
    const plain = await bar((profile, _port, url) => [
      chrome_,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...size,
      url,
    ])
    const ours = await bar((profile, port, url) => {
      const a = browserArgv(chrome_, profile, port, url)
      a.splice(-1, 0, ...size)
      return a
    })
    expect(plain).toBeGreaterThan(0)
    expect(ours).toBe(plain)
  },
  60000,
)

// ssh stand-in for a link's tunnel: listens on the -D port as ssh would, until killed.
// Each start appends "<host> <port>" to tunnels.
const tunnel = sh(
  dir,
  'ssh-tunnel',
  `printf '%s\\n' "$@" > "${dir}/tunnel.args"\necho $$ > "${dir}/tunnel.pid"
while [ $# -gt 0 ]; do [ "$1" = -D ] && p=\${2#*:}; h=$1; shift; done
echo "$h $p" >> "${dir}/tunnels"
exec "${process.execPath}" -e "Bun.listen({ hostname: '127.0.0.1', port: $p, socket: { open(s) { s.write('$h') }, data() {} } }); console.error('debug1: Local forwarding listening on 127.0.0.1 port $p.'); setTimeout(() => process.exit(), 60e3)"`,
)
// The host a browser's proxy port reaches now (the tunnel stand-in writes it), '' when the port closes the connection.
const via = (port: number | string) =>
  new Promise<string>((res) => {
    let got = ''
    void Bun.connect({
      hostname: '127.0.0.1',
      port: Number(port),
      socket: { data: (s, b) => void ((got += b.toString()), s.end()), close: () => res(got), error: () => res(got) },
    }).catch(() => res('refused'))
  })
const portOf = (proxy: string) => proxy.slice(proxy.lastIndexOf(':') + 1)
// Browser stand-in that takes a second to die on SIGTERM.
const slow = chromish('slow-browser', 'sleep 1;')
const OPEN = (u: string) => `\x1b]1337;DuckdockOpen=${u}\x07`

test('browser profiles: the browser prefs.json picks is the one a login launches', async () => {
  const bin = join(dir, 'picked'),
    prefs = join(dir, 'picked.json'),
    env = { PATH: bin, DISPLAY: ':0' }
  mkdirSync(bin, { recursive: true })
  for (const n of ['google-chrome', 'brave-browser'])
    writeFileSync(join(bin, n), `#!/bin/sh\necho "$@" > "${bin}/${n}.args"\nexec sleep 30\n`, { mode: 0o755 })
  writeLinks({ hostBrowser: 'brave', browserProfile: 'once' }, prefs)
  const r = hostLogin('box', [], () => {}, findBrowser('linux', dir, env, readHostBrowser(prefs)))
  r.data(Buffer.from(OPEN('https://auth.example/picked')))
  await until(() => existsSync(join(bin, 'brave-browser.args')), 5000, 'brave')
  await r.close()
  expect(existsSync(join(bin, 'google-chrome.args'))).toBe(false)
}, 40000)
test("browser profiles: per host (the default): a login and chat links on one host share one browser and one tunnel; the login's end leaves it", async () => {
  await kept(async (home) => {
    const b = fake(browser.exe, 'host'),
      profile = join(home, '.duckdock', 'browser', 'fake', 'h-box')
    await hostBrowse('box', 'http://127.0.0.1:1/chat', b)
    await until(() => !!started('http://127.0.0.1:1/chat'), 5000, 'browser')
    const pid = Number(started('http://127.0.0.1:1/chat')![1])
    const r = hostLogin('box', [], () => {}, b)
    r.data(Buffer.from(OPEN('https://auth.example/login')))
    await until(() => proxyFor('https://auth.example/login') !== undefined, 5000, "the login's page")
    expect(
      launches()
        .find((l) => l[2] === 'https://auth.example/login')
        ?.slice(0, 2),
    ).toEqual(['fwd', String(pid)]) // a tab
    expect(lines('tunnels').length).toBe(1)
    await r.close()
    await Bun.sleep(50) // close has awaited its exits: a kill on them would land in this tick
    expect(alive(pid)).toBe(true) // the chat's tabs stay
    expect(lines('browser.args')[0]).toBe(`--user-data-dir=${profile}`)
    process.kill(pid) // the user quits it: kept, and the next link starts on it again
    await until(() => !alive(Number(lines('tunnel.pid')[0])), 25000, 'tunnel closed') // its keeper's grace (15 s): its first poll may miss the browser
    expect(existsSync(join(profile, 'Local State'))).toBe(true)
    await hostBrowse('box', 'http://127.0.0.1:1/again', b)
    await until(() => !!started('http://127.0.0.1:1/again'), 5000, 'browser again')
    expect(lines('browser.args')[0]).toBe(`--user-data-dir=${profile}`)
  })
}, 60000)
test('browser profiles: a bare browser asked for again shows its window, a blank tab when it cannot, never one more window', async () => {
  const bin = join(dir, 'show')
  mkdirSync(bin, { recursive: true })
  const stub = (rc: number, also = '') =>
    sh(bin, 'osascript', `for p; do :; done; echo "$p" >> "${dir}/shown"; ${also} exit ${rc}`)
  const was = process.env.PATH
  process.env.PATH = `${bin}:${was}`
  try {
    for (const profile of ['host', 'once'] as const)
      await kept(async () => {
        rmSync(join(dir, 'shown'), { force: true })
        const b = fake(browser.exe, profile)
        stub(0)
        await hostBrowse('box', 'http://127.0.0.1:1/first', b)
        await until(() => !!started('http://127.0.0.1:1/first'), 5000, 'browser')
        const pid = started('http://127.0.0.1:1/first')![1]!
        await hostBrowse('box', undefined, b)
        expect(lines('shown')).toEqual([pid])
        stub(1) // the human refused the Apple events
        await hostBrowse('box', undefined, b)
        await until(() => launches().length === 2, 5000, 'the tab') // the shown one started nothing
        expect(launches()[1]).toEqual(['fwd', pid, 'about:blank'])
        expect(lines('browser.args')).not.toContain('--new-window')
        expect(lines('shown')).toEqual([pid, pid])
        // the keeper and its browser go while its window is to show: a new keeper, never a start on the old port
        stub(
          1,
          `k=$(ps -o ppid= -p $(cat "${dir}/tunnel.pid")); kill $k; while kill -0 $k 2>/dev/null; do sleep 0.1; done;`,
        )
        const old = proxyOf(pid)!
        await hostBrowse('box', undefined, b)
        await until(() => launches().length === 3, 5000, 'the new browser')
        expect(launches()[2]![0]).toBe('start')
        expect(launches()[2]![2]).not.toBe(old)
        expect(lines('tunnels').length).toBe(2)
      })
  } finally {
    process.env.PATH = was
  }
}, 60000)
test('browser profiles: two links back to back on a kept profile, the second before the browser takes its lock: one keeper, both on its port', async () => {
  await kept(async () => {
    const b = fake(browser.exe, 'host')
    await Promise.all([hostBrowse('box', 'http://127.0.0.1:1/a', b), hostBrowse('box', 'http://127.0.0.1:1/b', b)])
    await until(() => proxyFor('http://127.0.0.1:1/a') && proxyFor('http://127.0.0.1:1/b'), 5000, 'both links')
    expect(proxyFor('http://127.0.0.1:1/b')).toBe(proxyFor('http://127.0.0.1:1/a'))
    expect(lines('tunnels').length).toBe(1)
  })
}, 40000)
test("browser profiles: shared: opens of one profile take turns: each host's link lands in a browser on that host's tunnel, prediction off at each start", async () => {
  await kept(async () => {
    // A browser that saves prediction on as it exits (a pending pref write): the next start must not inherit it.
    const b = fake(
      chromish(
        'saving-browser',
        `printf '{"net":{"network_prediction_options":0}}' > "$d/Default/Preferences"; sleep 1;`,
      ).exe,
      'shared',
    )
    await hostBrowse('one', 'http://127.0.0.1:1/one', b)
    await until(() => !!started('http://127.0.0.1:1/one'), 5000, 'browser')
    await Promise.all([
      hostBrowse('two', 'http://127.0.0.1:1/two', b),
      hostBrowse('three', 'http://127.0.0.1:1/three', b),
    ])
    // Each open resolves once its browser is spawned and the one before it is gone: the last one's start line comes.
    await until(
      () =>
        started('http://127.0.0.1:1/three')
        && launches().filter((l) => l[0] === 'start' && alive(Number(l[1]))).length === 1,
      5000,
      'the last start',
    )
    // the one left (three's) reaches its own host; the ones before it are gone with their keepers.
    expect(await via(portOf(proxyFor('http://127.0.0.1:1/three')!))).toBe('three')
    expect(await via(portOf(proxyFor('http://127.0.0.1:1/one')!))).toBe('refused')
    const starts = launches().filter((l) => l[0] === 'start')
    expect(starts.map((l) => l.slice(4).join(' '))).toEqual(
      Array(starts.length).fill('{"net":{"network_prediction_options":2}}'),
    )
    expect(lines('browser.args')).toContain('--restore-last-session')
    expect(starts.filter((l) => alive(Number(l[1]))).length).toBe(1)
  })
}, 40000)
test('browser profiles: a client exiting while a shared browser restarts: nothing starts after', async () => {
  await kept(async () => {
    const b = fake(slow.exe, 'shared')
    await hostBrowse('one', 'http://127.0.0.1:1/one', b)
    await until(() => !!started('http://127.0.0.1:1/one'), 5000, 'browser')
    const one = Number(lines('tunnel.pid')[0]) // read now: the next tunnel writes its own
    const two = hostBrowse('two', 'http://127.0.0.1:1/two', b).catch((e: Error) => e)
    await until(() => !alive(one), 5000, "one's tunnel killed")
    await endLogins()
    expect(String(await two)).toContain(t('login.ending'))
    await until(() => !launches().some((l) => l[0] === 'start' && alive(Number(l[1]))), 5000)
    await Bun.sleep(700) // nothing starts after
    expect(started('http://127.0.0.1:1/two')).toBeUndefined()
  })
}, 40000)
test('browser profiles: a kept profile still held by a browser of a crashed client: it is stopped, the link starts on our tunnel; held by something else: refused', async () => {
  await kept(async () => {
    const b = fake(browser.exe, 'host'),
      profile = browserProfile(b, 'box')
    // As a real browser shows in ps: its executable, then its flags (the fake itself is "/bin/sh <exe> ...").
    const stale = Bun.spawn(['/bin/sh', '-c', 'sleep 30 & wait', `--user-data-dir=${profile}`], {
      argv0: browser.exe,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    symlinkSync(`${hostname()}-${stale.pid}`, join(profile, 'SingletonLock'))
    await hostBrowse('box', 'http://127.0.0.1:1/new', b)
    await until(() => proxyFor('http://127.0.0.1:1/new') !== undefined, 5000, 'the link')
    expect(await via(portOf(proxyFor('http://127.0.0.1:1/new')!))).toBe('box')
    expect(alive(stale.pid)).toBe(false)
    await endLogins()
    resetLoginsForTests()

    // A reused pid: not the browser, its profile flag only a prefix of ours. It lives on; the start is refused.
    const near = browserProfile(b, 'near')
    const reused = Bun.spawn(['/bin/sh', '-c', 'sleep 30 & wait', `--user-data-dir=${near}-other`], {
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    symlinkSync(`${hostname()}-${reused.pid}`, join(near, 'SingletonLock'))
    const ps = () => Bun.spawnSync(['ps', '-o', 'command=', '-p', String(reused.pid)]).stdout.toString()
    await until(() => ps().includes(near), 5000, 'its command line')
    await expect(hostBrowse('near', 'http://127.0.0.1:1/near', b)).rejects.toThrow(
      t('open.profileBusy', { dir: near, pid: reused.pid }),
    )
    expect(alive(reused.pid)).toBe(true)
    reused.kill()
    resetLoginsForTests()

    const other = browserProfile(b, 'other')
    symlinkSync(`${hostname()}-${process.pid}`, join(other, 'SingletonLock')) // this test runner: alive, not a browser of it
    await expect(hostBrowse('other', 'http://127.0.0.1:1/x', b)).rejects.toThrow(
      t('open.profileBusy', { dir: other, pid: process.pid }),
    )
    expect(proxyFor('http://127.0.0.1:1/x')).toBeUndefined()
  })
}, 40000)
test('browser profiles: a browser or profile kind changed in the settings: the next link starts that browser on its own profile', async () => {
  await kept(async (home) => {
    const x = fake(browser.exe, 'host'),
      y = { ...fake(chromish('browser-y').exe, 'host'), id: 'other' }
    await hostBrowse('box', 'http://127.0.0.1:1/x', x)
    await until(() => !!started('http://127.0.0.1:1/x'), 5000, 'browser x')
    await hostBrowse('box', 'http://127.0.0.1:1/y', y)
    await until(() => !!started('http://127.0.0.1:1/y'), 5000, 'browser y')
    expect(lines('browser.args')[0]).toBe(`--user-data-dir=${join(home, '.duckdock', 'browser', 'other', 'h-box')}`)
    await hostBrowse('box', 'http://127.0.0.1:1/z', { ...x, profile: 'shared' })
    await until(() => !!started('http://127.0.0.1:1/z'), 5000, "the shared profile's browser")
    expect(lines('browser.args')[0]).toBe(`--user-data-dir=${join(home, '.duckdock', 'browser', 'fake', 'shared')}`)
  })
}, 40000)
test('fail closed: a tunnel that drops leaves the port owned and closing connections, comes back on its own; a client after adopts the browser', async () => {
  await kept(async (home) => {
    const b = fake(browser.exe, 'host')
    await hostBrowse('box', 'http://127.0.0.1:1/a', b)
    await until(() => !!started('http://127.0.0.1:1/a'), 5000, 'browser')
    const pid = Number(started('http://127.0.0.1:1/a')![1]),
      port = portOf(proxyFor('http://127.0.0.1:1/a')!)
    expect(await via(port)).toBe('box')
    process.kill(Number(lines('tunnel.pid')[0])) // the network drops
    await until(async () => (await via(port)) === '', 3000, 'connections closed')
    // the port stays the keeper's: nothing else can take it while the browser names it
    expect(() => Bun.listen({ hostname: '127.0.0.1', port: Number(port), socket: { data() {} } })).toThrow()
    await until(async () => (await via(port)) === 'box', 5000, 'the tunnel back')
    expect(alive(pid)).toBe(true)
    // a keeper that exits (but by SIGKILL) takes its browser with it first: no browser outlives its port's owner
    const boxKeeper = Number(
      readFileSync(join(home, '.duckdock', 'browser', 'fake', 'h-box', 'duckdock-keeper'), 'utf8').split(' ')[0],
    )
    process.kill(boxKeeper)
    await until(() => !alive(pid), 5000, 'the browser stopped by its keeper')

    // a client that exited (an update, a TUI quit) left a kept browser and its keeper; the next one adopts them
    // As a real browser shows in ps: its executable, then its flags (the fake itself is "/bin/sh <exe> ...").
    const prof = browserProfile(b, 'two'),
      keeper = Bun.spawn(
        [process.execPath, join(import.meta.dir, '../main.ts'), 'browse-keeper', 'two', join(prof, 'duckdock-keeper')],
        { stdio: ['ignore', 'ignore', 'ignore'], env: process.env },
      )
    await until(() => existsSync(join(prof, 'duckdock-keeper')), 20000, 'the keeper')
    const said = readFileSync(join(prof, 'duckdock-keeper'), 'utf8').split(' ')
    const held = Bun.spawn(
      ['/bin/sh', '-c', 'sleep 30 & wait', `--user-data-dir=${prof}`, `--proxy-server=socks5://127.0.0.1:${said[1]}`],
      { argv0: browser.exe, stdio: ['ignore', 'ignore', 'ignore'] },
    )
    symlinkSync(`${hostname()}-${held.pid}`, join(prof, 'SingletonLock'))
    const tunnels = lines('tunnels').length
    await hostBrowse('two', 'http://127.0.0.1:1/c', b)
    await until(() => launches().some((l) => l[2] === 'http://127.0.0.1:1/c'), 5000, 'the link')
    expect(
      launches()
        .find((l) => l[2] === 'http://127.0.0.1:1/c')
        ?.slice(0, 2),
    ).toEqual(['fwd', String(held.pid)])
    expect(lines('tunnels').length).toBe(tunnels) // no second keeper
    expect(await via(said[1]!)).toBe('two')

    // its keeper gone: the next link stops that browser and starts one on a keeper of its own
    keeper.kill('SIGKILL')
    await exitOf(keeper)
    await hostBrowse('two', 'http://127.0.0.1:1/d', b)
    await until(() => !!started('http://127.0.0.1:1/d'), 5000, 'a fresh browser')
    expect(alive(held.pid)).toBe(false)
    expect(await via(portOf(proxyFor('http://127.0.0.1:1/d')!))).toBe('two')
  })
}, 60000)
test("one-time profile: each login has its own browser, and its end closes that one alone, never another login's", async () => {
  rmSync(join(dir, 'launches'), { force: true })
  const a = hostLogin('box', [], () => {}, browser),
    b = hostLogin('box', [], () => {}, browser)
  a.data(Buffer.from(OPEN('https://auth.example/one')))
  b.data(Buffer.from(OPEN('https://auth.example/two')))
  await until(() => started('https://auth.example/one') && started('https://auth.example/two'), 20000, 'both browsers')
  const one = Number(started('https://auth.example/one')![1]),
    two = Number(started('https://auth.example/two')![1])
  expect(one).not.toBe(two) // two browsers, two throwaway profiles
  await a.close()
  await until(() => !alive(one), 5000, "the first login's browser")
  expect(alive(two)).toBe(true)
  await b.close()
  await until(() => !alive(two), 5000, "the second login's browser")
}, 40000)
// Kept-profile tests: a temp HOME, the tunnel stand-in for ssh, launches and tunnels from scratch; everything ended after.
async function kept(fn: (home: string) => Promise<void>) {
  const was = { HOME: process.env.HOME, ssh: process.env.DUCKDOCK_SSH },
    home = mkdtempSync(join(dir, 'kept-'))
  process.env.HOME = home
  process.env.DUCKDOCK_SSH = tunnel
  for (const f of ['launches', 'tunnels']) rmSync(join(dir, f), { force: true })
  try {
    await fn(home)
  } finally {
    await endLogins()
    resetLoginsForTests()
    // a kept profile's browser and keeper outlive the client: this test's, by its temp HOME in their command lines
    for (const l of Bun.spawnSync(['ps', '-Ao', 'pid=,args=']).stdout.toString().split('\n'))
      if (l.includes(home))
        try {
          process.kill(Number(l.trim().split(' ')[0]))
        } catch {}
    process.env.HOME = was.HOME
    process.env.DUCKDOCK_SSH = was.ssh
  }
}
const launches = () => (existsSync(join(dir, 'launches')) ? lines('launches').map((l) => l.split(' ')) : [])
const started = (url: string) => launches().find((l) => l[0] === 'start' && l[3] === url)
const proxyOf = (pid: string) => launches().find((l) => l[0] === 'start' && l[1] === pid)?.[2]
// The proxy the browser that got url runs on: its own, or that of the one it was handed to.
const proxyFor = (url: string) => {
  const l = launches().find((x) => x[3] === url || (x[0] === 'fwd' && x[2] === url))
  return !l ? undefined : l[0] === 'start' ? l[2] : proxyOf(l[1]!)
}
