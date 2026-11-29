import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { authKeyUpload, type PrepOpts, prepCommand, prepPrompts, prepSteps } from './host-prep.ts'

const SCRIPT = join(import.meta.dir, 'host-prep.sh')
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostPrepTestKey'

// A PATH where each tool that changes the host only logs its argv. sudo logs and runs the rest. apt-get fails.
function fakeHost() {
  const dir = mkdtempSync(join(tmpdir(), 'dd-prep-')),
    log = join(dir, 'log'),
    tmp = join(dir, 'tmp')
  mkdirSync(tmp)
  const stub = (name: string, body = '') => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >>'${log}'\n${body}\n`)
    chmodSync(join(dir, name), 0o755)
  }
  stub('sudo', '[ "$1" = -v ] || exec "$@"')
  stub('apt-get', 'exit 1')
  for (const n of ['useradd', 'usermod', 'adduser', 'visudo', 'passwd', 'curl', 'wget', 'su']) stub(n)
  stub('dpkg-query', 'exit 1')
  // status: not up. up: logs the auth key file's text.
  stub(
    'tailscale',
    '[ "$1" = up ] || exit 1; for a; do case $a in --auth-key=file:*) cat "${a#*file:}" >>\'' + log + "' ;; esac; done",
  )
  const run = (argv: string[], stdin = '') => {
    const p = Bun.spawnSync(argv, {
      cwd: dir,
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, TMPDIR: tmp },
      stdin: Buffer.from(stdin),
    })
    return {
      code: p.exitCode,
      out: p.stdout.toString() + p.stderr.toString(),
      log: existsSync(log) ? readFileSync(log, 'utf8') : '',
    }
  }
  return { dir, tmp, run }
}

// A quote or ; in a value must not reach the server's shell: prepCommand refuses it, and so does the script.
test('a bad value runs nothing', () => {
  const pwn = "';touch PWN;'"
  const bad: [Partial<PrepOpts>, number][] = [
    [{ pubkey: `ssh-ed25519 AAAA${pwn}` }, 3],
    [{ pubkey: 'ssh-ed25519 AAAA;touch PWN' }, 3],
    [{ loginServer: `https://hs.example.com/${pwn}` }, 5],
    [{ loginServer: 'https://hs.example.com/$(touch PWN)' }, 5],
    [{ loginServer: 'https://hs.example.com\n;touch PWN' }, 5],
    [{ user: 'duck;touch PWN' }, 2],
    [{ tsHostname: 'box;touch PWN' }, 6],
    [{ packages: ['jq;touch PWN'] }, 1],
    [{ packages: ['--allow-unauthenticated'] }, 1],
    [{ authKeyFile: '/tmp/../etc/hosts' }, 7],
  ]
  const h = fakeHost()
  for (const [o, i] of bad) {
    const opts = { steps: ['pkg', 'user', 'sudo', 'tailscale'], user: 'duck', sudo: 'keep', ...o } as PrepOpts
    expect(() => prepCommand(opts)).toThrow()
    const args = ['pkg,user,sudo,tailscale', '', 'duck', '', 'keep', '', '', '']
    args[i] = o.packages ? o.packages.join(' ') : String(Object.values(o)[0])
    const r = h.run(['sh', SCRIPT, ...args])
    expect(r.code, r.out).toBe(2)
    expect(r.out).toStartWith('duckdock: ')
    expect(r.log).toBe('')
  }
  expect(existsSync(join(h.dir, 'PWN'))).toBe(false)
  // A key file outside /tmp and $TMPDIR is refused and stays: the script deletes only a checked path.
  // /var/tmp: neither /tmp nor $TMPDIR on Linux and macOS alike (h.dir is under /tmp on Linux)
  const odir = mkdtempSync('/var/tmp/dd-prep-'),
    other = join(odir, 'other')
  writeFileSync(other, 'x')
  expect(h.run(['sh', SCRIPT, 'tailscale', '', '', '', '', '', '', other]).code).toBe(2)
  expect(existsSync(other)).toBe(true)
  rmSync(odir, { recursive: true })
  // A checked key file goes also when a later arg is bad: here a system account as the worker.
  const kept = join(h.tmp, 'key')
  writeFileSync(kept, 'x')
  const root = h.run(['sh', SCRIPT, 'user,tailscale', '', 'root', '', '', '', '', kept])
  expect(root.code, root.out).toBe(2)
  expect(root.out).toContain('system account')
  expect(root.log).toBe('')
  expect(existsSync(kept)).toBe(false)
})

// The steps sent and the passwords the wizard counts, by host-prep.sh's rules: sudo -v at the start for a login that
// is no root, passwd in step sudo pass for its target. The host alone knows sudo's rules and /etc/shadow: an upper bound.
test('prepSteps and prepPrompts follow the script', () => {
  type Row = [
    boolean,
    PrepOpts['steps'],
    PrepOpts['sudo'],
    string | undefined,
    PrepOpts['steps'],
    boolean,
    string | null,
  ]
  const rows: Row[] = [
    // root, steps, sudo, user: steps sent, sudo -v asks, passwd for (the login is "me", or "root" for root)
    [true, ['user', 'sudo'], 'nopass', 'duck', ['user', 'sudo'], false, null],
    [true, ['user', 'sudo'], 'pass', 'duck', ['user', 'sudo'], false, 'duck'],
    [true, ['sudo'], 'pass', undefined, ['sudo'], false, 'root'],
    [true, ['sudo'], 'keep', undefined, [], false, null],
    [true, ['pkg', 'tailscale'], undefined, undefined, ['pkg', 'tailscale'], false, null],
    [false, ['pkg'], undefined, undefined, ['pkg'], true, null],
    [false, ['sudo'], 'pass', undefined, ['sudo'], true, 'me'],
    [false, ['user', 'sudo'], 'pass', 'duck', ['user', 'sudo'], true, 'duck'],
    [false, ['user', 'sudo'], 'nopass', 'duck', ['user', 'sudo'], true, null],
    [false, ['sudo'], 'keep', undefined, [], false, null],
    [false, ['sudo', 'tailscale'], 'keep', undefined, ['tailscale'], true, null],
    [false, [], undefined, undefined, [], false, null],
  ]
  for (const [root, steps, sudo, user, sent, ask, passwd] of rows) {
    const o = { steps, sudo, user }
    expect(prepSteps(o), JSON.stringify(o)).toEqual(sent)
    expect(prepPrompts(o, root ? 'root' : 'me', root), `${root} ${JSON.stringify(o)}`).toEqual({ sudo: ask, passwd })
  }
})

// The command survives the shell that parses it: the script and each arg arrive as sent. The auth key goes only
// through its 0600 file, and the file is gone after the run, also after a failed step.
test('the Tailscale auth key: a 0600 file the script reads, never on stdout, gone after a pass and after a failed step', () => {
  const h = fakeHost()
  const upload = () => {
    const u = h.run(['sh', '-c', authKeyUpload], 'tskey-auth-secret\n')
    expect(u.code, u.out).toBe(0)
    const f = u.out.trim()
    expect(f).toStartWith(h.tmp)
    expect(statSync(f).mode & 0o777).toBe(0o600)
    return f
  }
  const file = upload()
  const r = h.run([
    'sh',
    '-c',
    prepCommand({
      steps: ['tailscale'],
      loginServer: 'https://hs.example.com/x',
      tsHostname: 'box',
      authKeyFile: file,
    }),
  ])
  expect(r.code, r.out).toBe(0)
  expect(r.out).toStartWith('@@duckdock begin tailscale\n')
  expect(r.out).toEndWith('@@duckdock end tailscale 0\n')
  expect(r.out).not.toContain('tskey-auth-secret')
  expect(/^tailscale (up .*)$/m.exec(r.log)?.[1]).toBe(
    `up --login-server=https://hs.example.com/x --hostname=box --auth-key=file:${file}`,
  )
  expect(r.log).toContain('tskey-auth-secret\n')
  expect(existsSync(file)).toBe(false)

  const failed = upload()
  const f = h.run(['sh', '-c', prepCommand({ steps: ['pkg', 'tailscale'], packages: ['jq'], authKeyFile: failed })])
  expect(f.code, f.out).toBe(1)
  expect(f.out).toEndWith('@@duckdock end pkg 1\n')
  expect(existsSync(failed)).toBe(false)
})

const docker = (() => {
  if (!Bun.which('docker')) return false
  try {
    return Bun.spawnSync(['docker', 'info'], { timeout: 3000, stdout: 'ignore', stderr: 'ignore' }).exitCode === 0
  } catch {
    return false
  }
})()

// A second run with the same args changes nothing on a real Debian.
test.skipIf(!docker)(
  'a second run changes nothing',
  () => {
    const cmd = prepCommand({
      steps: ['pkg', 'user', 'sudo'],
      packages: ['jq', 'sudo'],
      user: 'duck',
      pubkey: KEY,
      sudo: 'nopass',
    })
    const snap =
      'cat /etc/passwd /etc/group /etc/shadow /etc/gshadow /etc/sudoers.d/duckdock-duck /home/duck/.ssh/authorized_keys; ls -lna --time-style=full-iso /etc/sudoers.d /home/duck/.ssh; dpkg -l'
    const driver = [
      `snap() { ${snap}; }`,
      'sh -c "$CMD" >/tmp/r1 2>&1 || { cat /tmp/r1; exit 1; }',
      'snap >/tmp/a',
      'sh -c "$CMD" >/tmp/r2 2>&1 || { cat /tmp/r2; exit 1; }',
      'snap >/tmp/b',
      'diff /tmp/a /tmp/b || exit 1',
      'echo "==r2"; cat /tmp/r2; echo "==id"; id -nG duck; stat -c "%a %U" /home/duck/.ssh /home/duck/.ssh/authorized_keys /etc/sudoers.d/duckdock-duck',
      'cat /etc/sudoers.d/duckdock-duck /home/duck/.ssh/authorized_keys; grep ^duck: /etc/shadow | cut -d: -f2',
      // A file whose last line has no newline keeps that line whole.
      "useradd -m seed && mkdir /home/seed/.ssh && printf 'ssh-rsa AAAAold' >/home/seed/.ssh/authorized_keys",
      'sh -c "$SEED" >/tmp/r3 2>&1 || { cat /tmp/r3; exit 1; }',
      'echo "==seed"; cat /home/seed/.ssh/authorized_keys',
    ].join('\n')
    const seed = prepCommand({ steps: ['user'], user: 'seed', pubkey: KEY })
    const p = Bun.spawnSync([
      'docker',
      'run',
      '--rm',
      '-e',
      `CMD=${cmd}`,
      '-e',
      `SEED=${seed}`,
      'debian:stable-slim',
      'sh',
      '-c',
      driver,
    ])
    const out = p.stdout.toString() // docker's own pull progress goes to stderr
    expect(p.exitCode, out + p.stderr.toString()).toBe(0)
    const [, r2 = '', after = '', seeded = ''] = out.split(/==r2\n|==id\n|==seed\n/)
    expect(r2).toBe(['pkg', 'user', 'sudo'].map((s) => `@@duckdock begin ${s}\n@@duckdock end ${s} 0\n`).join(''))
    expect(after).toBe(`duck sudo\n700 duck\n600 duck\n440 root\nduck ALL=(ALL) NOPASSWD:ALL\n${KEY}\n*\n`)
    expect(seeded).toBe(`ssh-rsa AAAAold\n${KEY}\n`)
  },
  60_000,
)
