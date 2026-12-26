// Commands on another host: the connection (lend-link.ts, mux.ts) over real hostds, their bridges and sockets.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { once } from 'node:events'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { type AddressInfo, connect, createServer, type Socket } from 'node:net'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import {
  ALIVE,
  HostError,
  type LendStatus,
  type LibraryState,
  type MachineId,
  type RemoteRun,
  type SandboxEngineState,
  type Workspace,
} from '../protocol.ts'
import { setEnv, sh } from '../test-hostd.ts'
import { agent, cleanup, client, repo, servers, temp, until } from './hostd-harness.ts'
import { createLendBoxes } from './lend-boxes.ts'
import { createMux } from './mux.ts'
import { dockerEngine } from './sandbox-docker.ts'
import { startServer } from './server.ts'
import { type End, socketEnd, splice } from './splice.ts'

const MAIN = join(import.meta.dir, '../main.ts'),
  MB = 1 << 20
const wasAlive = { ...ALIVE },
  wasSsh = process.env.DUCKDOCK_SSH
let dir: string

beforeAll(() => void Object.assign(ALIVE, { pingMs: 300, deadMs: 3000 }))
beforeEach(async () => {
  dir = await temp()
  // An alias's .home names the other hostd, and only its bridge runs there. Its pid goes to <alias>.pids.
  process.env.DUCKDOCK_SSH = sh(
    dir,
    'ssh',
    `while [ $# -gt 0 ]; do case "$1" in -F|-o) shift 2;; -*) shift;; *) break;; esac; done
echo $$ >> ${dir}/$1.pids
[ -f ${dir}/$1.home ] || { echo "ssh: no route to $1" >&2; exit 255; }
DUCKDOCK_HOME="$(cat ${dir}/$1.home)" exec ${process.execPath} ${MAIN} hostd --bridge`,
  )
})
afterEach(async () => {
  for (const a of ['server', 'mac']) rmSync(join(dir, `${a}.home`), { force: true })
  Bun.spawnSync(['pkill', '-KILL', '-P', String(process.pid), '-f', 'hostd --bridge'])
  await cleanup()
})
afterAll(() => {
  Object.assign(ALIVE, wasAlive)
  setEnv('DUCKDOCK_SSH', wasSsh)
})

// A hostd that takes this test's children (the bridges) as clients; alias: how the other one calls it.
async function hostd(alias: string, factory = fake) {
  const home = await temp(),
    u = undefined
  const s = (await startServer(
    home,
    () => factory,
    u,
    u,
    u,
    u,
    () => false,
  ))!
  servers.push(s)
  writeFileSync(join(dir, `${alias}.home`), home)
  const c = await client(s.path)
  return { home, c, id: (await c.call<LibraryState>('library.state')).id }
}
type Hostd = Awaited<ReturnType<typeof hostd>>
const lend = (h: Hostd, l: object) => h.c.call('settings.setHost', { patch: { lend: l } })
const check = (h: Hostd, machine: MachineId, host?: string) =>
  h.c
    .call<SandboxEngineState>('lend.check', { executor: { machine, name: 'other', ...(host && { host }) } })
    .then(({ state }) => state)
    .catch((e: HostError) => `${e.kind}: ${e.message}`)
const pids = (alias: string) =>
  existsSync(join(dir, `${alias}.pids`))
    ? readFileSync(join(dir, `${alias}.pids`), 'utf8')
        .trim()
        .split('\n')
    : []
const ENGINE = /^(ready|docker)$/ // as this machine's Docker is

test('an executor serves only the hosts its human let in, whichever side calls, and drops one at once', async () => {
  const server = await hostd('server'),
    mac = await hostd('mac')
  // the server's commands go to the Mac, which calls it
  expect(await check(server, mac.id)).toBe('disconnected: other is not connected')
  const from = [{ machine: server.id, name: 'server', host: 'server' }]
  // the alias goes into ssh's argv
  const bad = lend(mac, { from: [{ ...from[0], host: '-oProxyCommand=x' }] }).catch((e: Error) => e.message)
  expect(await bad).toContain('must be an ssh alias')
  await lend(mac, { from })
  expect(pids('server')).toEqual([]) // off: it calls nobody
  await lend(mac, { on: true })
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way to the Mac')
  // a cut: at once no way, then the Mac calls again
  process.kill(Number(pids('server').at(-1)), 'SIGKILL')
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'the cut')
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way back')
  await lend(mac, { from: [] })
  await until(async () => (await check(server, mac.id)).startsWith('disconnected'), 10_000, 'the server let go')

  // the Mac's commands go to the server, which it calls
  expect(await check(mac, server.id, 'server')).toBe('refused: this host does not run commands for that one')
  const mine = [{ machine: mac.id, name: 'mac' }]
  await lend(server, { from: mine })
  expect(await check(mac, server.id, 'server')).toStartWith('refused')
  await lend(server, { on: true })
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  // both ways at once: neither closes the other
  await lend(mac, { from })
  await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the Mac here')
  const calls = pids('server').length
  expect(await check(mac, server.id, 'server')).toMatch(ENGINE)
  expect(pids('server')).toHaveLength(calls)
  await lend(server, { on: false })
  await until(async () => (await check(mac, server.id, 'server')).startsWith('refused'), 10_000, 'the Mac let go')
  // the alias leads to another machine now
  expect(await check(mac, mac.id, 'server')).toStartWith('stale')
  expect(await check(mac, server.id, 'gone')).toBe('disconnected: ssh: no route to gone')
}, 60_000)

// On this machine's Docker, else skipped; with SANDBOX_TESTS (CI) it fails instead.
const docker =
  !!process.env.SANDBOX_TESTS
  || (await dockerEngine({ id: '', engine: '', home: await temp(), beside: (n) => n }).state()).state === 'ready'
test.skipIf(!docker)(
  'remote_run: a command works on the chat’s files on the other host; a lost one is not run again and leaves nothing',
  async () => {
    const a = agent('held'),
      server = await hostd('server', a.factory),
      mac = await hostd('mac')
    const p = await server.c.call('project.add', {
      path: await repo({ 'a.txt': '1\n', '.gitignore': 'dist\nsetups\n' }),
    })
    const w = await server.c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
    const run = async (command: string, plan = false) => {
      const n = a.tokens.length
      await server.c.call('session.create', {
        workspace: w.id,
        agent: 'claude',
        permission: 'bypass',
        plan,
        prompt: 'x',
      })
      const token = await until(() => a.tokens[n], 10_000, 'the agent')
      return server.c
        .call<RemoteRun>('remote.run', { token, command, timeoutSec: 60 })
        .catch((e: HostError) => `${e.kind}: ${e.message}`)
    }
    const put = (f: string, x: string) => writeFileSync(join(w.dir, f), x)
    const file = (f: string) => readFileSync(join(w.dir, f), 'utf8')
    expect(await run('true')).toStartWith('refused: the human chose no other host')
    const borrow = { executor: { machine: mac.id, name: 'mac' }, back: ['dist'] }
    const sandbox = { image: 'alpine:3.23', setup: 'echo ran >>setups' }
    await server.c.call('settings.setLocal', { project: p.id, patch: { borrow, sandbox } })
    expect(await run('true')).toBe('disconnected: mac is not connected')
    await lend(mac, {
      on: true,
      from: [{ machine: server.id, name: 'server', host: 'server' }],
      memory: 1,
      battery: true,
    })
    await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way to the Mac')
    try {
      put('a.txt', '2\n')
      const one = await run('pwd; cat a.txt setups; echo 3 >a.txt; mkdir dist; echo x >dist/x; echo i >setups; exit 3')
      expect(one).toMatchObject({
        state: 'done',
        host: 'mac',
        code: 3,
        output: `${w.dir}\n2\nran\n`,
        back: { count: 2 },
      })
      expect([file('a.txt'), file('dist/x'), existsSync(join(w.dir, 'setups'))]).toEqual(['3\n', 'x\n', false])
      expect(await run('true', true)).toStartWith('refused: this chat only reads')

      // changed on both sides
      const both = run('sleep 3; echo there >a.txt')
      await until(
        async () => (await mac.c.call<LendStatus>('lend.status')).boxes[0]?.state === 'run',
        20_000,
        'the command',
      )
      await Bun.sleep(1500)
      put('a.txt', 'here\n')
      const { conflicts } = (await both) as RemoteRun
      expect([file('a.txt'), readFileSync(join(conflicts!.aside, 'a.txt'), 'utf8')]).toEqual(['here\n', 'there\n'])

      // the way goes while a command runs
      const lost = run('echo cut >a.txt; echo cut >new; sleep 60')
      await Bun.sleep(3000)
      process.kill(Number(pids('server').at(-1)), 'SIGKILL')
      expect(await lost).toStartWith('disconnected: the connection to mac was lost: the command stopped there')
      await until(async () => ENGINE.test(await check(server, mac.id)), 10_000, 'the way back')
      expect(await run('cat a.txt; ls')).toMatchObject({
        output: 'here\nREADME.md\na.txt\ndist\nsetups\n',
        back: { count: 0 },
      })
      expect(file('a.txt')).toBe('here\n')
    } finally {
      await lend(mac, { from: [] })
      await createLendBoxes({ home: mac.home, lend: () => undefined, log: () => {} })
        .engineOf(server.id)
        .clear()
    }
  },
  180_000,
)

// Two ends of one socket.
async function pair() {
  const l = createServer().listen(0, '127.0.0.1')
  await once(l, 'listening')
  const a = connect((l.address() as AddressInfo).port, '127.0.0.1')
  const [b] = (await once(l, 'connection')) as [Socket]
  l.close()
  return [a, b] as const
}
async function all(e: End) {
  const h = new Bun.CryptoHasher('sha256')
  let n = 0
  for await (const b of e.read) (h.update(b), (n += b.length))
  return { n, sha: h.digest('hex') }
}

test('many streams share a connection: each whole, one that nobody reads holds no other, a cut is no end', async () => {
  const [a, b] = await pair()
  const got: End[] = []
  const m = createMux(socketEnd(a), true, () => {}),
    n = createMux(socketEnd(b), false, (s) => got.push(s))
  // nobody reads the first: its writer stops, and the others pass it
  const stuck = m.open()
  let wrote = 0
  const writing = (async () => {
    for (; wrote < 64 * MB; wrote += MB) await stuck.write(new Uint8Array(MB))
    stuck.end()
  })()
  const want = await Promise.all(
    Array.from({ length: 20 }, async (_, i) => {
      const s = m.open(),
        data = crypto.getRandomValues(new Uint8Array(65536)),
        h = new Bun.CryptoHasher('sha256')
      for (let k = 0; k <= i * 8; k++) (h.update(data), void s.write(data))
      s.end()
      return h.digest('hex')
    }),
  )
  await until(() => got.length === 21, 5000, 'the streams')
  const read = await Promise.all(got.slice(1).map(all))
  expect(read.map((r) => r.sha)).toEqual(want)
  expect(wrote).toBeLessThan(8 * MB)
  // the other way of an ended stream stays open
  const s = m.open()
  await until(() => got.length === 22, 5000, 'the stream')
  void s.end()
  expect((await all(got[21]!)).n).toBe(0)
  void got[21]!.write(new Uint8Array(100))
  void got[21]!.end()
  expect((await all(s)).n).toBe(100)
  // joined to one whose reader is slow, and its writer gone: every byte still comes
  const j = m.open(),
    src = (async function* () {
      for (let i = 0; i < 20; i++) yield new Uint8Array(32768)
    })()
  const joined = splice({ read: src, write: () => undefined, end() {}, kill() {} }, j)
  await until(() => got.length === 23, 5000, 'the joined stream')
  let slow = 0
  for await (const x of got[22]!.read) ((slow += x.length), await Bun.sleep(5))
  expect(slow).toBe(20 * 32768)
  void got[22]!.end()
  await joined
  // half of it read, then the connection goes: the reader hears that it has not all
  let seen = 0
  const cut = await (async () => {
    for await (const x of got[0]!.read) if ((seen += x.length) > 20 * MB) b.destroy()
  })().catch((e: Error) => e.message)
  expect(cut).toBe('the stream was cut')
  await Promise.all([writing, m.closed, n.closed]) // no writer hangs
}, 30_000)

test('a peer that breaks the rules of the streams loses its connection', async () => {
  const frame = (id: number, kind: number, len: number, body = 0) => {
    const f = Buffer.alloc(9 + body)
    f.writeUInt32BE(id, 0)
    f[4] = kind
    f.writeUInt32BE(len, 5)
    return f
  }
  const bad = {
    'a frame too long to hold': [frame(1, 1, 0), frame(1, 2, 1 << 30)],
    'more than there is room for': [frame(1, 1, 0), ...Array.from({ length: 129 }, () => frame(1, 2, 32768, 32768))],
    'chunks of nothing': [frame(1, 1, 0), frame(1, 2, 0)],
    'an id of this side': [frame(2, 1, 0)],
    'the same stream twice': [frame(1, 1, 0), frame(1, 1, 0)],
  }
  for (const [why, frames] of Object.entries(bad)) {
    const [a, b] = await pair()
    const m = createMux(socketEnd(b), false, () => {})
    a.on('error', () => {})
    a.write(Buffer.concat(frames))
    expect(await Promise.race([m.closed.then(() => 'closed'), Bun.sleep(2000)]), why).toBe('closed')
    a.destroy()
  }
}, 30_000)
