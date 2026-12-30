// The streams of synced folders (folders/link.ts) over real connections: each hostd's own socket, its real bridge and
// `hostd --folder`, the sync engine's stand-in for ssh. A: the hub calls its member "box". B: the Mac joins the hub.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake } from '../../adapters/fake.ts'
import { afterAnswer, rpcLine } from '../../lib/lines.ts'
import { limits } from '../../node/limits.ts'
import { ALIVE, type LibraryState, type MachineId } from '../../protocol.ts'
import { asGroupId } from '../../protocol/ids.ts'
import { alive, setEnv, sh } from '../../test-hostd.ts'
import { cleanup, client, servers, sha256, start, temp, until } from '../hostd-harness.ts'
import { startServer } from '../server/server.ts'

const MAIN = join(import.meta.dir, '../../main.ts'),
  GROUP = asGroupId('00000000-0000-4000-8000-000000000001'),
  MB = 1 << 20,
  SIZE = 64 * MB,
  MOST = 24 * MB // what the pipes, sockets and queues of all hops hold of a stream that nobody reads
const wasAlive = { ...ALIVE },
  wasDial = limits.folderDialMs,
  wasSsh = process.env.DUCKDOCK_SSH
let dir: string // the alias's .home, and what the programs and ssh write

beforeAll(() => void Object.assign(ALIVE, { pingMs: 300, deadMs: 3000 }))
beforeEach(async () => {
  dir = await temp()
  // ssh as each side runs it: the alias's .home names the other hostd, and only its bridge runs there. An .old one is
  // a hostd of 0.10. Its pid goes to <alias>.pids.
  process.env.DUCKDOCK_SSH = sh(
    dir,
    'ssh',
    `while [ $# -gt 0 ]; do case "$1" in -F|-o) shift 2;; -*) shift;; *) break;; esac; done
echo $$ >> ${dir}/$1.pids
if [ -f ${dir}/$1.old ]; then
  read l; echo '{"id":1,"error":{"code":-32601,"message":"unknown method folders.pipe","kind":"unknown_method"}}'; cat >/dev/null; exit
fi
[ ! -f ${dir}/$1.slow ] || exec sleep 60
[ -f ${dir}/$1.home ] || { echo "ssh: no route to $1" >&2; exit 255; }
DUCKDOCK_HOME="$(cat ${dir}/$1.home)" exec ${process.execPath} ${MAIN} hostd --bridge`,
  )
  // The program: its folder's name says what it does.
  writeFileSync(
    join(dir, 'program.ts'),
    `import { existsSync, readSync, writeFileSync, writeSync } from 'node:fs'
import { spawn } from 'node:child_process'
const [dir, what] = process.argv.slice(2), b = new Uint8Array(65536), h = new Bun.CryptoHasher('sha256')
writeFileSync(dir + '/' + what + '.pid', String(process.pid))
const put = (x) => { for (let i = 0; i < x.length;) try { i += writeSync(1, x, i) } catch (e) { if (e.code !== 'EAGAIN') throw e; Bun.sleepSync(1) } }
const hold = () => { while (!existsSync(dir + '/go')) Bun.sleepSync(20) }
if (what === 'flood') {
  for (let n = 0; n < ${SIZE}; n += b.length) {
    crypto.getRandomValues(b); h.update(b); put(b)
    writeFileSync(dir + '/flood.sent', String(n + b.length))
  }
  writeFileSync(dir + '/flood.sha', h.digest('hex'))
} else if (what === 'sink') {
  hold()
  for (let n = 0; n < ${SIZE};) { const r = readSync(0, b); if (!r) break; n += r; h.update(b.subarray(0, r)) }
  put(new TextEncoder().encode(h.digest('hex')))
  setInterval(() => {}, 1000)
} else if (what === 'short') {
  put(new Uint8Array(${MB}))
} else if (what === 'orphan') { // its stdout gets no end: a child of its own holds it, as when Bun loses the event
  const c = spawn('sleep', ['60'], { stdio: ['ignore', 1, 'ignore'], detached: true })
  writeFileSync(dir + '/sleep.pid', String(c.pid))
  put(new Uint8Array(4 * 65536)); process.exit(0)
} else { // stuck: it takes nothing and ignores its hangup
  process.on('SIGTERM', () => {})
  put(new TextEncoder().encode('up'))
  setInterval(() => {}, 1000)
}
`,
  )
})
afterEach(async () => {
  Object.assign(limits, { folderDialMs: wasDial })
  // No bridge outlives its hostd: one that finds none starts a hostd of its own there.
  for (const a of ['hub', 'box', 'mac']) rmSync(join(dir, `${a}.home`), { force: true })
  Bun.spawnSync(['pkill', '-KILL', '-P', String(process.pid), '-f', 'hostd --bridge'])
  await cleanup()
})
afterAll(() => {
  Object.assign(ALIVE, wasAlive)
  setEnv('DUCKDOCK_SSH', wasSsh)
})

// A hostd of this process that takes this test's children (the bridges) as clients.
// A pair's id here is its machine and its folder.
async function hostd(home: string, host: (m: MachineId) => string | undefined = () => undefined) {
  const u = undefined
  const s = (await startServer(
    home,
    () => fake,
    u,
    u,
    u,
    u,
    () => false,
    u,
    {
      pair: (id) => {
        const [machine, folder] = id.split('/') as [MachineId, string]
        if (folder === 'ended') throw new Error('no such pair')
        return { machine, group: GROUP, folder, opening: 'now', host: host(machine) }
      },
      approved: () => true,
      start: ({ folder, opening }) => {
        if (opening !== 'now') throw new Error('another opening')
        if (folder === 'none') throw new Error('no folder none here')
        return Bun.spawn([process.execPath, join(dir, 'program.ts'), dir, folder], { stdin: 'pipe', stdout: 'pipe' })
      },
    },
  ))!
  servers.push(s)
  return s
}
type Hostd = Awaited<ReturnType<typeof hostd>>
// Its alias leads nowhere then: a bridge there would start another hostd.
const stop = (s: Hostd, alias: string) => {
  rmSync(join(dir, `${alias}.home`), { force: true })
  return servers.splice(servers.indexOf(s), 1)[0]!.stop()
}
const idOf = async (s: Hostd) => {
  const c = await client(s.path)
  const { id } = await c.call<LibraryState>('library.state')
  c.close()
  return id
}

// The hub, its member and the Mac that joined it.
async function three() {
  const homes = { hub: await temp(), box: await temp(), mac: await temp() }
  for (const [k, home] of Object.entries(homes)) writeFileSync(join(dir, `${k}.home`), home)
  const box = await hostd(homes.box),
    boxId = await idOf(box),
    hub = await hostd(homes.hub, (m) => (m === boxId ? 'box' : undefined))
  const c = await client(hub.path)
  const block = { block: 'Host box\n  HostName box.example', known: 'box.example ssh-ed25519 AAAA' }
  await c.call('hub.set', { members: [block], epoch: 1 })
  const mac = await hostd(homes.mac),
    macId = await idOf(mac),
    m = await client(mac.path)
  await m.call('folders.hub', { hub: 'hub' })
  await until(() => hub.folders.reach(macId)?.up, 10_000, 'the Mac to join')
  return { homes, hub, box, mac, c, m, boxId, macId }
}

// The engine's ssh stand-in.
async function engine(s: Hostd, machine: MachineId, folder: string, env: Record<string, string> = {}) {
  return Bun.spawn([process.execPath, MAIN, 'hostd', '--folder', `${machine}/${folder}`], {
    env: { ...process.env, ...(await s.folders.env()), ...env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
}
const failed = async (p: Awaited<ReturnType<typeof engine>>) => {
  const err = await new Response(p.stderr).text()
  expect(await p.exited).not.toBe(0)
  expect(err.trim().split('\n')).toHaveLength(1)
  return err.trim()
}
const pidOf = (f: string) =>
  until(() => (existsSync(join(dir, `${f}.pid`)) ? Number(readFileSync(join(dir, `${f}.pid`), 'utf8')) : 0), 10_000, f)
const sshPids = (alias: string) =>
  (existsSync(join(dir, `${alias}.pids`)) ? readFileSync(join(dir, `${alias}.pids`), 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map(Number)
const gone = (pid: number, what: string) => until(() => !alive(pid), 10_000, `${what} to end`)
// v once it stands still for a second
async function still(v: () => number) {
  for (let was = -1; ; await Bun.sleep(1000)) {
    const now = v()
    if (now > 0 && now === was) return now
    was = now
  }
}

test.each(['box', 'mac'] as const)(
  'a stream to the %s carries every byte both ways, and a side that does not read stops the writer',
  async (to) => {
    const t = await three()
    const id = t[`${to}Id`]
    const out = await engine(t.hub, id, 'flood')
    const reader = out.stdout.getReader(),
      h = new Bun.CryptoHasher('sha256')
    let n = 0
    const take = async () => {
      const r = await reader.read()
      if (!r.done) (h.update(r.value), (n += r.value.length))
      return !r.done
    }
    await take()
    const count = join(dir, 'flood.sent') // comes after the first bytes
    const sent = await still(() => (existsSync(count) ? Number(readFileSync(count, 'utf8')) : 0))
    expect(sent - n).toBeLessThan(MOST)
    while (await take()); // to the last byte, though the program ended long before
    expect(n).toBe(SIZE)
    expect(h.digest('hex')).toBe(readFileSync(join(dir, 'flood.sha'), 'utf8'))
    expect(await out.exited).toBe(0)

    const into = await engine(t.hub, id, 'sink'),
      data = crypto.getRandomValues(new Uint8Array(65536))
    let wrote = 0
    const writing = (async () => {
      for (; wrote < SIZE; wrote += data.length) {
        void into.stdin.write(data)
        await into.stdin.flush()
      }
    })()
    expect(await still(() => wrote)).toBeLessThan(MOST)
    writeFileSync(join(dir, 'go'), '')
    await writing
    const whole = new Uint8Array(SIZE)
    for (let i = 0; i < SIZE; i += data.length) whole.set(data, i)
    const got = await into.stdout.getReader().read()
    expect(new TextDecoder().decode(got.value)).toBe(sha256(whole))
    into.kill()
    await gone(await pidOf('sink'), 'the program')
  },
  60_000,
)

// Bun drops what a paused socket has not read once its peer closes.
test('a bridge whose reader lags still gives it the last bytes of a program that ended', async () => {
  const home = await temp()
  writeFileSync(join(dir, 'box.home'), home)
  const machine = await idOf(await hostd(home))
  const p = Bun.spawn([process.env.DUCKDOCK_SSH!, 'box'], { stdin: 'pipe', stdout: 'pipe' })
  const params = { machine, group: GROUP, folder: 'short', opening: 'now' }
  void p.stdin.write(rpcLine({ id: 1, method: 'folders.pipe', params }))
  await p.stdin.flush()
  let n = 0
  for await (const b of afterAnswer(p.stdout)) {
    n += b.length
    await Bun.sleep(2)
  }
  expect(n).toBe(MB)
}, 30_000)

test.each(['box', 'mac'] as const)(
  'a stream to the %s ends whole, whichever part of it ends',
  async (to) => {
    const t = await three(),
      id = t[`${to}Id`]
    const alias = to === 'box' ? 'box' : 'hub' // whom the stream's ssh calls
    const held = sshPids(alias) // the standing connections
    const up = async () => {
      rmSync(join(dir, 'stuck.pid'), { force: true })
      const p = await engine(t.hub, id, 'stuck')
      expect(new TextDecoder().decode((await p.stdout.getReader().read()).value)).toBe('up')
      return { p, pid: await pidOf('stuck') }
    }
    const ends = async (x: Awaited<ReturnType<typeof up>>) => {
      await gone(x.pid, 'the program')
      await x.p.exited
      for (const s of sshPids(alias).filter((s) => !held.includes(s))) await gone(s, 'its connection')
    }
    const a = await up()
    a.p.kill()
    await ends(a)
    const b = await up()
    process.kill(b.pid, 'SIGKILL')
    await ends(b)
    // full, so that nobody reads far enough to see the engine's end
    const c = await up()
    let wrote = 0
    void (async () => {
      for (; ; wrote += 65536) {
        void c.p.stdin.write(new Uint8Array(65536))
        await c.p.stdin.flush()
      }
    })().catch(() => {})
    await still(() => wrote)
    c.p.kill()
    await ends(c)
    // the engine gone without a word: its ssh stand-in reads its end, with output that nobody takes
    const e = await engine(t.hub, id, 'flood')
    await pidOf('flood')
    void e.stdin.end()
    await gone(e.pid, 'the stand-in')
    await gone(await pidOf('flood'), 'the program')
    const d = await up()
    await stop(t[to], to)
    await until(() => !alive(d.pid), 1000, 'the program to end') // killed by the stop: no grace, hostd exits next
    await d.p.exited
  },
  60_000,
)

test('a program gone without an end of its output ends the stream, and a slow reader still gets all of it', async () => {
  const t = await three()
  const p = await engine(t.hub, t.boxId, 'orphan')
  let n = 0
  for await (const b of p.stdout) {
    n += b.length
    await Bun.sleep(300) // in all, longer than limits.eofMs
  }
  expect(n).toBe(4 * 65536)
  await p.exited
  process.kill(await pidOf('sleep'), 'SIGKILL')
}, 60_000)

test('a hub let go of loses its streams at once, a hub no more lets its machines go, and a call nobody waits for ends', async () => {
  const t = await three()
  const p = await engine(t.hub, t.macId, 'stuck'),
    pid = await pidOf('stuck')
  expect(new TextDecoder().decode((await p.stdout.getReader().read()).value)).toBe('up')
  await t.m.call('folders.hub', { hub: null })
  await gone(pid, 'the program')
  await p.exited
  await t.m.call('folders.hub', { hub: 'hub' })
  await until(() => t.hub.folders.reach(t.macId)?.up, 10_000, 'the Mac to join again')
  // the engine gone before the machine answered
  writeFileSync(join(dir, 'box.slow'), '')
  const was = sshPids('box').length,
    q = await engine(t.hub, t.boxId, 'src')
  await until(() => sshPids('box').length > was, 10_000, 'the call')
  void q.stdin.end() // as the engine's exit does
  await gone(sshPids('box').at(-1)!, 'its connection')
  await t.m.call('folders.hub', { hub: 'hub' })
  await t.c.call('hub.set', { members: [], epoch: 2 })
  await until(() => t.hub.folders.reach(t.macId)?.up === false, 10_000, 'the Mac let go')
}, 60_000)

test("the hub's stop ends its streams", async () => {
  const t = await three()
  const p = [await engine(t.hub, t.boxId, 'stuck'), await engine(t.hub, t.macId, 'sink')]
  const pids = [await pidOf('stuck'), await pidOf('sink')]
  await until(() => sshPids('hub').length > 1, 10_000, 'the dial')
  await stop(t.hub, 'hub')
  for (const x of pids) await gone(x, 'the program')
  for (const x of p) await x.exited
}, 60_000)

test('the Mac joins its hub again after a cut, a restart of either, and has one connection there', async () => {
  const t = await three()
  let hub = t.hub
  const joined = (up: boolean) => until(() => hub.folders.reach(t.macId)?.up === up, 10_000, `joined: ${up}`)
  process.kill(sshPids('hub').at(-1)!, 'SIGKILL')
  await joined(false)
  await joined(true)
  await stop(hub, 'hub')
  hub = await hostd(t.homes.hub)
  writeFileSync(join(dir, 'hub.home'), t.homes.hub)
  await joined(true)
  await stop(t.mac, 'mac')
  await joined(false)
  const mac = await hostd(t.homes.mac)
  await joined(true)
  // A newer join closes the older one; the Mac then joins again, the newer one, and closes the first.
  const c = await client(hub.path)
  const was = sshPids('hub').length
  await c.call('folders.join', { machine: t.macId, name: 'mac', folders: [] })
  await until(() => c.closed(), 10_000, 'the older one closed')
  expect(sshPids('hub').length).toBeGreaterThan(was)
  // silent: the hub lets go of it, as of a frozen Mac
  const other = await client(hub.path)
  const m = await client(mac.path)
  await m.call('folders.hub', { hub: null })
  await joined(false)
  await other.call('folders.join', { machine: t.macId, name: 'mac', folders: [] })
  await joined(true)
  other.mute()
  await joined(false)
}, 60_000)

test("a stream's number works once, for its machine, for a short time; what cannot open fails soon with one line", async () => {
  const t = await three(),
    id = '11111111-1111-4111-8111-111111111111' as MachineId
  const mac = await client(t.hub.path)
  await mac.call('folders.join', { machine: id, name: 'mac', folders: [] })
  const asked = (k: number) =>
    until(() => mac.notes.filter((x) => x.method === 'folders.open')[k]?.params as { n: string }, 10_000, 'the ask')
  const p = await engine(t.hub, id, 'src')
  const { n, ...rest } = (await asked(0)) as { n: string; group: string; folder: string; opening: string }
  expect(rest).toEqual({ group: GROUP, folder: 'src', opening: 'now' })
  const dial = async (machine: MachineId, num = n) => {
    const c = await client(t.hub.path)
    return c.call('folders.dial', { machine, n: num })
  }
  await expect(dial(t.macId)).rejects.toMatchObject({ kind: 'refused' })
  await dial(id)
  await expect(dial(id)).rejects.toMatchObject({ kind: 'refused' })
  p.kill()

  limits.folderDialMs = 500
  expect(await failed(await engine(t.hub, id, 'src'))).toContain('no answer in 0.5 s')
  await expect(dial(id, (await asked(1)).n)).rejects.toMatchObject({ kind: 'refused' })
  limits.folderDialMs = wasDial
  expect(mac.notes.every((x) => x.method === 'folders.open')).toBe(true) // no broadcast

  expect(await failed(await engine(t.hub, '22222222-2222-4222-8222-222222222222' as MachineId, 'src'))).toContain(
    'is not connected',
  )
  expect(await failed(await engine(t.hub, t.boxId, 'src', { DUCKDOCK_LINK_TOKEN: '00'.repeat(32) }))).toContain(
    'wrong token',
  )
  // a pair that the center ended, whatever the engine still tries
  expect(await failed(await engine(t.hub, t.boxId, 'ended'))).toContain('no such pair')
  // the machine's own refusal, by either way; it is there all the same
  for (const x of [t.boxId, t.macId]) {
    expect(await failed(await engine(t.hub, x, 'none'))).toContain('no folder none here')
    expect(t.hub.folders.reach(x)?.up).toBe(true)
  }
  // the alias leads to another machine now
  writeFileSync(join(dir, 'box.home'), t.homes.mac)
  expect(await failed(await engine(t.hub, t.boxId, 'src'))).toContain('another machine')
  rmSync(join(dir, 'box.home'))
  expect(await failed(await engine(t.hub, t.boxId, 'src'))).toContain('no route to box')
  expect(t.hub.folders.reach(t.boxId)?.up).toBe(false)
}, 60_000)

test('a hostd of 0.10 is named as too old, by either way', async () => {
  const t = await three()
  writeFileSync(join(dir, 'box.old'), '')
  expect(await failed(await engine(t.hub, t.boxId, 'src'))).toContain('update duckdock there')
  expect(t.hub.folders.reach(t.boxId)).toMatchObject({ up: false, error: { kind: 'unknown_method' } })
  const said = spyOn(console, 'error').mockImplementation(() => {})
  try {
    writeFileSync(join(dir, 'old.old'), '')
    await t.m.call('folders.hub', { hub: 'old' })
    await until(() => said.mock.calls.flat().join('\n').includes('the hub old: update duckdock there'))
  } finally {
    said.mockRestore()
  }
}, 60_000)

test('only a machine outside a hub joins one, and it stops as it becomes a hub or a member', async () => {
  const t = await three()
  const b = await client(t.box.path)
  await until(async () => (await b.call('settings.get')).host.hub?.name, 10_000, "the member's join")
  for (const c of [b, t.c]) await expect(c.call('folders.hub', { hub: 'hub' })).rejects.toMatchObject({ kind: 'hub' })
  await expect(b.call('folders.join', { machine: t.macId, name: 'mac', folders: [] })).rejects.toMatchObject({
    kind: 'hub',
  })
  await expect(t.m.call('folders.hub', { hub: '-oProxyCommand=x' })).rejects.toThrow('an ssh alias')
  await t.m.call('hub.join', { hub: 'other', epoch: 5, key: 'ssh-ed25519 AAAAtest duckdock-hub' })
  await until(() => t.hub.folders.reach(t.macId)?.up === false, 10_000, 'the Mac to leave')
}, 60_000)

// The bridge is a child of this process, which is the hostd: as an agent, its shell or a script.
test('a hostd refuses the folder methods to its own children, and starts nothing for a folder that is not open', async () => {
  const home = await temp(),
    s = await start(home),
    c = await client(s.path),
    { id: machine } = await c.call<LibraryState>('library.state')
  const calls = {
    'folders.pipe': { machine, group: GROUP, folder: 'src', opening: 'x' },
    'folders.join': { machine, name: 'mac', folders: [] },
    'folders.dial': { machine, n: 'x' },
    'folders.hub': { hub: 'hub' },
    'folders.allow': { group: GROUP, folder: 'src', path: '~/src' },
    'folders.allowed': {},
    'folders.hosts': { hosts: [] },
    'folders.status': {},
  }
  const p = Bun.spawn([process.execPath, MAIN, 'hostd', '--bridge'], {
    env: { ...process.env, DUCKDOCK_HOME: home },
    stdin: 'pipe',
    stdout: 'pipe',
  })
  Object.entries(calls).forEach(([method, params], i) =>
    p.stdin.write(`${JSON.stringify({ id: i, method, params })}\n`),
  )
  void p.stdin.flush()
  let said = ''
  const reader = p.stdout.getReader()
  const refused = () => said.match(/is the human's: refused to a process/g)?.length ?? 0
  while (refused() < Object.keys(calls).length) said += new TextDecoder().decode((await reader.read()).value)
  p.kill()
  await expect(c.call('folders.pipe', calls['folders.pipe'])).rejects.toThrow('is not open on this machine')
}, 30_000)
