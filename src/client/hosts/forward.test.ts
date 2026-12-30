import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { t } from '../../i18n/index.ts'
import { freePort } from '../../node/proc.ts'
import { alive, sh, until } from '../../test-hostd.ts'
import { endLogins, resetLoginsForTests } from '../held.ts'
import { hostForward, hostUnforward } from './forward.ts'
import { tunnel as dig } from './tunnel.ts'

// hostForward (a view's port, for the app's iframe): ssh stand-ins. One takes -L's local port as ssh would, and records
// its argv and pid per start.
const dir = mkdtempSync(join(tmpdir(), 'dd-forward-'))
const tunnel = sh(
  dir,
  'ssh-forward',
  `printf '%s\\n' "$@" > "${dir}/args"
while [ $# -gt 0 ]; do [ "$1" = -L ] && p=\${2#127.0.0.1:} && p=\${p%%:*}; h=$1; shift; done
echo "$$ $p $h" >> "${dir}/starts"
exec "${process.execPath}" -e "Bun.listen({ hostname: '127.0.0.1', port: $p, socket: { data() {} } }); console.error('debug1: Local forwarding listening on 127.0.0.1 port $p.'); setTimeout(() => process.exit(), 60e3)"`,
)
const was = process.env.DUCKDOCK_SSH
process.env.DUCKDOCK_SSH = tunnel
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  if (was === undefined) delete process.env.DUCKDOCK_SSH
  else process.env.DUCKDOCK_SSH = was
})
afterEach(async () => (await endLogins(), resetLoginsForTests()))
const starts = () =>
  readFileSync(join(dir, 'starts'), 'utf8')
    .trimEnd()
    .split('\n')
    .map((l) => l.split(' ').map(Number) as [number, number, number])

test("a host's port forwarded here on the same number, one ssh -L per host and port while it is up; a client exiting closes it", async () => {
  rmSync(join(dir, 'starts'), { force: true })
  const port = freePort()
  const [a, b] = await Promise.all([hostForward('box', port), hostForward('box', port)])
  expect(a).toEqual(b)
  expect(a.port).toBe(port)
  expect(readFileSync(join(dir, 'args'), 'utf8').trimEnd().split('\n').slice(-14)).toEqual([
    '-N',
    '-L',
    `127.0.0.1:${port}:127.0.0.1:${port}`,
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
  ]) // a dead one exits, not hangs
  expect((await hostForward('box', port)).port).toBe(port)
  expect(starts().length).toBe(1)

  const [pid] = starts()[0]!
  process.kill(pid) // it died: the next open starts another
  await until(() => !alive(pid), 5000, 'the tunnel to exit')
  await Bun.sleep(50)
  const c = await hostForward('box', port)
  expect(c.id).not.toBe(a.id)
  expect(starts().length).toBe(2)
  hostUnforward(a.id) // a ref on the dead one: the new one stays
  const [again] = starts()[1]!
  await Bun.sleep(100)
  expect(alive(again)).toBe(true)
  await endLogins()
  expect(alive(again)).toBe(false)
}, 15000)

test('the last ref given back closes the forward', async () => {
  rmSync(join(dir, 'starts'), { force: true })
  const port = freePort()
  const a = await hostForward('box', port),
    b = await hostForward('box', port)
  const [pid] = starts()[0]!
  hostUnforward(a.id)
  await Bun.sleep(100)
  expect(alive(pid)).toBe(true) // b holds it
  hostUnforward(b.id)
  await until(() => !alive(pid), 5000, 'the forward to close')
  expect((await hostForward('box', port)).id).not.toBe(a.id) // a new one
  expect(starts().length).toBe(2)
}, 15000)

// A server on the host's ::1 alone: its forward goes to [::1], apart from the 127.0.0.1 one, and its ref given back by
// id closes it (the bug: a v6 forward kept under its own key could never be released).
test("a v6 forward goes to the host's ::1, its own tunnel, and its last ref closes it", async () => {
  rmSync(join(dir, 'starts'), { force: true })
  const port = freePort()
  const v6 = await hostForward('box', port, undefined, true)
  expect(readFileSync(join(dir, 'args'), 'utf8')).toContain(`127.0.0.1:${v6.port}:[::1]:${port}`)
  const v4 = await hostForward('box', port)
  expect(v4.id).not.toBe(v6.id)
  const [pid] = starts()[0]!
  hostUnforward(v6.id)
  await until(() => !alive(pid), 5000, 'the v6 forward to close')
  hostUnforward(v4.id)
}, 15000)

test("two hosts' same port at once: each its own local port", async () => {
  rmSync(join(dir, 'starts'), { force: true })
  const port = freePort()
  const [a, b] = await Promise.all([hostForward('one', port), hostForward('two', port)])
  expect(a.port).not.toBe(b.port)
  expect([a.port, b.port]).toContain(port)
}, 15000)

test('the port taken here: another one; ssh failing: why', async () => {
  rmSync(join(dir, 'starts'), { force: true })
  const busy = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  try {
    const { port: at } = await hostForward('box', busy.port)
    expect(at).not.toBe(busy.port)
    expect(starts()[0]![1]).toBe(at)
  } finally {
    busy.stop(true)
  }
  process.env.DUCKDOCK_SSH = sh(dir, 'ssh-fails', "echo 'Permission denied (publickey).' >&2; exit 255")
  try {
    await expect(hostForward('box', freePort())).rejects.toThrow(
      t('open.tunnelFailed', { host: 'box', error: 'Permission denied (publickey).' }),
    )
  } finally {
    process.env.DUCKDOCK_SSH = tunnel
  }
}, 15000)

test('a port another program holds is never taken for the tunnel: ssh fails to bind it, though a connect would pass', async () => {
  const at = freePort(),
    taker = Bun.listen({ hostname: '127.0.0.1', port: at, socket: { data() {} } })
  // As real ssh with ExitOnForwardFailure: its bind fails, it says so and exits.
  const was = process.env.DUCKDOCK_SSH
  process.env.DUCKDOCK_SSH = sh(
    dir,
    'ssh-taken',
    `echo "bind [127.0.0.1]:${at}: Address already in use" >&2; echo "Could not request local forwarding." >&2; exit 255`,
  )
  try {
    expect(await dig('box', ['-L', `127.0.0.1:${at}:127.0.0.1:80`], at).up).toBe('Could not request local forwarding.')
  } finally {
    process.env.DUCKDOCK_SSH = was
    taker.stop(true)
  }
})
