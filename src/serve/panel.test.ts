// Where the remote panel runs (panel.ts): this machine in-process (mock: the service file only), a host "box" through a
// fake ssh that plays its panel binary. A move there and back carries the paired devices and the panel's own tailnet
// node (so its address), and leaves one running; a tailnet without HTTPS is refused with the reason, nothing moved.
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { sh, until } from '../test-hostd.ts'

// PREFS is fixed when prefs.ts loads: run with other files in one process (no --parallel), this file goes to its own.
if (Object.keys(require.cache).some((k) => k.endsWith('/client/prefs.ts'))) {
  test('panel.test in a process of its own', () => {
    const r = Bun.spawnSync(['bun', 'test', '--timeout', '15000', import.meta.path], {
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(r.exitCode, r.stderr.toString()).toBe(0)
  }, 30_000)
} else await tests()
async function tests() {
  const home = await mkdtemp(join(tmpdir(), 'dd-panel-'))
  const was = {
    DUCKDOCK_MOCK: process.env.DUCKDOCK_MOCK,
    TMPDIR: process.env.TMPDIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    DUCKDOCK_HOME: process.env.DUCKDOCK_HOME,
  }
  afterAll(async () => {
    for (const [k, v] of Object.entries(was)) v === undefined ? delete process.env[k] : (process.env[k] = v) // the files after this one
    await rm(home, { recursive: true, force: true })
  })
  Object.assign(process.env, {
    DUCKDOCK_MOCK: '1',
    TMPDIR: home,
    XDG_CONFIG_HOME: home,
    DUCKDOCK_HOME: join(home, 'dd-home'),
  })
  const { PREFS, dockCopied, patchDock, writeLinks, readRemote, writePrefs } = await import('../client/prefs.ts')
  if (!PREFS.startsWith(home)) throw new Error(`prefs outside the test's home: ${PREFS}`) // never the user's own
  const conf = join(home, 'duckdock-mock')
  mkdirSync(join(home, 'duckdock'), { recursive: true })
  writeFileSync(join(home, 'duckdock', 'hosts'), 'box\nother\n')
  // duckdock's own block for other: its hostd at a path of its own, which box must reach too.
  const OWN = 'Host other\n  HostName 10.0.0.9\n  #duckdock bin=/opt/dd/duckdock\n\nMatch all\nInclude ~/.ssh/config\n'
  writeFileSync(join(home, 'duckdock', 'ssh_config'), OWN)
  writePrefs({
    remoteOrigin: 'https://mac.example.ts.net',
    remoteLogin: 'me@example.com',
    remotePort: 7787,
    remoteHost: '203.0.113.9',
  })
  writeFileSync(join(conf, 'trackers.json'), '{"jira":{"token":"t"}}')
  const { openDevices } = await import('./devices.ts')
  const { IDENTITY } = await import('./front-rtc.ts')
  const { plistPath, unitPath, setRemote, take, untake, kept } = await import('./remote-cli.ts')
  const { keepVapid, vapidSecret } = await import('./push.ts')
  const { panel, PANEL } = await import('./panel.ts')
  const { runFile } = await import('../hostd/proc.ts')
  const { nodeDir } = await import('./tsnode.ts')
  const { VERSION } = await import('../protocol.ts')
  const nodeFile = () => join(nodeDir(), 'tailscaled.state')
  const HTTPS_OFF =
    'HTTPS certificates are not enabled in the tailnet: turn on HTTPS at https://login.tailscale.com/admin/dns'
  let httpsOff = false
  const service = () => (process.platform === 'linux' ? unitPath() : plistPath())

  // box's side: what its panel binary would answer, its own devices, node, bundle and service.
  const box = {
    version: '0.0.1+old',
    on: false,
    starts: true,
    devices: '',
    node: '',
    bundle: undefined as any,
    before: undefined as any,
    trackers: [] as string[],
    calls: [] as string[],
    stdin: [] as string[],
    hold: undefined as Promise<void> | undefined, // its status answers once this settles
    fail: 0, // its next status calls that fail
  }
  const ORIGIN = 'https://duckdock-me.example.ts.net' // the node's, wherever it runs
  const ok = (out: string) => ({ ok: true, out })
  const run = async (alias: string, cmd: string, stdin?: string | Blob) => {
    box.calls.push(cmd)
    if (typeof stdin === 'string') box.stdin.push(stdin)
    if (alias !== 'box') return { ok: false, out: `ssh: ${alias}: unreachable` }
    if (cmd === 'uname -sm') return ok('Linux x86_64')
    if (cmd === `${PANEL} --version`) return ok(box.version)
    if (cmd.includes('controlplane.tailscale.com')) return ok('')
    if (cmd.includes('show-environment')) return ok('yes')
    if (cmd.includes('ssh -F')) return ok('1.test')
    const sub = cmd.startsWith(`${PANEL} remote `) ? cmd.slice(PANEL.length + 8) : ''
    const st = () =>
      ok(
        JSON.stringify({
          on: box.on,
          running: box.on && box.starts,
          port: 7787,
          origin: ORIGIN,
          own: {},
          ...(box.on && !box.starts && { why: 'not running: see remote.log' }),
        }),
      )
    if (sub === 'status --json') {
      await box.hold
      if (box.fail > 0) return (box.fail--, { ok: false, out: 'ssh: box: timed out' })
      return st()
    }
    if (sub === 'export')
      return ok(
        JSON.stringify({
          devices: box.devices,
          node: box.node,
          keys: box.bundle?.keys,
          ways: box.bundle?.ways,
          proxy: box.bundle?.proxy,
        }),
      )
    if (sub.startsWith('take'))
      return (
        (box.before = { devices: box.devices, node: box.node }),
        (box.bundle = JSON.parse(String(stdin))),
        (box.devices = box.bundle.devices),
        (box.node = box.bundle.node),
        (box.on = sub === 'take --on'),
        st()
      )
    if (sub === 'forget') return ((box.node = ''), ok(''))
    if (sub === 'untake') return (Object.assign(box, box.before ?? {}), (box.bundle = box.before = undefined), ok(''))
    if (sub === 'kept') return ((box.before = undefined), ok(''))
    if (sub === 'disable --json') return ((box.on = false), st())
    if (sub === 'enable --json') return ((box.on = true), st())
    if (/^(revoke|terminal|devices)/.test(sub)) {
      if (box.fail > 0) return (box.fail--, { ok: false, out: 'ssh: box: timed out' })
      const [op, id = '', v] = sub.split(' ')
      const dir = await mkdtemp(join(home, 'box-'))
      writeFileSync(join(dir, 'remote.db'), Buffer.from(box.devices, 'base64'))
      const d = openDevices(dir)
      const done = op === 'devices' || (op === 'revoke' ? d.revoke(id) : d.setTerm(id, v === 'on'))
      const out = JSON.stringify(d.list())
      d.close()
      if (op !== 'devices') box.devices = readFileSync(join(dir, 'remote.db')).toString('base64')
      return done ? ok(out) : { ok: false, out: `no device ${id}` }
    }
    if (cmd.includes('"$t/p" remote trackers <')) return ok(JSON.stringify(box.trackers)) // check's trial
    return { ok: false, out: `unexpected: ${cmd}` }
  }
  const deployed: string[] = []
  writeFileSync(join(home, 'duckdock-linux-x64'), 'PANEL-BUILD')
  const builds = () => ({ panel: join(home, 'duckdock-linux-x64'), tailscaled: '/dist/tailscaled-linux-x64' })
  const p = panel(
    run,
    async (alias, target) => void deployed.push(`${alias} ${target}`),
    builds,
    1500,
    () => (httpsOff ? HTTPS_OFF : undefined),
  )

  test('a move to a host and back: devices, the ways and their keys go along, one machine runs it', async () => {
    const d = openDevices(conf)
    const phone = d.pair(d.issue('iPhone'), 'me@example.com', 'tailscale')!
    d.close()
    mkdirSync(nodeDir(), { recursive: true })
    writeFileSync(nodeFile(), 'NODE-KEYS')
    writeFileSync(IDENTITY(), 'DIRECT-KEY')
    writePrefs({ remoteWays: ['tailscale', 'rtc'], remoteProxy: 'https://duck.example.com' })
    await setRemote(true)
    expect(existsSync(service())).toBe(true)
    writeFileSync(join(conf, 'dock.json'), '{"branchPrefix":"mine/"}')

    // The internet reaches the proxy's port: never the one Tailscale's door has.
    writePrefs({ remoteWays: ['tailscale', 'rtc', 'proxy'] })
    await expect(p.addr({ proxyPort: 7787 })).rejects.toThrow("port 7787 is another way's")
    await expect(p.addr({ port: 7788 })).rejects.toThrow("port 7788 is another way's")
    writePrefs({ remoteWays: ['tailscale', 'rtc'] })
    await expect(p.addr({ port: 7788 })).rejects.toThrow('another way') // off, its proxy leads there still

    const there = await p.move('box')
    expect(there).toEqual({
      missing: [],
      status: { on: true, running: true, port: 7787, origin: ORIGIN, own: {}, at: 'box' },
    })
    expect(deployed).toEqual(['box linux-x64'])
    // Its own ssh to the other host, with duckdock's ssh_config, and that host's hostd at its own path.
    expect(
      box.calls.some((c) =>
        c.includes(`ssh -F "$t" -o BatchMode=yes -o ConnectTimeout=10 'other' '/opt/dd/duckdock --version'`),
      ),
    ).toBe(true)
    expect(box.stdin).toContain(OWN)
    expect(box.calls.some((c) => c.includes('"$t/p" remote trackers <'))).toBe(true) // the trackers tried from there
    expect(box.calls.some((c) => c.includes('controlplane.tailscale.com'))).toBe(true) // its node signs in through it
    expect(Buffer.from(box.node, 'base64').toString()).toBe('NODE-KEYS') // the same node: the same address
    expect(existsSync(nodeDir())).toBe(false) // and gone here: never two daemons with its keys
    expect(existsSync(IDENTITY())).toBe(false)
    writePrefs({ remoteWays: null, remoteProxy: null }) // the host's are its own from now on
    expect(box.bundle.ssh).toBe(OWN)
    expect(box.bundle.hosts).toEqual(['other'])
    expect(box.bundle.trackers).toContain('"token":"t"')
    expect(box.bundle.dock).toBe('{"branchPrefix":"mine/"}')
    expect(box.bundle.prefs).toMatchObject({ remotePort: 7787, remoteNode: readRemote().name })
    expect([box.bundle.prefs.remoteOrigin, box.bundle.prefs.remoteHost]).toEqual([undefined, undefined]) // this network's
    expect(existsSync(service())).toBe(false) // stopped here
    expect(readRemote().at).toBe('box')
    expect((await p.status()).at).toBe('box')

    const back = await p.move('local')
    expect(back.missing).toEqual([])
    expect(back.status).toMatchObject({ on: true, at: 'local' })
    expect([box.on, box.node]).toEqual([false, ''])
    expect(readFileSync(nodeFile(), 'utf8')).toBe('NODE-KEYS')
    expect(readFileSync(IDENTITY(), 'utf8')).toBe('DIRECT-KEY') // the fingerprint every direct device knows
    expect(readRemote()).toMatchObject({ ways: ['tailscale', 'rtc'], proxy: 'https://duck.example.com' })
    writePrefs({ remoteWays: null, remoteProxy: null })
    expect(existsSync(service())).toBe(true)
    expect(readRemote().at).toBeUndefined()
    const again = openDevices(conf)
    expect(again.byToken(phone.token)?.id).toBe(phone.device) // the phone's token still pairs
    again.close()
  })

  test("with a hub, the host needs ssh to the hub alone: its members are tried and marked through the hub's key", async () => {
    const hosts = join(home, 'duckdock', 'hosts')
    writeFileSync(hosts, 'box\nother\nm1\n')
    const hop = (m: string) => `ssh -F .duckdock/hub/ssh_config -T -o BatchMode=yes -o ConnectTimeout=10 '\\''${m}'\\''`
    const tried: string[] = []
    const refused = panel(
      async (alias, cmd, stdin) => {
        tried.push(cmd)
        return cmd.includes(hop('m1')) ? { ok: false, out: 'Permission denied (publickey).' } : run(alias, cmd, stdin)
      },
      async () => {},
      builds,
      1500,
      () => undefined,
    )
    const hub = { name: 'other', members: ['box', 'm1'] }
    expect((await refused.check('box', undefined, false, hub)).missing).toEqual([
      'm1 through the hub other: Permission denied (publickey).',
    ])
    // The link to the hub by ssh as before; the member through the hub's own ssh_config there, never straight.
    expect(tried).toContain(
      `t=$(mktemp) && cat > "$t" && ssh -F "$t" -o BatchMode=yes -o ConnectTimeout=10 'other' '/opt/dd/duckdock --version'; r=$?; rm -f "$t"; exit $r`,
    )
    expect(tried.some((c) => c.includes(`'other' '${hop('m1')}'`))).toBe(true)
    expect(tried.some((c) => c.includes(`'m1' '`))).toBe(false)

    // The panel on the hub itself: its own hub ssh_config, marked "local"; a host outside the hub stays on ssh.
    const there = await p.move('box', undefined, { name: 'box', members: ['m1'] })
    expect(there.missing).toEqual([])
    expect(box.calls).toContain(
      `ssh -F .duckdock/hub/ssh_config -T -o BatchMode=yes -o ConnectTimeout=10 'm1' </dev/null`,
    )
    expect(box.bundle.ssh).toBe(OWN.replace('Match all', 'Host m1\n  #duckdock via=local\n\nMatch all'))
    expect((await p.move('local')).missing).toEqual([])
    writeFileSync(hosts, 'box\nother\n')
  })

  test('a dead lock owner does not block a move; two live movers take turns', async () => {
    // Another mover: a process holding the move's lock from its "in" for ms, its last line the time it lets go.
    // The move here is to where the panel is: a no-op under the lock.
    const mover = async (ms: number) => {
      const flock = JSON.stringify(join(import.meta.dir, '../hostd/flock.ts')),
        lock = JSON.stringify(join(dirname(PREFS), 'remote-move.lock'))
      const m = Bun.spawn(
        [
          'bun',
          '-e',
          `const { withLock } = await import(${flock}); await withLock(${lock}, 0, "busy", async () => { console.log("in"); await Bun.sleep(${ms}); console.log(Date.now()); })`,
        ],
        { stdout: 'pipe' },
      )
      const r = m.stdout.getReader()
      await r.read()
      // the time it let go, once it has
      const freed = async () => {
        let text = ''
        for (let c = await r.read(); !c.done; c = await r.read()) text += new TextDecoder().decode(c.value)
        return Number(text.trim().split('\n').at(-1))
      }
      return { m, freed }
    }
    const dead = await mover(60_000)
    dead.m.kill('SIGKILL')
    await dead.m.exited
    expect((await p.move('local')).status?.at).toBe('local')
    const live = await mover(300)
    await p.move('local')
    const moved = Date.now()
    expect(moved).toBeGreaterThanOrEqual(await live.freed()) // its turn came once the other's ended
  })

  test('a tailnet without HTTPS is refused with the reason; nothing moves', async () => {
    httpsOff = true
    deployed.length = 0
    const calls = box.calls.length
    const r = await p.move('box')
    expect(r.missing).toEqual([HTTPS_OFF])
    expect(r.status).toBeUndefined()
    expect(deployed).toEqual([])
    expect(box.calls.slice(calls).some((c) => c.includes(' remote '))).toBe(false) // its panel never touched
    expect(readRemote().at).toBeUndefined()
    expect(existsSync(service())).toBe(true) // still here
    httpsOff = false
  })

  test('what a host lacks is listed; a start that fails there stops it and starts the old one again', async () => {
    const lacking = panel(
      async (alias, cmd, stdin) =>
        cmd.includes('ssh -F')
          ? { ok: false, out: 'Permission denied (publickey).' }
          : cmd.includes('show-environment')
            ? ok('no')
            : cmd.includes('controlplane')
              ? { ok: false, out: 'curl: (6) Could not resolve host' }
              : run(alias, cmd, stdin),
      async () => {},
      () => ({ panel: '/x', tailscaled: undefined }),
      1500,
      () => undefined,
    )
    expect((await lacking.move('box')).missing).toEqual([
      'no tailscaled-linux-x64 build here to deploy (bun run dist)',
      "Tailscale's coordination server: curl: (6) Could not resolve host",
      'lingering is off, the panel would stop at logout: run loginctl enable-linger',
      'ssh to other and its hostd: Permission denied (publickey).',
    ])
    const failing = panel(
      async (alias, cmd, stdin) =>
        cmd.includes('remote take')
          ? ((box.on = true), { ok: false, out: 'systemctl --user enable --now duckdock-remote.service: failed' })
          : run(alias, cmd, stdin),
      async () => {},
      builds,
      1500,
      () => undefined,
    )
    await expect(failing.move('box')).rejects.toThrow(
      'box: systemctl --user enable --now duckdock-remote.service: failed',
    )
    expect(box.on).toBe(false) // stopped again
    expect(box.calls.at(-1)).toBe(`${PANEL} remote untake`) // and what it took put back
    expect(box.bundle).toBeUndefined()
    expect(readRemote().at).toBeUndefined()
    expect(existsSync(service())).toBe(true) // the old one started again
    expect(readFileSync(nodeFile(), 'utf8')).toBe('NODE-KEYS') // its node kept
  })

  test("a tracker the host can't reach is listed; a panel that doesn't come up there is undone, the old one back", async () => {
    box.trackers = ['jira: 401 Unauthorized']
    expect((await p.move('box')).missing).toEqual(['tracker jira: 401 Unauthorized'])
    expect(deployed).toEqual([]) // nothing uploaded for a refused check
    box.trackers = []
    box.starts = false // take --on answers, but launchd/systemd never gets it running
    await expect(p.move('box')).rejects.toThrow('did not start on box: not running: see remote.log')
    expect([box.on, box.node]).toEqual([false, '']) // stopped, its copy of the node gone
    expect(readRemote().at).toBeUndefined()
    expect(existsSync(service())).toBe(true)
    expect(readFileSync(nodeFile(), 'utf8')).toBe('NODE-KEYS')
    box.starts = true
  })

  test('one move at a time: two at once end on one machine, the other stopped', async () => {
    const hosts = join(home, 'duckdock', 'hosts')
    writeFileSync(hosts, 'box\nbox2\n')
    const two = { on: false, node: '' }
    // box2: a host of its own, answering as box does from its own state.
    const run2 = async (alias: string, cmd: string, stdin?: string | Blob) => {
      if (alias !== 'box2') return run(alias, cmd, stdin)
      const st = () => ok(JSON.stringify({ on: two.on, running: two.on, port: 7787, origin: ORIGIN, own: {} }))
      if (/ remote take/.test(cmd))
        return ((two.on = / --on/.test(cmd)), (two.node = JSON.parse(String(stdin)).node), st())
      if (/ remote disable/.test(cmd)) return ((two.on = false), st())
      if (/ remote status/.test(cmd)) return st()
      if (/ remote export/.test(cmd)) return ok(JSON.stringify({ devices: '', node: two.node }))
      if (/ remote forget/.test(cmd)) return ((two.node = ''), ok(''))
      return run('box', cmd, stdin) // the checks: box2's machine is like box's
    }
    const q2 = panel(
      run2,
      async () => {},
      builds,
      1500,
      () => undefined,
    )
    const [a, b] = await Promise.all([q2.move('box'), q2.move('box2')])
    expect(a.status?.at).toBe('box')
    expect(b.status?.at).toBe('box2')
    expect(readRemote().at).toBe('box2')
    expect([box.on, two.on]).toEqual([false, true]) // box handed to box2 and stopped
    expect([box.node, Buffer.from(two.node, 'base64').toString()]).toEqual(['', 'NODE-KEYS']) // one node, on box2
    expect(existsSync(service())).toBe(false)
    writeFileSync(hosts, 'box\nother\n')
  })

  // The remote lab, followed where the panel runs (followLabs): off, it stops remote access there, once it is sure and
  // for good; its devices stay, and a config that is not this machine's own touches nothing. Each step watches anew
  // where the old tests did; box's state and prefs.json carry over.
  test('the node as remote status shows it: not signed in, its link; off stops its daemon', async () => {
    // Not the mock: real remote-cli with launchctl, systemctl and a tailscaled stand-in (its CLI under TS_BE_CLI).
    const m = join(home, 'machine'),
      bin = join(m, 'bin'),
      log = join(m, 'calls')
    mkdirSync(bin, { recursive: true })
    const fake = (name: string, body: string) => sh(bin, name, `echo "${name} $*" >> ${log}\n${body}`)
    fake('launchctl', 'case "$1" in print) echo "state = running";; esac')
    fake('systemctl', 'case "$2" in is-active) echo active;; esac')
    fake(
      'tailscaled',
      `case "$2" in status) echo '{"BackendState":"NeedsLogin","AuthURL":"https://login.tailscale.com/a/abc123"}';; esac`,
    )
    const svc =
      process.platform === 'linux'
        ? join(m, 'systemd/user/duckdock-remote.service')
        : join(m, 'Library/LaunchAgents/dev.askrubberduck.duckdock.remote.plist')
    mkdirSync(join(svc, '..'), { recursive: true })
    writeFileSync(svc, join(m, 'duckdock', 'remote.log')) // names its config's log: this config's service
    const node = join(m, 'duckdock', 'tsnode')
    mkdirSync(node, { recursive: true })
    writeFileSync(join(node, 'ts.sock'), '') // as the daemon's socket
    const sleeper = Bun.spawn(['sleep', '30']) // as the daemon
    writeFileSync(join(node, 'pid'), String(sleeper.pid))
    const env = {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: m,
      XDG_CONFIG_HOME: m,
      TMPDIR: m,
      DUCKDOCK_BUILD: '1.test',
      TERM: 'dumb',
      DUCKDOCK_TAILSCALED: join(bin, 'tailscaled'),
      USER: 'me',
    }
    const cli = (...a: string[]) =>
      Bun.spawnSync([process.execPath, join(import.meta.dir, '../main.ts'), 'remote', ...a], {
        env,
        stdout: 'pipe',
        stderr: 'pipe',
      })
    const st = JSON.parse(cli('status', '--json').stdout.toString())
    const [node0] = st.ways
    expect([st.on, st.running, node0.login]).toEqual([true, true, 'https://login.tailscale.com/a/abc123'])
    expect(node0.why).toMatch(/^its tailnet node duckdock-\S+ is not signed in/)
    expect(cli('disable', '--json').exitCode).toBe(0)
    expect(await sleeper.exited).not.toBe(0) // the daemon stopped with it
    expect(existsSync(svc)).toBe(false)
    expect(existsSync(node)).toBe(true) // its state stays: the same node next start

    // On again: restarted when the service names another binary or the panel runs another build; else left running.
    const built = join(m, 'duckdock', 'remote.build'),
      v = `${(await import('../../package.json')).version}+1.test`
    const restarts = () => {
      const c = readFileSync(log, 'utf8')
      writeFileSync(log, '')
      return process.platform === 'linux'
        ? [...c.matchAll(/^systemctl --user restart /gm)].length
        : [...c.matchAll(/^launchctl (bootstrap|kickstart -k) /gm)].length
    }
    writeFileSync(svc, "another binary's")
    writeFileSync(log, '')
    expect(cli('enable', '--json').exitCode).toBe(0)
    expect(restarts()).toBe(1)
    writeFileSync(built, v) // the panel came up as this build
    expect(cli('enable', '--json').exitCode).toBe(0)
    expect(restarts()).toBe(0)
    writeFileSync(built, '0.0.1+old')
    expect(cli('enable', '--json').exitCode).toBe(0)
    expect(restarts()).toBe(1)
  }, 20_000)
  test("the panel follows its machine's hostd: once that runs this build, the panel there is deployed and restarted", async () => {
    writePrefs({ remoteAt: 'box' })
    Object.assign(box, { on: true, starts: true })
    deployed.length = 0
    const calls = box.calls.length,
      enables = () => box.calls.slice(calls).filter((c) => c === `${PANEL} remote enable --json`).length
    const f = panel(
      run,
      async (alias, target) => void (deployed.push(`${alias} ${target}`), (box.version = VERSION)),
      builds,
      1500,
      () => undefined,
      true,
    )
    const log: string[] = []
    await f.follow([{ name: 'box', connected: true, version: '0.0.1+old' }], (s) => log.push(s)) // its hostd not replaced yet
    await f.follow(
      [
        { name: 'local', connected: true, version: VERSION },
        { name: 'box', connected: false, version: VERSION },
      ],
      (s) => log.push(s),
    )
    expect([deployed, enables()]).toEqual([[], 0])
    await f.follow([{ name: 'box', connected: true, version: VERSION }], (s) => log.push(s))
    expect([deployed, enables(), log]).toEqual([['box linux-x64'], 1, []])
    await f.follow([{ name: 'box', connected: true, version: VERSION }], (s) => log.push(s)) // once per process
    expect(enables()).toBe(1)
    // Already this build there (another client deployed it): no upload; enable still restarts one left on an older build.
    await panel(
      run,
      async () => void deployed.push('again'),
      builds,
      1500,
      () => undefined,
      true,
    ).follow([{ name: 'box', connected: true, version: VERSION }], () => {})
    expect([deployed.length, enables()]).toEqual([1, 2])
    // Off there: deployed, not started.
    box.on = false
    box.version = '0.0.1+old'
    await panel(
      run,
      async () => void deployed.push('off'),
      builds,
      1500,
      () => undefined,
      true,
    ).follow([{ name: 'box', connected: true, version: VERSION }], () => {})
    expect([deployed.at(-1), enables()]).toEqual(['off', 2])
    // From source: never (the service would point at a checkout).
    await panel(
      run,
      async () => void deployed.push('src'),
      builds,
      1500,
      () => undefined,
      false,
    ).follow([{ name: 'box', connected: true, version: VERSION }], () => {})
    expect(deployed.at(-1)).toBe('off')
    writePrefs({ remoteAt: null })
  })

  test("a take that fails leaves none of the client's files on the target: each put back, the absent ones removed", async () => {
    const t = join(home, 'target')
    mkdirSync(join(t, 'hosts'), { recursive: true }) // a hosts it can't replace: take fails halfway
    writeFileSync(join(t, 'hosts', 'x'), '')
    writeFileSync(join(t, 'prefs.json'), '{"theme":"dark"}\n')
    writeFileSync(join(t, 'remote.db'), 'OWN-DB')
    keepVapid('OWN-VAPID')
    const b64 = (x: string) => Buffer.from(x).toString('base64')
    const b = {
      devices: b64('DB'),
      node: b64('KEYS'),
      vapid: 'THEIRS',
      prefs: { remotePort: 1 },
      hosts: ['other'],
      ssh: 'Host other\n',
      trackers: '{"jira":{}}',
      dock: '{"branchPrefix":"mac/"}',
    }
    expect(() => take(b, false, t)).toThrow()
    expect([existsSync(join(t, 'tsnode')), existsSync(join(t, 'trackers.json')), vapidSecret()]).toEqual([
      true,
      true,
      'THEIRS',
    ]) // written before it failed
    untake(t)
    expect(readdirSync(t).sort()).toEqual(['hosts', 'prefs.json', 'remote.db'])
    expect([
      readFileSync(join(t, 'prefs.json'), 'utf8'),
      readFileSync(join(t, 'remote.db'), 'utf8'),
      readdirSync(join(t, 'hosts')),
      vapidSecret(),
    ]).toEqual(['{"theme":"dark"}\n', 'OWN-DB', ['x'], 'OWN-VAPID'])
    // One that holds: kept drops the copies, and an untake after it changes nothing.
    rmSync(join(t, 'hosts'), { recursive: true })
    await take(b, false, t)
    kept(t)
    untake(t)
    expect(readdirSync(t).sort()).toEqual([
      'dock.json',
      'dock.json.copy',
      'hosts',
      'prefs.json',
      'remote.db',
      'ssh_config',
      'trackers.json',
      'tsnode',
    ])
    expect(readFileSync(join(t, 'hosts'), 'utf8')).toBe('other\n')
    // The panel's copy: the next move's replaces it, and it is never this computer's to send.
    const at = () => [readFileSync(join(t, 'dock.json'), 'utf8'), dockCopied(join(t, 'dock.json'))]
    expect(at()).toEqual(['{"branchPrefix":"mac/"}', true])
    await take({ ...b, dock: '{"branchPrefix":"new/"}' }, false, t)
    kept(t)
    expect(at()).toEqual(['{"branchPrefix":"new/"}', true])
    expect(() => patchDock({ branchPrefix: 'edit/' }, join(t, 'dock.json'))).toThrow('copy from another computer')
    expect(() => writeLinks({ labs: ['board'] }, join(t, 'prefs.json'))).toThrow('copy from another computer')
    expect(at()).toEqual(['{"branchPrefix":"new/"}', true])
    // A computer's own dock.json stays its own.
    rmSync(t, { recursive: true })
    mkdirSync(t)
    writeFileSync(join(t, 'dock.json'), '{"branchPrefix":"own/"}')
    await take(b, false, t)
    kept(t)
    expect(at()).toEqual(['{"branchPrefix":"own/"}', false])
    // No file came: none here is a copy of one.
    rmSync(join(t, 'dock.json'))
    await take({ ...b, dock: undefined }, false, t)
    kept(t)
    writeFileSync(join(t, 'dock.json'), '{}')
    expect(dockCopied(join(t, 'dock.json'))).toBe(false)
    // The prefs it can't replace: the client's never left beside them, not even as a temporary file.
    rmSync(t, { recursive: true })
    mkdirSync(join(t, 'prefs.json', 'x'), { recursive: true })
    expect(() => take({ ...b, prefs: { remoteLogin: 'CLIENT-PRIVATE' } }, false, t)).toThrow()
    untake(t)
    expect(readdirSync(t)).toEqual(['prefs.json'])
    expect(readdirSync(join(t, 'prefs.json'))).toEqual(['x'])
  })

  test("check's trial leaves nothing on the target: refused, cut short, or passed (then only the panel binary in place)", async () => {
    // The trial's command run by a real sh, as box's ssh would; its HOME and TMPDIR the target's.
    const h = join(home, 'trial'),
      tmp = join(h, 'tmp'),
      fake = join(home, 'fake-panel')
    mkdirSync(tmp, { recursive: true })
    writeFileSync(fake, '#!/bin/sh\ncat > /dev/null; echo "$ANSWER"\n')
    let answer = '["jira: 401 Unauthorized"]',
      cut = false
    const sh = async (alias: string, cmd: string, stdin?: string | Blob, ms?: number) => {
      if (!cmd.includes('mktemp -d')) return run(alias, cmd, stdin)
      const input = cut ? new Blob([await (stdin as Blob).text().then((t) => t.slice(0, 30))]) : stdin
      const r = await runFile(['env', `HOME=${h}`, `TMPDIR=${tmp}`, `ANSWER=${answer}`, 'sh', '-c', cmd], {
        stdin: input,
        timeoutMs: ms,
      })
      return { ok: r.code === 0, out: (r.code === 0 ? r.stdout : r.stderr || `exit ${r.code}`).trim() }
    }
    deployed.length = 0
    const t = panel(
      sh,
      async (alias, target, _log, there) => void deployed.push(`${alias} ${target}${there ? ' panel there' : ''}`),
      () => ({ panel: fake, tailscaled: '/x' }),
      1500,
      () => undefined,
    )
    expect((await t.check('box', () => {}, true)).missing).toEqual(['tracker jira: 401 Unauthorized'])
    cut = true // the session ends inside the binary's upload
    expect((await t.check('box', () => {}, true)).missing[0]).toMatch(/^trackers: /)
    expect([readdirSync(tmp), existsSync(join(h, '.duckdock')), deployed]).toEqual([[], false, []])
    cut = false
    answer = '[]'
    expect((await t.check('box')).missing).toEqual([]) // a check alone: still nothing there
    expect([readdirSync(tmp), existsSync(join(h, '.duckdock'))]).toEqual([[], false])
    expect((await t.check('box', () => {}, true)).missing).toEqual([]) // a move's: the panel in place, the rest deployed
    expect([readdirSync(tmp), readdirSync(join(h, '.duckdock', 'bin')), deployed]).toEqual([
      [],
      ['duckdock-panel'],
      ['box linux-x64 panel there'],
    ])
  })

  test('a macOS host without a GUI login is refused with the reason before anything is deployed', async () => {
    deployed.length = 0
    const mac = panel(
      async (alias, cmd, stdin) =>
        cmd === 'uname -sm'
          ? ok('Darwin arm64')
          : cmd.includes('launchctl print')
            ? { ok: false, out: 'Could not find domain for user gui: 501' }
            : run(alias, cmd, stdin),
      async (alias, target) => void deployed.push(`${alias} ${target}`),
      builds,
      1500,
      () => undefined,
    )
    expect((await mac.move('box')).missing).toEqual([
      "no GUI login on box: launchd has no gui/<uid> domain for the panel's LaunchAgent (log in at its screen, or turn on automatic login): Could not find domain for user gui: 501",
    ])
    expect(deployed).toEqual([])
  })

  test('an export that fails on the old machine starts its panel there again; a forget that fails there keeps the new copy', async () => {
    writePrefs({ remoteAt: 'box' })
    const BOX = Buffer.from('BOX-KEYS').toString('base64')
    Object.assign(box, { on: true, starts: true, node: BOX, before: undefined })
    const here = existsSync(service())
    const failing = (sub: string, out: string) =>
      panel(
        async (alias, cmd, stdin) => (cmd.endsWith(`remote ${sub}`) ? { ok: false, out } : run(alias, cmd, stdin)),
        async () => {},
        builds,
        1500,
        () => undefined,
      )
    await expect(failing('export', 'EACCES').move('local')).rejects.toThrow('box: EACCES')
    expect([box.on, box.node, readRemote().at, existsSync(service())]).toEqual([true, BOX, 'box', here])

    const log: string[] = []
    const r = await failing('forget', 'rm: EBUSY').move('local', (s) => log.push(s))
    expect(r.status).toMatchObject({ on: true, at: 'local' })
    expect(readFileSync(nodeFile(), 'utf8')).toBe('BOX-KEYS') // the new copy runs
    expect([box.on, box.node, readRemote().at]).toEqual([false, BOX, undefined]) // the old one stopped, its keys left
    expect(log.at(-1)).toBe("the node's keys stay on box (stopped): box: rm: EBUSY")

    // Up there but its place not saved here: undone, the old one started again.
    const tmp = `${PREFS}.${process.pid}.tmp`
    const unsaved = panel(
      async (alias, cmd, stdin) => {
        if (cmd.endsWith('remote take --on')) mkdirSync(join(tmp, 'x'), { recursive: true }) // writePrefs fails: EISDIR
        if (cmd.endsWith('remote untake')) rmSync(tmp, { recursive: true })
        return run(alias, cmd, stdin)
      },
      async () => {},
      builds,
      1500,
      () => undefined,
    )
    await expect(unsaved.move('box')).rejects.toThrow(/EISDIR|EEXIST|directory/)
    expect([box.on, box.bundle, readRemote().at, existsSync(service()), readFileSync(nodeFile(), 'utf8')]).toEqual([
      false,
      undefined,
      undefined,
      true,
      'BOX-KEYS',
    ])
  })

  test('a move with the panel off still starts it on the target to see it run, then leaves it off', async () => {
    await setRemote(false)
    box.starts = false
    await expect(p.move('box')).rejects.toThrow('did not start on box: not running: see remote.log')
    expect([box.on, readRemote().at, existsSync(service()), readFileSync(nodeFile(), 'utf8')]).toEqual([
      false,
      undefined,
      false,
      'BOX-KEYS',
    ])
    box.starts = true
    const r = await p.move('box')
    expect(r.status).toMatchObject({ on: false, at: 'box' })
    expect(box.calls).toContain(`${PANEL} remote take --on`)
    expect([box.on, Buffer.from(box.node, 'base64').toString(), existsSync(nodeDir())]).toEqual([
      false,
      'BOX-KEYS',
      false,
    ])
    writePrefs({ remoteAt: null })
  })

  test('access taken away during a move ends at once where the panel was, and where it ends up', async () => {
    const d = openDevices(conf)
    const [a, b, c] = ['a', 'b', 'c'].map((n) => d.pair(d.issue(n), 'me@example.com', 'tailscale')!.device) as [
      string,
      string,
      string,
    ]
    d.setTerm(a, true)
    d.close()
    const terms = async () =>
      (await p.list()).filter((x) => [a, b, c].includes(x.id)).map((x) => [x.id, !!x.term] as const)
    const rows = (...r: [string, boolean][]) => expect.arrayContaining(r)
    // A move stopped at box's status: a move to box has copied the devices by then.
    const held = async (to: string) => {
      const gate = Promise.withResolvers<void>(),
        n = box.calls.length
      Object.assign(box, { starts: false, hold: gate.promise })
      const move = p.move(to)
      await until(() => box.calls.slice(n).includes(`${PANEL} remote status --json`))
      return { move, go: () => ((box.starts = true), (box.hold = undefined), gate.resolve()) }
    }

    const there = await held('box')
    const changes = [p.setTerm(a, false), p.revoke(b), p.setTerm(c, true), p.setTerm(c, false)]
    await until(async () => (await terms()).length === 2 && (await terms()).every(([, on]) => !on))
    expect(readRemote().at).toBeUndefined() // still moving
    there.go()
    await Promise.all([there.move, ...changes])
    expect(readRemote().at).toBe('box')
    expect(await terms()).toEqual(rows([a, false], [c, false]))
    expect(await terms()).toHaveLength(2)

    // The old place unreachable: the new one still gets it.
    await p.setTerm(a, true)
    const back = await held('local')
    box.fail = 1
    const off = p.setTerm(a, false)
    await until(() => box.fail === 0)
    back.go()
    await Promise.all([back.move, off])
    expect(readRemote().at).toBeUndefined()
    expect(await terms()).toEqual(rows([a, false]))

    // There and back before the write's turn: the panel is where it was, with the devices from before the write.
    await p.setTerm(a, true)
    const round = await held('box')
    const again = p.move('local')
    const late = [p.setTerm(a, false), p.revoke(c)]
    round.go()
    await Promise.all([round.move, again, ...late])
    expect(readRemote().at).toBeUndefined()
    expect(await terms()).toEqual([[a, false]])
  })
}
