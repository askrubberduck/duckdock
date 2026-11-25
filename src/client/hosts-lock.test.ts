import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { hostsHarness } from './hosts-harness.ts'
import { blocks } from './hosts.ts'

const { dir, inBun, inBunAsync, stub } = hostsHarness()

test("saves from several processes (the app's serve, the CLI) one at a time under the lock: all land", async () => {
  const s = stub('', 0.3)
  await Promise.all(
    ['a', 'b', 'c'].map((a) => inBunAsync(`await d.setSshHost("${a}", "Host ${a}\\n  HostName 1.1.1.1")`, s.env)),
  )
  const cfg = join(s.d, 'duckdock', 'ssh_config')
  expect([...blocks(readFileSync(cfg, 'utf8')).keys()].sort()).toEqual(['a', 'b', 'c'])
})

test('two processes adding hosts at once keep both entries', async () => {
  const s = stub('')
  // each adds 20 of its own: a read-modify-write of hosts outside the lock would lose some of the other's
  await Promise.all(
    ['a', 'b'].map((p) => inBunAsync(`for (let i = 0; i < 20; i++) await h.addAlias("${p}" + i)`, s.env)),
  )
  const want = ['a', 'b'].flatMap((p) => Array.from({ length: 20 }, (_, i) => p + i))
  expect(inBun(`console.log(JSON.stringify(h.readHosts()))`, s.env).sort()).toEqual(want.sort())
})

test("the lock: 16 processes at once never overlap, a leftover lock file included; a killed owner's lock is free", async () => {
  const s = stub('')
  Bun.spawnSync(['mkdir', '-p', join(s.d, 'duckdock')])
  const lock = join(s.d, 'duckdock', 'ssh_config.lock'),
    inside = join(s.d, 'inside')
  writeFileSync(lock, '4242\n') // a dead editor's file: no lock without its flock
  // each one in the lock: inside must not exist (wx), then it is held a moment
  const body = `await h.editOwn(async () => { require("node:fs").writeFileSync(${JSON.stringify(inside)}, "", { flag: "wx" }); await Bun.sleep(20); require("node:fs").rmSync(${JSON.stringify(inside)}); })`
  await Promise.all(Array.from({ length: 16 }, () => inBunAsync(body, s.env)))
  expect(existsSync(inside)).toBe(false)
  // an owner killed inside: the kernel drops its lock, the next save goes ahead
  const held = Bun.spawn(
    [
      'bun',
      '-e',
      `const h = await import(${JSON.stringify(join(import.meta.dir, 'hosts.ts'))}); await h.editOwn(async () => { console.log("in"); await Bun.sleep(60_000); })`,
    ],
    { env: { ...process.env, ...s.env }, stdout: 'pipe' },
  )
  const r = held.stdout.getReader()
  await r.read()
  expect(() => inBun(`h.lockLimits.waitMs = 200; await d.setSshHost("b", "Host b"); console.log("[]")`, s.env)).toThrow(
    'is being edited by another duckdock',
  )
  held.kill('SIGKILL')
  await held.exited
  inBun(`h.lockLimits.waitMs = 2000; await d.setSshHost("b", "Host b"); console.log("[]")`, s.env)
  expect(inBun(`console.log(JSON.stringify([...h.readOwn().keys()]))`, s.env)).toEqual(['b'])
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

test("check: aborted, the running step's ssh is killed and no later step runs", () => {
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
})
