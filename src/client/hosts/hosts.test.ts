import { expect, test } from 'bun:test'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { blockError, extra, kv, resolved, urlBlock } from '../../lib/sshconfig.ts'
import { hostsHarness } from './harness.ts'
import { blocks, ownFile, readMarked, systemConfig, withMarked } from './hosts.ts'

const { dir, inBun, stub } = hostsHarness()

test("host config round trip: duckdock's ssh_config and ~/.ssh/config's marked block keep the rest byte for byte, through a symlink; host rm forgets the block", () => {
  {
    // duckdock's ssh_config: blocks round-trip with comments, unknown keys and order; the Includes last, under Match all
    const a =
      'Host a\n  # the gpu box\n  HostName 10.0.0.2\n  FutureOption on\n  User=me\n  #duckdock bin=/opt/dd/duckdock'
    const b = 'Host b\n  Port 2222'
    const text = ownFile(
      new Map([
        ['a', a],
        ['b', b],
      ]),
    )
    expect([...blocks(text)]).toEqual([
      ['a', a],
      ['b', b],
    ])
    expect(ownFile(blocks(text))).toBe(text)
    expect(text.indexOf('\nHost b')).toBeGreaterThan(text.indexOf('\nHost a'))
    expect(text.trimEnd().split('\n').slice(-3)).toEqual([
      'Match all',
      'Include ~/.ssh/config',
      expect.stringMatching(/^Include \/\S*\/ssh_config$/),
    ])
    expect(extra(a, 'bin')).toBe('/opt/dd/duckdock')
    expect(extra(b, 'bin')).toBeUndefined()
  }
  {
    // duckdock host rm forgets the host's block too; it ends the process, with words on stdout
    const s = stub('')
    inBun(
      `await h.addAlias("box"); h.writeOwn(h.withBlock("box", "Host box\\n  HostName 1.1.1.1")); h.writeOwn(h.withBlock("keep", "Host keep")); console.log = () => {}; process.on("exit", () => process.stdout.write("1")); await h.main(["rm", "box"])`,
      s.env,
    )
    expect(inBun(`console.log(JSON.stringify([h.readHosts(), [...h.readOwn().keys()]]))`, s.env)).toEqual([
      [],
      ['keep'],
    ])
  }
  {
    // ~/.ssh/config: duckdock's marked block is set, replaced and removed; the user's lines stay byte for byte
    // global options first (they stay global), then Host * and a host of the user's
    const head = 'AddKeysToAgent yes\nInclude ~/.orbstack/ssh/config\n\n'
    const rest = 'Host *\n  ServerAliveInterval 30\n\n# work\nHost work\n  HostName w.example.com\n'
    const user = head + rest
    const one = withMarked(user, 'box', 'Host box\n  HostName 10.0.0.2')
    expect(one).toBe(`${head}# duckdock: box\nHost box\n  HostName 10.0.0.2\n# duckdock end: box\n\n${rest}`)
    const two = withMarked(one, 'box', 'Host box\n  HostName 10.0.0.3\n  #duckdock bin=/opt/dd')
    expect([...readMarked(two)]).toEqual([['box', 'Host box\n  HostName 10.0.0.3\n  #duckdock bin=/opt/dd']])
    expect(withMarked(two, 'box', null)).toBe(user)
    // a file of options alone: the block goes last; a new file has the block alone
    expect(withMarked('AddKeysToAgent yes\n', 'a', 'Host a')).toBe(
      'AddKeysToAgent yes\n\n# duckdock: a\nHost a\n# duckdock end: a\n',
    )
    expect(withMarked('', 'a', 'Host a')).toBe('# duckdock: a\nHost a\n# duckdock end: a\n')
    // a mark without its Host line or its end, or a block of another name, is the user's
    expect(readMarked('# duckdock: box\nHost other\n  HostName x\n# duckdock end: box\n').size).toBe(0)
    expect(readMarked('# duckdock: box\nHost box\n  HostName x\nHost next\n').size).toBe(0)
    expect(withMarked(user, 'work', null)).toBe(user)
  }
  {
    // setSshHost into ~/.ssh/config: through its symlink, mode kept; an edit of that alias goes there again
    const s = stub('*) ;;'),
      home = mkdtempSync(join(dir, 'home-'))
    mkdirSync(join(home, 'dot'))
    mkdirSync(join(home, '.ssh'))
    writeFileSync(join(home, 'dot', 'config'), 'Host work\n  HostName w\n', { mode: 0o644 })
    symlinkSync(join(home, 'dot', 'config'), join(home, '.ssh', 'config'))
    inBun(
      `await d.setSshHost("box", "Host box\\n  HostName 10.0.0.2", true); await d.setSshHost("box", "Host box\\n  HostName 10.0.0.3"); console.log(1)`,
      { ...s.env, HOME: home },
    )
    expect(lstatSync(join(home, '.ssh', 'config')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(home, 'dot', 'config'), 'utf8')).toBe(
      '# duckdock: box\nHost box\n  HostName 10.0.0.3\n# duckdock end: box\n\nHost work\n  HostName w\n',
    )
    expect(statSync(join(home, 'dot', 'config')).mode & 0o777).toBe(0o644)
    expect(existsSync(join(s.d, 'duckdock', 'ssh_config'))).toBe(false) // duckdock's own file got nothing
  }
})

test("systemConfig: the ssh_config the ssh on PATH reads after the user's (Homebrew's under its prefix)", () => {
  const v = (...files: string[]) => files.map((f) => `debug1: Reading configuration data ${f}`).join('\n')
  expect(
    systemConfig(
      v(
        '/Users/me/.ssh/config',
        '/Users/me/.ssh/extra_config',
        '/opt/homebrew/etc/ssh/ssh_config',
        '/opt/homebrew/etc/ssh/ssh_config.d/a.conf',
      ),
    ),
  ).toBe('/opt/homebrew/etc/ssh/ssh_config')
  expect(systemConfig(v('/home/me/.ssh/config', '/etc/ssh/ssh_config'))).toBe('/etc/ssh/ssh_config')
  expect(systemConfig('')).toBe('/etc/ssh/ssh_config') // no ssh
})

test('blockError: one Host alias first, no patterns, Match or control characters; values required; a plain bin', () => {
  expect(blockError('Host a\n  User me\n\n# note\n  Weird=x')).toBeNull()
  expect(blockError('Host a\n  User me\u0000x')).toMatchObject({ line: 2, code: 'control' })
  expect(blockError('Host a\n  User me\rProxyCommand x')).toMatchObject({ line: 2, code: 'control' })
  expect(blockError('Host a*')).toMatchObject({ code: 'pattern' })
  expect(blockError('Host a b')).toMatchObject({ code: 'pattern' })
  expect(blockError('Host !a')).toMatchObject({ code: 'pattern' })
  expect(blockError('Host -oProxyCommand=x')).toMatchObject({ code: 'alias' })
  expect(blockError('  User me\nHost a')).toMatchObject({ line: 1, code: 'first' })
  expect(blockError('Host a\nHost b')).toMatchObject({ line: 2, code: 'second' })
  expect(blockError('Host a\nMatch all')).toMatchObject({ line: 2, code: 'match' })
  expect(blockError('Host a\n  Port')).toMatchObject({ line: 2, code: 'value', key: 'Port' })
  expect(blockError('Host a\n  #duckdock bin=$(rm -rf ~)')).toMatchObject({ code: 'bin' })
  expect(blockError('')).toMatchObject({ code: 'first' })
  // before the Host line: in the file it would belong to the block before (blocks() reads it so)
  expect(blockError('#duckdock bin=/opt/dd\nHost a')).toMatchObject({ line: 1, code: 'first' })
  expect(blockError('# note\nHost a')).toMatchObject({ line: 1, code: 'first' })
  expect([
    ...blocks(
      ownFile(
        new Map([
          ['a', 'Host a\n  #duckdock bin=/opt/a'],
          ['b', 'Host b'],
        ]),
      ),
    ),
  ]).toEqual([
    ['a', 'Host a\n  #duckdock bin=/opt/a'],
    ['b', 'Host b'],
  ])
})

test("resolved: ssh -G's answer; ssh's default keys are no configured identity", () => {
  const g = (ids: string[], extra = '') =>
    resolved(`host x\nuser me\nhostname 10.0.0.2\nport 2222\n${ids.map((i) => `identityfile ${i}\n`).join('')}${extra}`)
  expect(g(['~/.ssh/id_rsa', '~/.ssh/id_ed25519'])).toEqual({
    user: 'me',
    hostname: '10.0.0.2',
    port: 2222,
    identity: undefined,
    jump: undefined,
  })
  expect(g(['~/.ssh/deploy'], 'proxyjump bastion\n')).toMatchObject({ identity: '~/.ssh/deploy', jump: 'bastion' })
})

test("ssh(): duckdock's ssh_config with -F once it exists, never under DUCKDOCK_SSH; remoteBin from the block", () => {
  const cfg = join(dir, 'duckdock', 'ssh_config')
  expect(inBun('console.log(JSON.stringify(d.ssh()))')).not.toContain('-F')
  expect(
    inBun(
      `h.writeOwn(h.withBlock("box", "Host box\\n  HostName 10.0.0.2\\n  #duckdock bin=/opt/dd/duckdock")); console.log(JSON.stringify([d.ssh(), h.remoteBin("box"), h.remoteBin("other")]))`,
    ),
  ).toEqual([
    ['ssh', '-F', cfg, '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10'],
    '/opt/dd/duckdock',
    '~/.duckdock/bin/duckdock',
  ])
  expect(readFileSync(cfg, 'utf8')).toContain('Host box\n  HostName 10.0.0.2')
  expect(inBun('console.log(JSON.stringify(d.ssh()))', { DUCKDOCK_SSH: '/bin/myssh' })).toEqual([
    '/bin/myssh',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
  ])
  expect(() => inBun(`h.withBlock("box", "Host other")`)).toThrow('the block is for other, not box')
  expect(() => inBun(`h.withBlock("box", "Host box\\n  User a\\u0007")`)).toThrow(
    'line 2: control characters are not allowed',
  )
})

test('add a host: check walks a draft block step by step: its own lines, a failed connect, the version there, a platform, admin rights, an abort', () => {
  {
    // check: a draft block from a temporary -F config, step by step; a failed connect stops it with ssh's reason
    const calls = join(dir, 'calls'),
      ssh = join(dir, 'ssh')
    writeFileSync(
      ssh,
      `#!/bin/sh
  echo "$@" >>${calls}
  case "$*" in
    *" -G "*) printf 'host draft\\nuser me\\nhostname 10.0.0.9\\nport 2222\\nproxyjump bastion\\n' ;;
    *) echo "debug1: Offering public key" >&2; echo "me@10.0.0.9: Permission denied (publickey)." >&2; exit 255 ;;
  esac
  `,
      { mode: 0o755 },
    )
    const [ok, steps] = inBun(
      `const s = []; const ok = await d.check({ raw: "Host draft\\n  HostName 10.0.0.9" }, (x) => s.push(x)); console.log(JSON.stringify([ok, s]))`,
      { DUCKDOCK_SSH: ssh },
    )
    expect(ok).toBe(false)
    expect(steps.map((s: { step: string; state: string }) => `${s.step} ${s.state}`)).toEqual([
      'resolve run',
      'resolve ok',
      'connect run',
      'connect fail',
    ])
    expect(steps[1].detail).toBe('me@10.0.0.9:2222 via bastion')
    expect(steps[3].why).toBe('me@10.0.0.9: Permission denied (publickey).')
    expect(steps[3].detail).toContain('debug1: Offering public key')
    const cfg = /-F (\S+) /.exec(readFileSync(calls, 'utf8'))![1]!
    expect(existsSync(cfg)).toBe(false) // the draft's config is gone with the check
    expect(
      readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .every((l) => l.startsWith(`-F ${cfg} `)),
    ).toBe(true)
  }
  {
    // check: the draft's own lines are what ssh -G reads; every step through to a missing duckdock (will deploy)
    const s = stub(`*" id -u") echo 0 ;;
    *" uname -sm") echo "Linux x86_64" ;;
    *"--version") exit 127 ;;
    *"sudo -n true"*) echo root ;;`)
    const [ok, out] = inBun(
      `const s = []; const ok = await d.check({ raw: "Host draft\\n  HostName 10.0.0.9\\n  Port 2201\\n  ProxyJump hop\\n  #duckdock bin=/opt/dd/duckdock" }, (x) => s.push(x)); console.log(JSON.stringify([ok, s]))`,
      s.env,
    )
    expect(ok).toBe(true)
    expect(steps(out)).toEqual([
      'resolve ok me@10.0.0.9:2201 via hop',
      'connect ok 0', // the login's uid: root here
      'platform ok Linux x86_64',
      'hostd ok',
      'logout ok',
      'admin ok root',
    ])
    // the facts as fields: no frontend parses a detail
    expect(out[1]).toMatchObject({ step: 'resolve', user: 'me', hostname: '10.0.0.9' })
    expect(out[3]).toMatchObject({ step: 'connect', root: true })
    expect(out.at(-1)).toMatchObject({ step: 'admin', admin: 'root' })
    expect(readFileSync(join(s.d, 'calls'), 'utf8')).toContain(' draft /opt/dd/duckdock --version') // the draft's remote binary
    expect(out.every((x: { ms?: number; state: string }) => x.state === 'run' || x.ms! >= 0)).toBe(true)
  }
  {
    // check: a duckdock there is its version; an unsupported platform fails at its step
    const s = stub(`*" id -u") ;;
    *" uname -sm") echo "\${UNAME:-Linux aarch64}" ;;
    *"--version") echo "0.2.81+1.abc" ;;
    *"sudo -n true"*) echo none ;;`)
    const run = (env = {}) =>
      inBun(
        `const s = []; await d.check({ raw: "Host draft\\n  HostName h" }, (x) => s.push(x)); console.log(JSON.stringify(s))`,
        { ...s.env, ...env },
      )
    const out = run()
    expect(steps(out).slice(-3)).toEqual(['hostd ok 0.2.81+1.abc', 'logout ok', 'admin ok none'])
    expect(out[3]).toMatchObject({ step: 'connect', root: false })
    expect(steps(run({ UNAME: 'SunOS sun4u' })).slice(2)).toEqual(['platform fail SunOS sun4u'])
  }
  {
    // check: admin rights without a password: root, sudo without a password, sudo with one, none; a failed probe is none
    // The admin step's script, run here by the stub ssh against fake id and sudo: each of its four answers, none of them
    // a password prompt (sudo only with -n).
    const fake = mkdtempSync(join(dir, 'fake-'))
    writeFileSync(join(fake, 'id'), '#!/bin/sh\ncase $1 in -u) echo $F_UID ;; -Gn) echo $F_GROUPS ;; esac\n', {
      mode: 0o755,
    })
    writeFileSync(
      join(fake, 'sudo'),
      '#!/bin/sh\necho "$*" >> $F_LOG\n[ "$1" = -n ] || exit 9\n[ "$2" = true ] && exit $F_NOPASS\nexit $F_LIST\n',
      { mode: 0o755 },
    )
    writeFileSync(join(fake, 'busctl'), '#!/bin/sh\necho "b $F_KILL"\n', { mode: 0o755 })
    writeFileSync(join(fake, 'loginctl'), '#!/bin/sh\necho $F_LINGER\n', { mode: 0o755 })
    const s = stub(`*loginctl*) for a; do c=$a; done; PATH="${fake}:$PATH" sh -c "$c" ;;
    *"sudo -n true"*) [ -n "$F_DOWN" ] && exit 1; for a; do c=$a; done; PATH="${fake}:$PATH" sh -c "$c" ;;
    *" id -u") echo 1000 ;;
    *" uname -sm") echo "Linux x86_64" ;;
    *"--version") echo 0.7.0 ;;`)
    const admin = (env: Record<string, string>) =>
      inBun(
        `const s = []; await d.check({ raw: "Host box\\n  HostName h" }, (x) => s.push(x)); console.log(JSON.stringify(s.at(-1)))`,
        { ...s.env, F_UID: '1000', F_GROUPS: 'me users', F_NOPASS: '1', F_LIST: '1', F_LOG: join(fake, 'log'), ...env },
      )
    expect(admin({ F_UID: '0' })).toMatchObject({ step: 'admin', state: 'ok', detail: 'root' })
    expect(admin({ F_NOPASS: '0' })).toMatchObject({ step: 'admin', state: 'ok', detail: 'nopass' })
    expect(admin({ F_GROUPS: 'me wheel' })).toMatchObject({ detail: 'pass' })
    expect(admin({})).toMatchObject({ step: 'admin', state: 'ok', detail: 'none' })
    expect(admin({ F_DOWN: '1' })).toMatchObject({ step: 'admin', state: 'ok', detail: 'none' })
    // logout: hostd stops only where logind ends the login's processes and the login has no linger
    const logout = (env: Record<string, string>) =>
      inBun(
        `const s = []; await d.check({ raw: "Host box\\n  HostName h" }, (x) => s.push(x)); console.log(JSON.stringify(s.find((x) => x.step === "logout" && x.state === "ok")))`,
        { ...s.env, F_UID: '0', F_NOPASS: '1', F_LIST: '1', F_LOG: join(fake, 'log'), ...env },
      )
    expect(logout({ F_KILL: 'true', F_LINGER: 'no' })).toMatchObject({ stops: true })
    expect(logout({ F_KILL: 'true', F_LINGER: 'yes' })).toMatchObject({ stops: false })
    expect(logout({ F_KILL: 'false', F_LINGER: 'no' })).toMatchObject({ stops: false })
    expect(
      readFileSync(join(fake, 'log'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .every((l) => l.startsWith('-n ')),
    ).toBe(true)
  }
  {
    // check: aborted, the running step's ssh is killed and no later step runs
    const s = stub(`*" id -u") echo $$ >${dir}/connect.pid; exec sleep 30 ;;`)
    const [ok, out, ms] = inBun(
      `const s = [], ac = new AbortController(), t0 = Date.now(); setTimeout(() => ac.abort(), 500); const ok = await d.check({ raw: "Host draft\\n  HostName h" }, (x) => s.push(x), ac.signal); console.log(JSON.stringify([ok, s, Date.now() - t0]))`,
      s.env,
    )
    expect(ok).toBe(false)
    expect(out.map((x: { step: string; state: string }) => `${x.step} ${x.state}`)).toEqual([
      'resolve run',
      'resolve ok',
      'connect run',
    ])
    expect(ms).toBeLessThan(5_000)
    const pid = Number(readFileSync(join(dir, 'connect.pid'), 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  }
}, 30000)

const steps = (out: { step: string; state: string; detail?: string }[]) =>
  out.filter((s) => s.state !== 'run').map((s) => `${s.step} ${s.state} ${s.detail ?? ''}`.trim())

test('a save is private (0600) and returns the block it replaced', () => {
  const s = stub('')
  inBun(`await d.setSshHost("a", "Host a\\n  HostName 1.1.1.1"); console.log("[]")`, s.env)
  const cfg = join(s.d, 'duckdock', 'ssh_config')
  expect(statSync(cfg).mode & 0o777).toBe(0o600)
  expect(inBun(`console.log(JSON.stringify(await d.setSshHost("a", "Host a\\n  HostName 3.3.3.3")))`, s.env)).toBe(
    'Host a\n  HostName 1.1.1.1',
  ) // the block it replaced
})

test('hostNames: local and the added hosts, less those off; host off and on; off local starts no hostd; host rm or add takes it off the list too', () => {
  const s = stub('')
  const prefs = JSON.stringify(join(import.meta.dir, '../prefs.ts')),
    conn = JSON.stringify(join(import.meta.dir, 'conn.ts')),
    home = join(s.d, 'home')
  expect(
    inBun(
      `const p = await import(${prefs}); await h.addAlias("a"); await h.addAlias("b"); const r = [p.hostNames()]; await h.main(["off", "local"]); await h.main(["off", "a"]); r.push(p.hostNames());
      const c = (await import(${conn})).createClient(["local"]); while (!c.hosts()[0].error) await Bun.sleep(20); r.push(c.hosts()[0].error, (await import("node:fs")).existsSync(${JSON.stringify(join(home, 'hostd.sock'))})); await c.removeHost("local");
      await h.main(["on", "local"]); r.push(p.hostNames()); await h.removeAlias("a"); await h.main(["off", "b"]); await h.addAlias("b"); r.push(p.readOff(), h.readHosts()); console.log(JSON.stringify(r))`,
      { ...s.env, DUCKDOCK_MOCK: undefined, DUCKDOCK_HOME: home }, // no hostd there: off local stops none
    ),
  ).toEqual([['local', 'a', 'b'], ['b'], 'local is off', false, ['local', 'b'], [], ['b']])
})

test('host add ssh://user@host:port: the deploy runs on its Host block; a failed deploy leaves no block and no host', () => {
  const s = stub(`*uname*) cp "$XDG_CONFIG_HOME/duckdock/ssh_config" "$XDG_CONFIG_HOME/seen"; echo Plan9 ;;`)
  expect(
    inBun(
      `process.exit = (c) => { throw new Error("exit " + c) }; console.error = () => {}
      await h.main(["add", "ssh://me@box:2222", "--name", "gpu"]).catch(() => {})
      console.log(JSON.stringify([[...h.readOwn().keys()], h.readHosts()]))`,
      s.env,
    ),
  ).toEqual([[], []])
  expect([...blocks(readFileSync(join(s.d, 'seen'), 'utf8'))]).toEqual([
    ['gpu', 'Host gpu\n  HostName box\n  User me\n  Port 2222'],
  ])
  // no escape in a user or a host adds a line to the block
  for (const bad of ['ssh://a%0AProxyCommand@x', 'ssh://x%0Ay', 'ssh://x/path', 'ssh://me:pw@x', 'http://x'])
    expect(() => urlBlock(bad)).toThrow()
  // nor does its alias (--name); one that ssh reads as an option is refused
  for (const name of ['gpu\n  ProxyCommand x', '-oProxyCommand=x', 'local'])
    expect(() => urlBlock('ssh://me@box', name)).toThrow('invalid alias')
})

// The real OpenSSH: its reading of duckdock's file and of a draft. Nothing connects anywhere it could reach.
const real = Bun.which('ssh') ? test : test.skip
real("OpenSSH reads the draft's -F file; a bad option is refused on save and the file keeps its other blocks", () => {
  const d = mkdtempSync(join(dir, 'real-')),
    env = { XDG_CONFIG_HOME: d }
  inBun(`await d.setSshHost("dd-keep", "Host dd-keep\\n  HostName 127.0.0.1\\n  Port 2"); console.log("[]")`, env)
  expect(() =>
    inBun(`await d.setSshHost("dd-bad", "Host dd-bad\\n  HostName 127.0.0.1\\n  Bogus 1"); console.log("[]")`, env),
  ).toThrow('Bad configuration option: bogus')
  expect([...blocks(readFileSync(join(d, 'duckdock', 'ssh_config'), 'utf8')).keys()]).toEqual(['dd-keep'])
  const out = inBun(
    `const s = []; await d.check({ raw: "Host dd-draft\\n  HostName 127.0.0.1\\n  Port 1\\n  ProxyJump nobody@127.0.0.1:1" }, (x) => s.push(x)); console.log(JSON.stringify(s))`,
    env,
  )
  expect(out[1]).toMatchObject({
    step: 'resolve',
    state: 'ok',
    detail: expect.stringMatching(/@127\.0\.0\.1:1 via nobody@\[?127\.0\.0\.1\]?:1$/),
  })
  expect(out.at(-1)).toMatchObject({ step: 'connect', state: 'fail' })
  // a quoted # is part of the value for ssh as for kv()
  inBun(`await d.setSshHost("dd-hash", 'Host dd-hash\\n  IdentityFile "~/.ssh/key #1" # mine'); console.log("[]")`, env)
  const g = Bun.spawnSync(['ssh', '-F', join(d, 'duckdock', 'ssh_config'), '-G', 'dd-hash']).stdout.toString()
  expect(resolved(g).identity).toBe(kv('  IdentityFile "~/.ssh/key #1" # mine')!.value)
})

// A new key never overwrites a file: that may be a key in use. Its login's command carries the key alone, and a
// .pub that is no key (a quote, a ;) never reaches the host's shell. A bun of its own: HOME is read at its start.
test('newKey refuses a taken name; keyLogin quotes only a checked key', () => {
  const home = mkdtempSync(join(dir, 'home-'))
  const [made, again, bad, argv, evil, draft] = inBun(
    `const e = (p) => p.then(() => '', (x) => x.message)
    const made = await d.newKey('box_ed25519')
    const again = await e(d.newKey('box_ed25519')), bad = await e(d.newKey('../x'))
    const argv = await d.keyLogin({ alias: 'box' }, '~/.ssh/box_ed25519')
    require('fs').writeFileSync(${JSON.stringify(join(home, '.ssh', 'evil.pub'))}, "ssh-ed25519 AAAA'; touch /tmp/x; ' c")
    const draft = await d.keyLogin({ raw: 'Host box\\n  HostName 1.2.3.4\\n  ProxyCommand nc %h %p' }, '~/.ssh/box_ed25519')
    console.log(JSON.stringify([made, again, bad, argv, await e(d.keyLogin({ alias: 'box' }, '~/.ssh/evil')), draft]))`,
    { HOME: home },
  )
  expect([made, again, bad]).toEqual([
    '~/.ssh/box_ed25519',
    '~/.ssh/box_ed25519 exists',
    expect.stringContaining('a key file name'),
  ])
  const b64 = readFileSync(join(home, '.ssh', 'box_ed25519.pub'), 'utf8').split(' ')[1]!
  expect(argv.at(-2)).toBe('box')
  expect(argv.at(-1)).toMatch(/^sh -c '[^']+' '(\S+) (\S+)'$/)
  expect(argv.at(-1).endsWith(` 'ssh-ed25519 ${b64}'`)).toBe(true)
  expect(argv).not.toContain('BatchMode=yes')
  expect(evil).toContain('is no public key')
  // a draft's own options reach the login, after duckdock's (ssh keeps the first value of each)
  const o = (v: string) => draft.indexOf(v)
  expect(o('proxycommand=nc %h %p')).toBeGreaterThan(o('PubkeyAuthentication=no'))
  expect(draft.slice(-2, -1)).toEqual(['box'])
  // the host's side, run here twice: one line, after a last line without its newline; 700 and 600
  const host = mkdtempSync(join(dir, 'host-'))
  mkdirSync(join(host, '.ssh'))
  writeFileSync(join(host, '.ssh', 'authorized_keys'), 'ssh-rsa OLD me')
  for (let i = 0; i < 2; i++) expect(Bun.spawnSync(['sh', '-c', argv.at(-1)], { env: { HOME: host } }).exitCode).toBe(0)
  expect(readFileSync(join(host, '.ssh', 'authorized_keys'), 'utf8')).toBe(`ssh-rsa OLD me\nssh-ed25519 ${b64}\n`)
  expect([
    statSync(join(host, '.ssh')).mode & 0o777,
    statSync(join(host, '.ssh', 'authorized_keys')).mode & 0o777,
  ]).toEqual([0o700, 0o600])
})

test("sshKeys: ~/.ssh's private keys; those whose .pub ssh-agent holds marked", () => {
  const home = mkdtempSync(join(dir, 'home-')),
    ssh = join(home, '.ssh'),
    bin = join(home, 'bin')
  for (const d of [ssh, bin]) Bun.spawnSync(['mkdir', '-p', d])
  const priv = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbg==\n-----END OPENSSH PRIVATE KEY-----\n'
  writeFileSync(join(ssh, 'id_ed25519'), priv)
  writeFileSync(join(ssh, 'id_ed25519.pub'), 'ssh-ed25519 AAAAloaded me@box\n')
  writeFileSync(join(ssh, 'work_rsa'), '-----BEGIN RSA PRIVATE KEY-----\nx\n-----END RSA PRIVATE KEY-----\n')
  writeFileSync(join(ssh, 'work_rsa.pub'), 'ssh-rsa AAAAother me@box\n')
  writeFileSync(join(ssh, 'nopub'), priv)
  writeFileSync(join(ssh, 'config'), 'Host a\n')
  writeFileSync(join(ssh, 'known_hosts'), 'box ssh-ed25519 AAAAloaded\n')
  writeFileSync(join(bin, 'ssh-add'), "#!/bin/sh\necho 'ssh-ed25519 AAAAloaded me@box'\n", { mode: 0o755 })
  expect(
    inBun(`console.log(JSON.stringify(await d.sshKeys()))`, { HOME: home, PATH: `${bin}:${process.env.PATH}` }),
  ).toEqual([
    { path: '~/.ssh/id_ed25519', agent: true },
    { path: '~/.ssh/nopub', agent: false },
    { path: '~/.ssh/work_rsa', agent: false },
  ])
  writeFileSync(
    join(bin, 'ssh-add'),
    "#!/bin/sh\necho 'Could not open a connection to your authentication agent.' >&2; exit 2\n",
    { mode: 0o755 },
  )
  expect(
    inBun(`console.log(JSON.stringify((await d.sshKeys()).map((k) => k.agent)))`, {
      HOME: home,
      PATH: `${bin}:${process.env.PATH}`,
    }),
  ).toEqual([false, false, false])
})

// The real ssh-agent, its own socket: a key loaded with no .pub beside it, and a passphrase one (its public half read
// from the file, nothing asked).
const agent = Bun.which('ssh-agent') && Bun.which('ssh-keygen') ? test : test.skip
agent('sshKeys: a key in the real ssh-agent is marked without its .pub: plain, passphrase, encrypted PEM', () => {
  const home = mkdtempSync(join(dir, 'agent-')),
    ssh = join(home, '.ssh'),
    sock = join(home, 'a.sock')
  Bun.spawnSync(['mkdir', '-p', ssh])
  const gen = (n: string, pass: string) => {
    expect(Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', pass, '-C', n, '-f', join(ssh, n)]).exitCode).toBe(
      0,
    )
  }
  ;(gen('plain', ''), gen('locked', 'secret'), gen('other', ''))
  expect(
    Bun.spawnSync([
      'ssh-keygen',
      '-q',
      '-t',
      'rsa',
      '-b',
      '2048',
      '-m',
      'PEM',
      '-N',
      'secret',
      '-f',
      join(ssh, 'pem_rsa'),
    ]).exitCode,
  ).toBe(0) // its public half encrypted too
  const a = Bun.spawn(['ssh-agent', '-D', '-a', sock], { stdout: 'ignore', stderr: 'ignore' })
  try {
    for (let i = 0; i < 100 && !existsSync(sock); i++) Bun.sleepSync(20)
    const env = { HOME: home, SSH_AUTH_SOCK: sock }
    expect(Bun.spawnSync(['ssh-add', join(ssh, 'plain')], { env: { ...process.env, ...env } }).exitCode).toBe(0)
    // the locked key into the agent by its public half alone is impossible; load it with the passphrase via SSH_ASKPASS
    const ask = join(home, 'ask')
    writeFileSync(ask, '#!/bin/sh\necho secret\n', { mode: 0o755 })
    for (const n of ['locked', 'pem_rsa'])
      expect(
        Bun.spawnSync(['ssh-add', join(ssh, n)], {
          env: { ...process.env, ...env, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'x' },
          stdin: 'ignore',
        }).exitCode,
      ).toBe(0)
    for (const n of ['plain', 'locked', 'other', 'pem_rsa']) rmSync(join(ssh, `${n}.pub`))
    expect(inBun(`console.log(JSON.stringify(await d.sshKeys()))`, env)).toEqual([
      { path: '~/.ssh/locked', agent: true },
      { path: '~/.ssh/other', agent: false },
      { path: '~/.ssh/pem_rsa', agent: true },
      { path: '~/.ssh/plain', agent: true },
    ])
  } finally {
    a.kill()
  }
})

test('an empty or relative XDG_CONFIG_HOME means ~/.config: the client config never goes under the working dir', () => {
  for (const x of ['', 'rel'])
    expect(inBun('console.log(JSON.stringify(h.CONFIG))', { XDG_CONFIG_HOME: x, HOME: dir })).toBe(
      join(dir, '.config', 'duckdock'),
    )
})
