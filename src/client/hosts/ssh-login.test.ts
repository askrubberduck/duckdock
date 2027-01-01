import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exitOf } from '../../node/proc.ts'
import { until } from '../../test-hostd.ts'
import { hostLogin } from './login.ts'

// A remote login over real ssh into an Ubuntu container with sshd, as serve runs it (a PTY): the CLI's browser call
// must come back as the OSC, and what is typed into the tab must reach the CLI. /tmp there is mounted noexec, as
// on hardened hosts. Needs docker; skipped without it. The image is built once and kept (duckdock-test-sshd).
const IMAGE = 'duckdock-test-sshd'
const DOCKERFILE = `FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openssh-server util-linux > /dev/null \\
 && useradd -m -s /bin/bash dev && mkdir -p /run/sshd /home/dev/.ssh && chown dev:dev /home/dev/.ssh && chmod 700 /home/dev/.ssh
CMD ["/usr/sbin/sshd", "-D"]
`
// The agent CLI stand-in: opens its URL with $BROWSER detached (setsid, no controlling terminal, as claude's opener),
// prompts like claude's manual-code step and echoes the line it reads. "ro": its terminal can't be opened for writing
// meanwhile, as the opener on an Ubuntu host found it (rc 2 on the shim's write by path).
const CLI = `#!/bin/sh
[ "$1" = deaf ] && { trap '' HUP TERM; echo waits; while :; do sleep 1; done; }
t=$(tty); [ "$1" = ro ] && chmod u-w "$t"
setsid "$BROWSER" "https://auth.example/oauth/authorize?x=1" < /dev/null > /dev/null 2>&1 &
printf 'Paste code here if prompted > '
read code
echo "got:$code"
[ "$1" = ro ] && chmod u+w "$t"
exit 0
`

const docker = (...a: string[]) => Bun.spawnSync(['docker', ...a], { stdout: 'pipe', stderr: 'pipe' })
const ok = !!Bun.which('docker') && docker('info').exitCode === 0
if (!ok) console.warn('skip the real-ssh login test: docker is not available')
const dir = mkdtempSync(join(tmpdir(), 'dd-sshlogin-'))
let name = ''
const was = process.env.DUCKDOCK_SSH

beforeAll(() => {
  if (!ok) return
  if (docker('image', 'inspect', IMAGE).exitCode !== 0) {
    const b = Bun.spawnSync(['docker', 'build', '-q', '-t', IMAGE, '-'], {
      stdin: Buffer.from(DOCKERFILE),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    if (b.exitCode !== 0) throw new Error(`docker build: ${b.stderr}`)
  }
  name = `dd-sshlogin-${process.pid}`
  const own = `duckdock.test=${Math.floor(Date.now() / 1000)}` // scripts/test.sh removes a killed run's
  const opts = ['--label', own, '--tmpfs', '/tmp:rw,noexec,nosuid,mode=1777', '-p', '127.0.0.1::22']
  const run = docker('run', '-d', '--rm', '--name', name, ...opts, IMAGE)
  if (run.exitCode !== 0) throw new Error(`docker run: ${run.stderr}`)
  Bun.spawnSync(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', join(dir, 'key')])
  writeFileSync(join(dir, 'cli'), CLI, { mode: 0o755 })
  for (const [from, to] of [
    ['key.pub', '/home/dev/.ssh/authorized_keys'],
    ['cli', '/home/dev/cli'],
  ])
    docker('cp', join(dir, from!), `${name}:${to}`)
  const access = 'chown dev:dev .ssh/authorized_keys cli && chmod 600 .ssh/authorized_keys'
  docker('exec', '-w', '/home/dev', name, 'sh', '-c', access)
  const port = docker('port', name, '22/tcp').stdout.toString().trim().split(':').at(-1)
  writeFileSync(
    join(dir, 'cfg'),
    `Host box\n  HostName 127.0.0.1\n  Port ${port}\n  User dev\n  IdentityFile ${join(dir, 'key')}\n  IdentitiesOnly yes\n  StrictHostKeyChecking no\n  UserKnownHostsFile /dev/null\n  LogLevel ERROR\n`,
  )
  process.env.DUCKDOCK_SSH = `ssh -F ${join(dir, 'cfg')}`
  for (
    let i = 0;
    Bun.spawnSync(['ssh', '-F', join(dir, 'cfg'), '-o', 'BatchMode=yes', 'box', 'true']).exitCode !== 0;
    i++
  ) {
    if (i > 50) throw new Error('sshd in the container never answered')
    Bun.sleepSync(200)
  }
}, 300_000)
afterAll(() => {
  if (name) docker('rm', '-f', name)
  rmSync(dir, { recursive: true, force: true })
  if (was === undefined) delete process.env.DUCKDOCK_SSH
  else process.env.DUCKDOCK_SSH = was
})

for (const mode of ['', 'ro'])
  test.skipIf(!ok)(
    `real ssh, noexec /tmp${mode && ", an opener that can't write the terminal"}: the browser call arrives as the OSC, once; typed input reaches the CLI`,
    async () => {
      let raw = '',
        out = ''
      const r = hostLogin(
        'box',
        ['/home/dev/cli', ...(mode ? [mode] : [])],
        (b) => void (out += Buffer.from(b).toString()),
        null,
      )
      const p = Bun.spawn(r.argv, {
        terminal: { cols: 200, rows: 24, data: (_, b) => ((raw += Buffer.from(b).toString()), r.data(b)) },
      })
      try {
        await until(() => out.includes('Paste code here'), 20_000, 'the prompt')
        for (const end = Date.now() + 2000; !raw.includes('DuckdockOpen='); await Bun.sleep(50))
          if (Date.now() > end) break // well within the 3 s fallback
        p.terminal!.write('abc-123\r')
        expect(await exitOf(p)).toBe(0)
      } finally {
        p.kill()
        await r.close()
      }
      expect(raw.split('\x1b]1337;DuckdockOpen=https://auth.example/oauth/authorize?x=1\x07').length).toBe(2)
      expect(out).not.toContain('1337;Duckdock')
      expect(out).toContain('got:abc-123')
      const shim = docker(
        'exec',
        name,
        'sh',
        '-c',
        "grep ' shim ' /home/dev/.duckdock/login.log | tail -n 1",
      ).stdout.toString()
      expect(shim).toMatch(
        mode
          ? / shim open via=file tty=\/dev\/pts\/\d+ error=.*Permission denied/
          : / shim open via=tty tty=\/dev\/pts\/\d+\n/,
      )
    },
    60_000,
  )

// Sign-ins left so ran on a host for 12 days.
test.skipIf(!ok)(
  'real ssh cut in the middle of a login: a CLI that ignores the hangup ends, and the shims go',
  async () => {
    let out = ''
    const r = hostLogin('box', ['/home/dev/cli', 'deaf'], (b) => void (out += Buffer.from(b).toString()), null)
    const p = Bun.spawn(r.argv, { terminal: { cols: 200, rows: 24, data: (_, b) => r.data(b) } })
    const left = () =>
      docker('exec', name, 'sh', '-c', 'pgrep -f "[c]li deaf"; ls -d /home/dev/.duckdock/login.?*/').stdout.toString()
    try {
      await until(() => out.includes('waits'), 20_000, 'the CLI')
      expect(left()).toMatch(/^\d+\n/)
      p.kill('SIGKILL')
      await until(() => left() === '', 20_000, 'the login ends')
    } finally {
      p.kill()
      await r.close()
    }
  },
  60_000,
)
