// A hub's move and its cleanup on real hostds (client/hub.ts moveHub, kit-sync.ts, hostd/kit-library.ts): the vault is
// whole in at least one place at each step, and in one alone at the end.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import { moveHub } from '../client/hub.ts'
import { freshAsk, kitSource } from '../client/kit-look.ts'
import { kitSyncClient, moveLibrary, type Stuck, stuckLibrary, unfreeze, wipeOld } from '../client/kit-sync.ts'
import type { ClientUpdate, HostState } from '../client/types.ts'
import { HostError, type Method, type Params, type Result } from '../protocol.ts'
import { setEnv } from '../test-hostd.ts'
import { cleanup, client, start, temp, until } from './hostd-harness.ts'
import { dropHubKeys } from './hub-member.ts'

const was: Record<string, string | undefined> = {}
beforeEach(async () => {
  for (const k of ['HOME', 'DUCKDOCK_SSH']) was[k] = process.env[k]
  process.env.HOME = await temp() // a test's own: no real ~/.ssh or agent dir
  process.env.DUCKDOCK_SSH = 'false' // no ssh: no host resolves as a member
})
const stops: (() => void)[] = []
afterEach(async () => {
  for (const f of stops.splice(0)) f()
  await cleanup()
  for (const [k, v] of Object.entries(was)) setEnv(k, v)
})

type Call = <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>>
const able = async (ms: string[]) => ms.map((name) => ({ name, ok: true as const }))

const on = { hub: '', off: new Set<string>() } // the hub and the hosts off line, as every client sees them
// Hosts, each a real hostd.
async function world(...names: string[]) {
  Object.assign(on, { hub: '', off: new Set<string>() })
  const at: Record<string, { home: string; c: Awaited<ReturnType<typeof client>> }> = {}
  for (const n of names) {
    const home = await temp()
    at[n] = { home, c: await client((await start(home)).path) }
  }
  return at
}
// A client of them. own: the host its "local" is.
function dockOf(at: Awaited<ReturnType<typeof world>>, own = 'local') {
  const names = Object.keys(at).filter((n) => n === own || !n.startsWith('local')),
    real = (h: string) => (h === 'local' ? own : h),
    alias = (n: string) => (n === own ? 'local' : n)
  const cut = { fail: (_host: string, _method: string, _p: unknown): boolean => false }
  const call: Call = async (h, m, p) => {
    if (on.off.has(real(h))) throw new HostError('disconnected', 'disconnected')
    if (cut.fail(h, m, p)) throw new Error(`${m} cut`)
    return at[real(h)]!.c.call(m, p as never)
  }
  const hosts = () =>
    names.map((n) => ({
      name: alias(n),
      connected: !on.off.has(n),
      projects: [],
      workspaces: [],
      sessions: [],
      ...(on.hub === n && { hub: ['member'] }),
    })) as unknown as HostState[]
  // The client's move; its own error (no ssh: no member set up) is not the library's.
  const move = async (hub: string | null, own = false) => {
    await moveHub(call, hosts(), hub, own, able).catch((e: Error) => {
      if (!e.message.startsWith('hub members not set up')) throw e
    })
    on.hub = hub === null ? '' : real(hub)
  }
  // A client's kitSyncClient, told of the hosts as they are.
  const sync = () => {
    const fns = new Set<(u: ClientUpdate) => void>()
    const s = kitSyncClient({
      client: { hosts, call, on: (f: (u: ClientUpdate) => void) => (fns.add(f), () => fns.delete(f)) } as never,
      log: () => {},
    })
    stops.push(s.stop)
    return () => fns.forEach((f) => f({ type: 'hosts' } as ClientUpdate))
  }
  const put = (h: string, name: string, value = `${name}-value`) =>
    call(h, 'vault.set', { kind: 'secret', name, value })
  const kept = (h: string) => {
    const f = join(at[real(h)]!.home, 'vault/secrets.json')
    return existsSync(f) ? Object.keys(JSON.parse(readFileSync(f, 'utf8'))).toSorted() : []
  }
  const bare = (h: string) => readdirSync(join(at[real(h)]!.home, 'vault'), { recursive: true }).join() === 'files'
  const lib = (h: string) => at[real(h)]!.c.call<Result<'kit.list'>>('kit.list', { groups: true })
  const up = () =>
    hosts()
      .filter((h) => h.connected)
      .map((h) => h.name)
  // The banner's Stop the move on the source as this client sees it.
  const scan = () => stuckLibrary(call, up(), kitSource(hosts()) ?? '', 'local')
  const stuck = async () => (await scan()).stuck
  const stop = async (x?: Stuck | null) => {
    const s = x ?? (await stuck())
    if (!s) throw new Error('no move to stop')
    await unfreeze(call, up(), kitSource(hosts())!, s)
  }
  const wait = async (to: string, from: string, move = 'M') =>
    call(to, 'kit.pending', { from, id: (await call(from, 'library.state', {})).id, move })
  // Start again's confirm as the Kits page shows it; go: confirmed
  const asks = async (h: string) => {
    const { seen } = freshAsk(await lib(h), h, h)
    return () => call(h, 'kit.pending', { from: null, seen })
  }
  const fresh = async (h: string) => (await asks(h))()
  // from's snapshot, and a landing of it on a host later
  const snapshot = async (from: string) => {
    const s = await call(from, 'library.export', { self: (await lib(from)).id })
    const { data } = await call(from, 'blob.read', { token: s.token, offset: 0 })
    return async (h: string) => {
      const { token } = await call(h, 'blob.write', { offset: 0, data })
      return at[real(h)]!.c.call('library.import', { token })
    }
  }
  return { at, asks, fresh, snapshot, scan, on, cut, call, move, sync, put, kept, bare, lib, hosts, stuck, stop, wait }
}
const dock = async (...names: string[]) => dockOf(await world(...names))
// The connection lost at hub.set: it may be set.
const lostSet =
  (call: Call): Call =>
  (h, m, p) =>
    m === 'hub.set' ? Promise.reject(new HostError('disconnected', 'lost')) : call(h, m, p)

test('a copy cut half way: the old source keeps all and takes no edit, and the next client finishes the move', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  await d.call('local', 'vault.set', { kind: 'file', name: '~/.netrc', value: 'bg==' })
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  expect(await d.lib('a')).toMatchObject({ pending: 'local' })
  expect(await d.lib('local')).toMatchObject({ pending: 'a', frozen: true })
  expect(d.kept('local')).toEqual(['TOK'])
  await expect(d.put('local', 'LATE')).rejects.toThrow('moves to a')
  await expect(d.put('a', 'LATE')).rejects.toThrow('waits for its copy from local')
  await expect(d.move(null)).rejects.toThrow('still waits for its copy from local') // an empty vault would move on
  d.cut.fail = () => false
  d.sync()()
  await until(async () => !(await d.lib('a')).wipe && d.bare('local') && !(await d.lib('a')).pending)
  expect(d.kept('a')).toEqual(['TOK'])
  expect((await d.call('a', 'vault.list', { groups: true })).entries.map((e) => e.name)).toEqual(['TOK', '~/.netrc'])
  // wiped, it stays marked: no empty source, and no empty list that would take the secrets off the hosts
  expect(await d.lib('local')).toMatchObject({ pending: 'a', frozen: true, wiped: true })
  await expect(d.call('local', 'vault.list', { groups: true })).rejects.toThrow('the vault moved to a')
  // and back: the same rule, hub to Mac
  await d.put('a', 'NEW')
  await d.move(null)
  expect(d.kept('local')).toEqual(['NEW', 'TOK'])
  expect(d.bare('a')).toBe(true)
  expect(await d.lib('local')).not.toHaveProperty('pending')
})

test('an old source off line is frozen, copied and wiped once it is back; till then the new one takes nothing', async () => {
  const d = await dock('local', 'a', 'b')
  d.on.hub = 'a'
  await d.put('a', 'TOK')
  d.on.off.add('a')
  await d.move('b').catch(() => {}) // a is named as still a hub
  d.on.hub = 'b'
  expect(await d.lib('b')).toMatchObject({ pending: 'a' })
  const tell = d.sync()
  tell()
  await expect(d.call('b', 'library.export', { self: (await d.lib('b')).id })).rejects.toThrow('not frozen') // an empty one
  d.on.off.delete('a')
  expect(d.kept('a')).toEqual(['TOK'])
  tell()
  await until(() => d.kept('b').join() === 'TOK' && d.bare('a'))
})

test('a wipe that failed is listed on the source, moves on with it, and never wipes the source itself', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (h, m) => h === 'local' && m === 'library.wipe'
  await d.move('a')
  const wipes = async (h: string) => (await d.lib(h)).wipe?.map((w) => w.host)
  expect(await wipes('a')).toEqual(['local'])
  await d.move('b')
  expect(await wipes('b')).toEqual(['local'])
  expect([d.kept('local'), d.bare('a'), d.kept('b')]).toEqual([['TOK'], true, ['TOK']])
  const tell = d.sync()
  tell()
  d.cut.fail = () => false
  d.on.off.add('local')
  tell()
  d.on.off.delete('local')
  tell() // local connects
  await until(async () => d.bare('local') && !(await d.lib('b')).wipe)
  // b listed by a source it then becomes again: it leaves the list, and no wipe is taken there
  d.cut.fail = (h, m) => h === 'b' && m === 'library.wipe'
  await d.move('a')
  expect(await wipes('a')).toEqual(['b'])
  await expect(d.move('b')).rejects.toThrow('library.wipe cut') // its old values first
  d.cut.fail = () => false
  await d.move('b')
  expect(await d.lib('b')).not.toHaveProperty('wipe')
  // wiped, its entry not cleared (a lost call), and its source off line at the move back
  d.cut.fail = (_, m) => m === 'library.wiped'
  await d.move('a')
  expect([await wipes('a'), d.bare('b')]).toEqual([['b'], true])
  d.cut.fail = () => false
  d.on.off.add('a')
  await d.move('b').catch(() => {}) // a is named as still a hub
  d.on.hub = 'b'
  tell()
  d.on.off.delete('a')
  d.cut.fail = (h, m) => h === 'a' && m === 'library.wipe'
  tell()
  await until(async () => !(await d.lib('b')).pending)
  expect(await wipes('b')).toEqual(['a'])
  await expect(
    d.call('b', 'library.wipe', { self: (await d.lib('b')).id, move: (await d.lib('a')).move! }),
  ).rejects.toThrow('its vault stays')
  expect(d.kept('b')).toEqual(['TOK'])
})

test("a second client's late copy, a wiped library's and one the wrong way round are refused", async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  const id = { local: (await d.lib('local')).id, a: (await d.lib('a')).id }
  await d.wait('a', 'local')
  const freeze = { from: 'a', id: id.a, move: 'M', self: id.local, op: 'freeze' } as const
  await expect(d.call('a', 'kit.pending', { ...freeze, from: 'local', id: id.local, self: id.a })).rejects.toThrow(
    'no source', // it waits, it holds nothing
  )
  await d.call('local', 'kit.pending', freeze)
  // the second client's snapshot is taken before the first one's copy lands, and arrives after it
  const land = await d.snapshot('local')
  await expect(land('local')).rejects.toThrow('does not wait')
  await d.wait('b', 'local', 'other').then(() => expect(land('b')).rejects.toThrow('does not wait')) // frozen for a, not for b
  await moveLibrary(d.call, 'local', 'a')
  await d.put('a', 'AFTER')
  await expect(land('a')).rejects.toThrow('does not wait')
  expect(d.kept('a')).toEqual(['AFTER', 'TOK'])
  await expect(d.call('local', 'library.export', { self: id.local })).rejects.toThrow('the vault moved to a')
  // another move under way: its mark is not taken over, whoever asks
  await d.call('a', 'kit.pending', { from: 'b', id: (await d.lib('b')).id, move: 'N', self: id.a, op: 'freeze' })
  for (const from of ['local', 'b']) await expect(d.wait('a', from, 'L')).rejects.toThrow('may hold the only copy')
})

test('two Macs, each with its own "local": the other one neither brings its library nor wipes its own', async () => {
  const at = await world('local1', 'local2', 'a', 'b'),
    one = dockOf(at, 'local1'),
    two = dockOf(at, 'local2')
  await one.put('local', 'ONE')
  await two.put('local', 'TWO')
  // Mac1's move is cut before its copy; Mac2 sees a wait for "local"
  one.cut.fail = (_, m) => m === 'library.import' || m === 'library.wipe'
  await one.move('a')
  await moveLibrary(two.call, 'local', 'a') // what its kit-sync runs
  expect(await two.lib('a')).toMatchObject({ pending: 'local' })
  expect((await two.lib('local')).frozen).toBeUndefined()
  // the copy landed, the wipe did not: "local" on a's list is Mac1's
  one.cut.fail = (_, m) => m === 'library.wipe'
  await moveLibrary(one.call, 'local', 'a').catch(() => {})
  const w = (await two.lib('a')).wipe!
  await wipeOld(two.call, 'a', w[0]!)
  await expect(
    two.call('local', 'library.wipe', { self: (await two.lib('local')).id, move: w[0]!.move }),
  ).rejects.toThrow('its vault stays')
  expect([one.kept('local'), two.kept('local'), two.kept('a')]).toEqual([['ONE'], ['TWO'], ['ONE']])
  expect((await two.lib('a')).wipe).toEqual(w)
  // the second Mac stops the hub: both hold their own, nothing changes till it chooses
  one.cut.fail = () => false
  await moveLibrary(one.call, 'local', 'a')
  await expect(two.move(null)).rejects.toMatchObject({ kind: 'choose' })
  expect([two.kept('local'), two.kept('a'), one.bare('local')]).toEqual([['TWO'], ['ONE'], true])
  expect([(await two.lib('a')).frozen, (await two.lib('local')).pending]).toEqual([undefined, undefined])
  expect((await two.scan()).other).toBe('local')
  await two.fresh('local')
  await two.move(null)
  expect([two.kept('local'), two.bare('a')]).toEqual([['ONE'], true])
})

test('two Macs: the other one, on line while the hub is being set, finds the source frozen already', async () => {
  const at = await world('local1', 'local2', 'a', 'b'),
    one = dockOf(at, 'local1'),
    two = dockOf(at, 'local2')
  await one.put('local', 'ONE')
  await two.put('local', 'TWO')
  let seen: unknown
  const call: Call = async (h, m, p) => {
    const r = await one.call(h, m, p)
    if (h === 'a' && m === 'hub.set') {
      on.hub = 'local2' // announced: Mac2 acts first
      seen = [(await one.lib('local')).frozen, (await two.lib('a')).pendingId === (await one.lib('local')).id]
      await moveLibrary(two.call, 'local', 'a')
      on.hub = ''
    }
    return r
  }
  await moveHub(call, one.hosts(), 'a', false, able).catch(() => {})
  expect(seen).toEqual([true, true])
  expect([two.kept('a'), two.kept('local'), one.bare('local')]).toEqual([['ONE'], ['TWO'], true])
})

// Folders alone are kept too: the move asks which library to keep, and Start again takes them out, with the groups left.
// A copy with no groups.json (an older source's) lands on a wiped library without its old folders. Each library keeps
// its id through it all: a folder's own names a machine by it.
test('a library with folders alone refuses a copy till Start again; a copy with no groups leaves no old folders', async () => {
  const d = await dock('local', 'a', 'b')
  const groups = async (h: string) => Object.values((await d.call(h, 'group.list', {})).groups)
  const ids = async () => [(await d.lib('local')).id, (await d.lib('a')).id]
  const was = await ids()
  const folders = { notes: { path: '~/notes' } }
  await d.put('local', 'TOK')
  await d.call('a', 'group.put', { name: 'gpu', env: { A: '1' }, folders })
  await expect(d.move('a')).rejects.toMatchObject({ kind: 'choose' })
  await d.fresh('a')
  expect((await groups('a')).map((g) => [g.name, g.env, g.folders])).toEqual([
    ['Main', {}, undefined],
    ['gpu', { A: '1' }, undefined],
  ])
  await d.call('local', 'group.put', { name: 'work', folders })
  await d.move('a')
  expect([d.kept('a'), (await groups('a')).find((g) => g.name === 'work')?.folders]).toEqual([['TOK'], folders])
  // back, from a source that has no groups.json: local still has its old one
  rmSync(join(d.at.a!.home, 'kits/groups.json'))
  await d.move(null)
  expect((await groups('local')).map((g) => [g.name, g.folders])).toEqual([
    ['Main', undefined],
    ['work', undefined],
  ])
  expect(await ids()).toEqual(was)
})

// before 0.11.0: a hostd reports no format, and a client sends none. The old side is this hostd seen through one.
test('a library with folders moves neither to a 0.10 hostd nor through a 0.10 client; one without them does', async () => {
  const d = await dock('local', 'a', 'b')
  const asked: string[] = []
  const old =
    (host: string | null): Call =>
    async (h, m, p) => {
      asked.push(m)
      const { format: _, ...sent } = p as { format?: number }
      const r = await d.call(h, m, (host ? p : sent) as never)
      if (m === 'library.state' && h === host) delete (r as { format?: number }).format
      return r
    }
  const move = (call: Call) =>
    moveHub(call, d.hosts(), 'a', false, able).catch((e: Error) => {
      if (!e.message.startsWith('hub members not set up')) throw e
    })
  const marks = async () => [(await d.lib('local')).frozen, (await d.lib('a')).pending]
  const { main } = await d.call('local', 'group.list', {})
  await d.put('local', 'TOK')
  await d.call('local', 'group.put', { id: main, folders: { notes: { path: '~/notes' } } })
  await expect(move(old('a'))).rejects.toMatchObject({ kind: 'refused' })
  expect(new Set(asked)).toEqual(new Set(['library.state'])) // nothing changed
  await expect(move(old(null))).rejects.toMatchObject({ kind: 'refused' })
  expect(await marks()).toEqual([undefined, undefined])
  await d.call('local', 'group.put', { id: main, folders: { notes: null } })
  await move(old('a'))
  expect([d.kept('a'), d.bare('local')]).toEqual([['TOK'], true])
})

test('a hub set while the source with folders was off line: the copy waits for its update, the source is not frozen', async () => {
  const d = await dock('local', 'a', 'b')
  await d.move('a')
  const { id } = await d.call('a', 'group.put', { name: 'gpu', folders: { notes: { path: '~/notes' } } })
  on.off.add('a')
  await d.move('b')
  on.off.clear()
  const old: Call = async (h, m, p) => {
    const r = await d.call(h, m, p)
    if (m === 'library.state' && h === 'b') delete (r as { format?: number }).format
    return r
  }
  await expect(moveLibrary(old, 'a', 'b')).rejects.toMatchObject({ kind: 'refused' })
  expect((await d.lib('a')).frozen).toBeUndefined()
  await moveLibrary(d.call, 'a', 'b') // updated
  expect((await d.call('b', 'group.list', {})).groups[id]?.folders).toEqual({ notes: { path: '~/notes' } })
})

test("an old source off line is bound on first sight; this computer's library, never by its name", async () => {
  const d = await dock('local', 'a', 'b')
  await expect(d.call('a', 'kit.pending', { from: 'local' })).rejects.toThrow('its library id is needed')
  await d.call('a', 'kit.pending', { from: 'unknown' })
  await moveLibrary(d.call, 'b', 'a') // no move: nothing lands
  expect(await d.lib('a')).toMatchObject({ pending: 'unknown' })
  await d.call('a', 'kit.pending', { from: 'b', move: 'M' }) // replaces unknown
  await moveLibrary(d.call, 'b', 'a')
  expect(await d.lib('a')).not.toHaveProperty('pending')
})

test('another kits.dir on a frozen target loses no mark: the move back does not overwrite it', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  for (const h of ['local', 'a']) await d.call(h, 'settings.setHost', { patch: { kits: { dir: await temp() } } })
  expect(await d.lib('a')).toMatchObject({ pending: 'local' })
  await expect(d.move(null)).rejects.toThrow('still waits')
  await expect(d.wait('local', 'a')).rejects.toThrow('may hold the only copy')
  expect(d.kept('local')).toEqual(['TOK'])
  // kits in the folder it was set to: no copy lands over them, Start again there lets it
  d.cut.fail = () => false
  const dir = (await d.lib('a')).dir
  writeFileSync(join(dir, 'mine.ddkit'), 'a kit')
  await expect(moveLibrary(d.call, 'local', 'a')).rejects.toMatchObject({ kind: 'choose' })
  expect([existsSync(join(dir, 'mine.ddkit')), d.kept('local')]).toEqual([true, ['TOK']])
  await d.fresh('a')
  await d.stop()
  await d.move(null)
  await d.move('a')
  expect([d.kept('a'), d.bare('local')]).toEqual([['TOK'], true])
})

test('Start again on the target, then stop hub: the frozen source is not overwritten, and can be opened again', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  await expect(d.fresh('local')).rejects.toThrow('cannot start again')
  await d.fresh('a')
  d.cut.fail = () => false
  await expect(d.move(null)).rejects.toThrow('may hold the only copy')
  expect(d.kept('local')).toEqual(['TOK'])
  expect(await d.stuck()).toMatchObject({ host: 'local', to: 'a', dead: false })
  await d.stop()
  // B1: the empty hub neither overwrites this one nor makes it wait
  await d.move(null)
  await d.put('local', 'MORE')
  expect(d.kept('local')).toEqual(['MORE', 'TOK'])
  expect(await d.lib('a')).not.toHaveProperty('pending')
})

test('a target stopped while it was dead stays stopped once it is back, and an off line one holds up no way out', async () => {
  for (const back of [true, false]) {
    const d = await dock('local', 'a', 'b')
    await d.put('local', 'TOK')
    d.cut.fail = (_, m) => m === 'library.import'
    await d.move('a')
    d.cut.fail = () => false
    d.on.off.add('a')
    await d.stop()
    await d.put('local', 'MORE')
    d.on.off.delete('a')
    if (back) {
      d.sync()()
      await until(async () => !(await d.lib('a')).move) // no copy goes on
      await d.move(null)
    } else {
      d.on.off.add('a')
      const { call } = d
      const did: string[] = []
      const seen: Call = (h, m, p) => (did.push(m), call(h, m, p))
      const ask = moveHub(seen, d.hosts(), null, false, able)
      await expect(ask).rejects.toMatchObject({ kind: 'choose', host: 'a' }) // asked first
      expect(new Set(did)).toEqual(new Set(['library.state'])) // nothing changed
      await expect(d.move(null, true)).rejects.toThrow('still a hub: a')
      d.on.hub = ''
      d.on.off.delete('a')
    }
    expect(d.kept('local')).toEqual(['MORE', 'TOK'])
    expect(await d.lib('local')).not.toHaveProperty('pending')
    await d.put('local', 'LAST')
    await d.move('a') // and it takes a new move
    expect([d.kept('a'), d.bare('local')]).toEqual([['LAST', 'MORE', 'TOK'], true])
  }
})

test('a copy landed on a target taken for dead: two libraries, and Start again on either is the way out', async () => {
  for (const erased of ['local', 'a']) {
    const d = await dock('local', 'a', 'b')
    await d.put('local', 'TOK')
    d.cut.fail = (_, m) => m === 'library.wipe'
    await d.move('a')
    d.cut.fail = () => false
    d.on.off.add('a')
    await d.stop()
    await d.put('local', 'MORE')
    d.on.off.delete('a')
    await expect(d.move(null)).rejects.toMatchObject({ kind: 'choose' })
    await expect(d.move(null)).rejects.toThrow('both a and local')
    expect([d.kept('local'), d.kept('a'), (await d.scan()).other]).toEqual([['MORE', 'TOK'], ['TOK'], 'local'])
    d.sync()() // nor does the wipe list erase what went live again
    await d.fresh(erased)
    await d.move(null)
    expect(d.kept('local')).toEqual(erased === 'a' ? ['MORE', 'TOK'] : ['TOK'])
    await d.put('local', 'LAST')
    await d.move('a')
    expect(d.kept('a')).toContain('LAST')
  }
})

test("a stopped move's late snapshot is no later move's: the edits between are not wiped", async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  const late = await d.snapshot('local')
  await d.stop()
  await d.move(null)
  await d.put('local', 'BETWEEN')
  await d.move('a')
  const self = (await d.lib('local')).id
  await expect(
    d.call('a', 'kit.pending', { from: 'local', id: self, move: 'old', op: 'cancel' }), // nor is its late stop
  ).rejects.toMatchObject({ kind: 'stale' })
  await expect(late('a')).rejects.toThrow('does not wait')
  await expect(d.call('local', 'library.wipe', { self, move: 'old' })).rejects.toThrow('its vault stays')
  d.cut.fail = () => false
  d.sync()()
  await until(() => d.bare('local'))
  expect(d.kept('a')).toEqual(['BETWEEN', 'TOK'])
})

test("a landed copy's lost reply: the retry does nothing new, and the source is wiped", async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  let again = async (_: string): Promise<unknown> => null
  const lost: Call = async (h, m, p) => {
    if (m === 'library.import') again = await d.snapshot('local')
    const r = await d.call(h, m, p)
    if (m === 'library.import') throw new HostError('disconnected', 'lost')
    return r
  }
  await moveHub(lost, d.hosts(), 'a', false, able).catch(() => {})
  d.on.hub = 'a'
  expect([d.kept('a'), d.kept('local')]).toEqual([['TOK'], ['TOK']])
  await d.put('a', 'AFTER')
  await again('a')
  await d.move('a')
  d.sync()()
  await until(() => d.bare('local'))
  expect(d.kept('a')).toEqual(['AFTER', 'TOK'])
})

test('Start again confirmed after the copy landed under its open dialog erases nothing', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  const go = await d.asks('a')
  d.cut.fail = () => false
  await moveLibrary(d.call, 'local', 'a')
  await expect(go()).rejects.toMatchObject({ kind: 'stale' })
  expect([d.kept('a'), d.bare('local')]).toEqual([['TOK'], true])
  await d.fresh('a') // looked again
  expect(d.kept('a')).toEqual([])
})

test('a copy over a wiped library keeps the kits put there by hand, out of its folder', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  await d.move('a')
  const { home } = d.at.local!
  mkdirSync(join(home, 'kits'), { recursive: true })
  writeFileSync(join(home, 'kits/mine.ddkit'), 'by hand')
  await d.move(null)
  expect(d.kept('local')).toEqual(['TOK'])
  expect(existsSync(join(home, 'kits/mine.ddkit'))).toBe(false)
  const kept = readdirSync(join(home, 'replaced'))
  expect(kept).toHaveLength(1)
  expect(readFileSync(join(home, 'replaced', kept[0]!), 'utf8')).toBe('by hand')
})

test('a client that died between the two marks blocks no later move; one after both, its own move goes on', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  await d.wait('a', 'local', 'cut') // the client died here
  await d.move('b')
  expect([d.kept('b'), d.bare('local')]).toEqual([['TOK'], true])
  await d.move('a')
  expect([d.kept('a'), d.bare('b')]).toEqual([['TOK'], true])
  // it died after both, before the hub was set: that move alone goes on
  await expect(moveHub(lostSet(d.call), d.hosts(), 'b', false, able)).rejects.toThrow('lost')
  await expect(d.move(null)).rejects.toThrow('still moves from a to b')
  await d.move('b')
  expect([d.kept('b'), d.bare('a')]).toEqual([['TOK'], true])
})

test('a copy cut on the target mid write: its half is written over by the retry', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  const { home } = d.at.a!
  mkdirSync(join(home, 'kits/kits.json'), { recursive: true }) // the last file cannot be written
  writeFileSync(join(home, 'kits/kits.json/x'), '')
  await d.move('a')
  expect([d.kept('a'), d.kept('local')]).toEqual([['TOK'], ['TOK']])
  rmSync(join(home, 'kits/kits.json'), { recursive: true })
  d.sync()()
  await until(() => d.bare('local'))
  expect(d.kept('a')).toEqual(['TOK'])
  await d.put('a', 'MORE')
})

test('a copy that never lands: the move is stopped, a late copy is refused, and the hub goes back', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  const land = await d.snapshot('local')
  await d.stop()
  d.cut.fail = () => false
  await expect(land('a')).rejects.toThrow('does not wait')
  expect(await d.lib('a')).toMatchObject({ pending: 'local' }) // no empty source meanwhile
  expect(await d.lib('a')).not.toHaveProperty('move')
  await moveLibrary(d.call, 'local', 'a') // nothing retried
  await d.move(null)
  await d.put('local', 'MORE')
  expect(d.kept('local')).toEqual(['MORE', 'TOK'])
  // and again: the stopped target takes a new move
  await d.move('a')
  expect([d.kept('a'), d.bare('local')]).toEqual([['MORE', 'TOK'], true])
})

test('a target dead for good: the source is opened again only as confirmed', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  d.on.off.add('a')
  expect(await d.stuck()).toMatchObject({ dead: true }) // S3: the dead hub is still known
  d.on.hub = '' // no host names it now
  const x = (await d.stuck())!
  expect(x).toMatchObject({ host: 'local', to: 'a', dead: true })
  await expect(d.stop({ ...x, dead: false })).rejects.toMatchObject({ kind: 'stale' })
  await d.stop(x)
  await d.put('local', 'MORE')
  d.on.off.delete('a')
  d.cut.fail = () => false
  await d.move('b')
  expect(d.kept('b')).toEqual(['MORE', 'TOK'])
})

test('a chain whose middle host is dead: the first source is opened again and takes the hub back', async () => {
  const d = await dock('local', 'a', 'b', 'c')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.import'
  await d.move('a')
  d.on.off.add('a')
  await d.move('b').catch(() => {}) // a off line: b waits for a
  d.on.hub = 'b'
  d.cut.fail = () => false
  expect(await d.lib('b')).toMatchObject({ pending: 'a' })
  const x = await d.stuck()
  expect(x).toMatchObject({ host: 'local', to: 'a', dead: true })
  await d.stop(x)
  await d.move(null)
  await d.put('local', 'MORE')
  expect(d.kept('local')).toEqual(['MORE', 'TOK'])
})

test('a lost library.wiped does not stop the way back', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'library.wiped'
  await d.move('a')
  expect(d.bare('local')).toBe(true)
  // stop hub with a off line: local waits for a, and a still lists it once back
  d.on.off.add('a')
  await d.move(null).catch(() => {})
  expect(await d.lib('local')).toMatchObject({ pending: 'a', wiped: true })
  d.on.off.delete('a')
  d.cut.fail = () => false
  d.on.hub = 'a'
  await d.move(null)
  expect([d.kept('local'), d.bare('a')]).toEqual([['TOK'], true])
})

test('a hub that is gone for good leaves a way to a new library', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  await d.move('a')
  d.on.off.add('a')
  d.on.hub = ''
  await expect(d.fresh('local')).rejects.toThrow('cannot start again') // empty, it would strip hosts
  await d.move(null) // unhub: it waits for a, and may start again
  await d.fresh('local')
  await d.put('local', 'NEW')
  expect(d.kept('local')).toEqual(['NEW'])
})

test('one machine under two names is neither copied nor wiped onto itself', async () => {
  const at = await world('local', 'a', 'b')
  at.mac = at.local!
  const d = dockOf(at)
  await d.call('mac', 'kit.pending', { from: 'mac', move: 'M' }) // off line, bound by its name alone
  await moveLibrary(d.call, 'mac', 'local')
  await d.put('local', 'TOK')
  await d.move('mac')
  expect(d.kept('local')).toEqual(['TOK'])
  expect(await d.lib('local')).not.toHaveProperty('pending')
})

test('a new hub that cannot be set up: both sides are as they were; a lost connection leaves the marks', async () => {
  const d = await dock('local', 'a', 'b')
  await d.put('local', 'TOK')
  d.cut.fail = (_, m) => m === 'hub.set'
  await expect(d.move('a')).rejects.toThrow('hub.set cut')
  await d.put('local', 'MORE')
  await d.put('a', 'MORE')
  expect([d.kept('local'), d.kept('a')]).toEqual([['MORE', 'TOK'], ['MORE']])
  await expect(d.move('a')).rejects.toMatchObject({ kind: 'choose' }) // both hold now
  await d.fresh('a')
  // it may be set: its library must not look live
  await expect(moveHub(lostSet(d.call), d.hosts(), 'a', false, able)).rejects.toThrow('lost')
  expect(await d.lib('a')).toMatchObject({ pending: 'local' })
  expect(await d.lib('local')).toMatchObject({ frozen: true })
  await d.stop()
  await d.fresh('a')
  await d.put('a', 'MORE')
  await expect(moveHub(d.call, [{ name: 'x', member: { name: 'h', epoch: 1 } }], null, false, able)).rejects.toThrow(
    'out of view',
  )
  // the old hub that cannot be let go stays the source: nothing moved off it
  d.on.hub = 'a'
  await d.fresh('local')
  await expect(moveHub(d.call, d.hosts(), null, false, able)).rejects.toThrow('still a hub: a')
  await d.put('a', 'LAST')
  await d.put('local', 'LAST')
})

// authorized_keys
const key = (k: string) => `ssh-ed25519 AAAA${k} duckdock-hub`
const line = (k: string) => `restrict,command="~/.duckdock/bin/duckdock hostd --bridge" ${key(k)}`
const FOREIGN = [
  'ssh-ed25519 AAAAmine me@laptop',
  `# ${line('old')}`,
  key('old'), // no forced command: not of our setup
  'restrict,command="/bin/backup" ssh-ed25519 AAAAold duckdock-hub',
  'restrict,command="~/.duckdock/bin/duckdock hostd --bridge" ssh-ed25519 AAAAold other',
  'caf\xe9 \xff\r',
  '',
]

test("a member's join and leave take the other hubs' lines out of its own user's authorized_keys", async () => {
  const user = process.env.HOME!,
    ssh = join(user, '.ssh'),
    file = join(ssh, 'authorized_keys')
  mkdirSync(ssh, { mode: 0o700 })
  const write = (...k: string[]) => writeFileSync(file, [...FOREIGN, ...k.map(line), ''].join('\n'), 'latin1')
  const has = (...k: string[]) => expect(readFileSync(file, 'latin1')).toBe([...FOREIGN, ...k.map(line), ''].join('\n'))
  write('a', 'old')
  chmodSync(file, 0o640)
  const c = await client((await start(join(user, '.duckdock'))).path)
  await c.call('hub.join', { hub: 'a', epoch: 1, key: key('a') })
  has('a')
  expect(statSync(file).mode & 0o777).toBe(0o640)
  expect(readdirSync(ssh)).toEqual(['authorized_keys'])
  // the next hub's line is there before its join: neither a's rejoin nor its leave takes it
  write('a', 'b')
  await c.call('hub.join', { hub: 'a', epoch: 1, key: key('a') })
  has('a', 'b')
  await c.call('hub.leave', { hub: 'a', epoch: 2, key: key('a') })
  has('b')
  write('a', 'b')
  await c.call('hub.join', { hub: 'b', epoch: 2, key: key('b') })
  has('b')
  // not taken: an old hub's
  await expect(c.call('hub.join', { hub: 'a', epoch: 1, key: key('a') })).rejects.toMatchObject({ kind: 'hub' })
  await c.call('hub.leave', { hub: 'a', epoch: 1, key: key('b') })
  has('b')
  // it becomes the hub itself: it joins nobody, so no hub's line stays, nor is b its hub
  write('b', 'old')
  await c.call('hub.set', {
    members: [{ block: 'Host m9\n  HostName m9.example', known: 'm9.example ssh-ed25519 AAAA' }],
    epoch: 3,
  })
  has()
  expect((await c.call<any>('settings.get')).host.hub).toEqual({ epoch: 3 })
  // already a hub: a move on to b that one member could not follow sets it again, and keeps b's line
  write('b')
  await c.call('hub.set', {
    members: [{ block: 'Host m9\n  HostName m9.example', known: 'm9.example ssh-ed25519 AAAA' }],
    epoch: 4,
  })
  has('b')
  // another hostd of the user (a test's home) leaves the file alone
  const other = await client((await start(await temp())).path)
  await other.call('hub.join', { hub: 'x', epoch: 1, key: key('x') })
  has('b')
  // a link is left alone
  const real = join(user, 'real')
  mkdirSync(join(user, 'linked'))
  writeFileSync(real, line('a') + '\n')
  symlinkSync(real, join(user, 'linked/authorized_keys'))
  const log: string[] = []
  dropHubKeys(
    join(user, 'linked'),
    () => true,
    (s) => log.push(s),
  )
  expect(readFileSync(real, 'utf8')).toBe(line('a') + '\n')
  expect(log).toHaveLength(1)
})
