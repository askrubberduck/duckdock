// The app's shared state (shared.ts) against real `duckdock serve` processes: a real one on a temp config (state.db
// there, opened here too as a TUI would) and a mock one (a db of its own per run), or a fake serve. Each "page" is a
// fresh copy of shared.ts.
import { afterAll, afterEach, expect, test } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { journal, MAX_TEXT, type Batch, type Op } from '../client/journal.ts'
import { dismiss, live } from '../client/notices.ts'
import { openState } from '../client/state.ts'
import { state, versionOf } from '../client/store.ts'
import { createWsClient, offline } from '../client/ws.ts'
import { startServer } from '../hostd/server.ts'
import { t } from '../i18n/index.ts'
import { more, stopHostd, testHome, until as baseUntil } from '../test-hostd.ts'
import { synced } from '../tui/synced.ts'
import type { Serve } from './shared.ts'

const storage = () => {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    m,
  }
}
const ls = storage()
globalThis.localStorage = ls as unknown as Storage

const MAIN = join(import.meta.dir, '../main.ts')
const home = await testHome('dd-shared-')
const cfg = join(home, 'cfg'),
  dir = join(cfg, 'duckdock')
mkdirSync(dir, { recursive: true })
const hostd = (await startServer(home, () => fake))!
const procs: Bun.Subprocess[] = [],
  clients: ReturnType<typeof createWsClient>[] = []
afterAll(async () => {
  clients.forEach((c) => c.disconnect())
  procs.forEach((p) => p.kill('SIGKILL'))
  await hostd.stop()
  await stopHostd(home)
  await rm(home, { recursive: true, force: true })
})
afterEach(() => (clients.forEach((c) => c.disconnect()), state.seen.clear())) // the store is this process's
const { DUCKDOCK_MOCK: _, ...base } = process.env
const REAL = { ...base, HOME: home, XDG_CONFIG_HOME: cfg, DUCKDOCK_HOME: home }
const MOCK = { ...REAL, DUCKDOCK_MOCK: '1', TMPDIR: home }

async function serve(env: Record<string, string | undefined>) {
  const p = Bun.spawn(['bun', MAIN, 'serve'], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
  procs.push(p)
  const reader = p.stdout.getReader()
  let line = ''
  while (!line.includes('\n')) line += await more(reader, 'serve')
  reader.releaseLock()
  const { port, token } = JSON.parse(line) as { port: number; token: string }
  return { p, url: `ws://127.0.0.1:${port}/?token=${token}`, stop: async () => (p.kill('SIGKILL'), await p.exited) }
}
const until = (cond: () => unknown, ms = 5000) => baseUntil(cond, ms)
// A page load on url: a fresh shared.ts and ws client. apply: stands in for the client's stateApply (to lose a reply).
let pages = 0
type Apply = Serve['stateApply']
async function page(url: string, apply?: (b: Batch, real: Apply) => ReturnType<Apply>) {
  // Imported before the socket: serve sends the snapshot on open, and startShared must be listening by then (as main.tsx).
  const sh: typeof import('./shared.ts') = await import(`./shared.ts?p${++pages}`)
  const c = createWsClient(url)
  clients.push(c)
  const sent: Op[][] = []
  let flying = 0
  const s: Serve = {
    on: c.on,
    connected: c.connected,
    stateApply: (b) => (
      sent.push(b.ops),
      flying++,
      (apply ? apply(b, c.stateApply) : c.stateApply(b)).finally(() => flying--)
    ),
  }
  const seen = await sh.startShared(s, () => {
    throw new Error('reload')
  })
  return { ...sh, c, seen, sent, idle: () => until(() => sent.length && !flying) }
}
const db = () => {
  const s = openState(dir),
    x = s.snapshot()
  s.close()
  return x
}
const lostText = (id: number) => {
  const s = openState(dir),
    x = s.lostText(id)
  s.close()
  return x
}
// A TUI's write: its own journal, straight into state.db.
function tui(...ops: Op[]) {
  const s = openState(dir),
    j = journal()
  ops.forEach(j.push)
  j.ack(s.apply(j.take()!))
  s.close()
}
const drafts = (sent: Op[][]) => sent.flat().flatMap((o) => (o.t === 'draft' ? [[o.text, o.base]] : []))

const real = await serve(REAL)

test("a commit whose reply is lost is sent again on the next connection: the store's draft unchanged", async () => {
  let lose = true
  const p = await page(real.url, async (b, send) => {
    const r = await send(b)
    if (!lose) return r
    lose = false
    p.c.disconnect()
    await until(() => !p.c.connected()) // as ws.ts rejects: once the socket is gone
    throw offline()
  })
  p.setDrafts((m) => new Map(m).set('local/d1', 'app'))
  await until(() => !p.c.connected())
  await p.c.reconnect()
  await until(() => p.sent.length === 2)
  await p.idle()
  expect(drafts(p.sent)).toEqual([
    ['app', 0],
    ['app', 0],
  ])
  expect(db().drafts['local/d1']).toEqual({ text: 'app', rev: 1 })
  expect(db().lost.filter((x) => x.key === 'local/d1')).toEqual([])
  expect(p.drafts().get('local/d1')).toBe('app')
  p.c.disconnect()
})

test("F10: app commit, reply lost, a TUI write (rev 3), reconnect, typing before the resend's reply: the TUI's text in lost, never gone", async () => {
  tui({ t: 'draft', key: 'local/f10', text: 'orig', base: 0 })
  let n = 0
  const held = Promise.withResolvers<void>()
  const p = await page(real.url, async (b, send) => {
    if (++n === 2) await held.promise // the resend, answered after the typing
    const r = await send(b)
    if (n > 1) return r
    tui({ t: 'draft', key: 'local/f10', text: 'tui', base: 2 })
    p.c.disconnect()
    await until(() => !p.c.connected())
    throw offline()
  })
  expect(p.drafts().get('local/f10')).toBe('orig')
  p.setDrafts((m) => new Map(m).set('local/f10', 'mine'))
  await until(() => !p.c.connected())
  expect(db().drafts['local/f10']).toEqual({ text: 'tui', rev: 3 })
  await p.c.reconnect()
  await until(() => n === 2)
  expect(p.drafts().get('local/f10')).toBe('mine') // over the snapshot's "tui", unanswered
  p.setDrafts((m) => new Map(m).set('local/f10', 'mine!'))
  held.resolve()
  await until(() => db().drafts['local/f10']?.text === 'mine!')
  await p.idle()
  expect(drafts(p.sent)).toEqual([
    ['mine', 1],
    ['mine', 1],
    ['mine!', 1],
  ]) // the resend's draft is the TUI's now: no rev back
  const lost = db().lost.filter((x) => x.key === 'local/f10')
  expect(lost.map((x) => lostText(x.id))).toEqual(['tui'])
  expect(p.lostOf('local/f10')).toEqual(lost)
  p.c.disconnect()
})

test('offline: nothing sent, shown over a stale snapshot; back online in order, typing one op per key, no lost rows', async () => {
  const p = await page(real.url)
  p.c.disconnect()
  await until(() => !p.c.connected())
  for (let i = 0; i < 3000; i++) p.setDrafts((m) => new Map(m).set('local/q1', `${m.get('local/q1') ?? ''}x`))
  p.shelfOp(
    { t: 'group.create', id: 'g3', name: 'G', color: 1 },
    { t: 'place', key: 'local/w3', where: 'g3' },
    { t: 'place', key: 'local/w4', where: 'pin' },
  )
  p.shelfOp({ t: 'place', key: 'local/w4', where: 'g3', at: 0 })
  tui({ t: 'seen', key: 'local/q1', seq: 7 }) // the db moves on meanwhile
  expect(p.sent).toEqual([])
  expect(p.drafts().get('local/q1')).toHaveLength(3000)
  expect(p.shelf().groups.find((g) => g.id === 'g3')?.members).toEqual(['local/w4', 'local/w3'])
  await p.c.reconnect()
  await p.idle()
  expect(p.sent).toHaveLength(1)
  expect(p.sent[0]!.map((o) => o.t)).toEqual(['draft', 'group.create', 'place', 'place', 'place'])
  const s = db()
  expect(s.drafts['local/q1']?.text).toBe('x'.repeat(3000))
  expect(s.shelf.groups.find((g) => g.id === 'g3')?.members).toEqual(['local/w4', 'local/w3'])
  expect(s.lost.filter((x) => x.key === 'local/q1')).toEqual([])
  expect(p.shelf().groups.find((g) => g.id === 'g3')?.members).toEqual(['local/w4', 'local/w3'])
  p.c.disconnect()
})

test("check 8 (app side): an app change reaches a TUI within 1 s and a TUI's reaches the app; deltas carry what changed, not the snapshot", async () => {
  const store = openState(dir),
    t = synced(store, () => {}),
    stop = store.watch(t.remote, 100)
  const p = await page(real.url)
  const sizes: number[] = []
  let seenNine = false
  p.c.on(
    (u) =>
      u.type === 'state'
      && u.delta
      && (sizes.push(JSON.stringify(u).length), (seenNine ||= u.delta.seen?.['local/c8'] === 9)),
  )
  const t0 = Date.now()
  p.setDrafts((m) => new Map(m).set('local/c8', 'from app'))
  await until(() => t.drafts.get('local/c8') === 'from app', 1000)
  t.drafts.set('local/c8b', 'from tui')
  await until(() => p.drafts().get('local/c8b') === 'from tui', 1000)
  const tree = versionOf((x) => x === 'tree')
  t.seen.save({ 'local/c8': 9 })
  await until(() => seenNine && state.seen.get('local/c8') === 9, 1000)
  expect(versionOf((x) => x === 'tree')).toBeGreaterThan(tree) // a remote seen: the unread marks, the tree's
  expect(Date.now() - t0).toBeLessThan(2000)
  for (const ch of 'typing on')
    (p.setDrafts((m) => new Map(m).set('local/c8', `${m.get('local/c8')}${ch}`)), await Bun.sleep(5))
  await until(() => t.drafts.get('local/c8') === 'from apptyping on', 1000)
  console.log(`state deltas: ${sizes.join(', ')} bytes`)
  expect(Math.max(...sizes)).toBeLessThan(300)
  expect(db().lost.filter((x) => x.key === 'local/c8')).toEqual([])
  ;(stop(), t.exit(), store.close())
  p.c.disconnect()
})

test("lost rows: a foreign write over the app's draft shows in the app and a TUI; its text on demand; Dismiss clears it in both", async () => {
  const store = openState(dir),
    t = synced(store, () => {}),
    stop = store.watch(t.remote, 100)
  const p = await page(real.url)
  p.setDrafts((m) => new Map(m).set('local/l1', 'mine'))
  await p.idle()
  tui({ t: 'draft', key: 'local/l1', text: 'theirs', base: 0 }) // typed over an older rev elsewhere
  await until(() => p.lostOf('local/l1').length === 1 && t.lost.some((x) => x.key === 'local/l1'), 1000)
  const id = p.lostOf('local/l1')[0]!.id
  expect((await p.c.lostText(id)).text).toBe('mine')
  expect(t.lostText(id)).toBe('mine')
  expect(p.drafts().get('local/l1')).toBe('theirs')
  p.dismissLost(id)
  expect(p.lostOf('local/l1')).toEqual([])
  await until(() => !t.lost.some((x) => x.id === id), 1000)
  expect((await p.c.lostText(id)).text).toBeNull()
  ;(stop(), t.exit(), store.close())
})

test('a dismissed lost text stays hidden after its ack, before the delta that drops it', async () => {
  // The dismiss is acked and never committed: no delta drops the row.
  const p = await page(real.url, (b, apply) =>
    b.ops.some((o) => o.t === 'lost.dismiss') ? Promise.resolve({ hi: b.from + b.ops.length - 1, revs: {} }) : apply(b),
  )
  p.setDrafts((m) => new Map(m).set('local/l2', 'mine'))
  await p.idle()
  tui({ t: 'draft', key: 'local/l2', text: 'theirs', base: 0 })
  await until(() => p.lostOf('local/l2').length === 1)
  p.dismissLost(p.lostOf('local/l2')[0]!.id)
  await p.idle()
  expect(p.lostOf('local/l2')).toEqual([])
  p.c.disconnect()
})

test('F12: an oversized paste is shown and told, not sent; the ops after it go through', async () => {
  const p = await page(real.url),
    big = 'x'.repeat(MAX_TEXT + 1)
  p.setDrafts((m) => new Map(m).set('local/f12', big))
  expect(live().at(-1)?.text).toBe(t('shared.tooLong'))
  dismiss(live().at(-1)!.id) // the store is shared with the other test files
  expect(p.drafts().get('local/f12')).toBe(big)
  expect(p.sent).toEqual([])
  p.shelfOp({ t: 'place', key: 'local/w12', where: 'pin' })
  p.setDrafts((m) => new Map(m).set('local/f12', big.slice(0, 20)))
  await until(() => db().drafts['local/f12']?.text === big.slice(0, 20))
  expect(db().shelf.pins).toContain('local/w12')
  p.c.disconnect()
})

test("a second window (another serve on the db, no lock): last writer wins, the other window's text in lost for both", async () => {
  const other = await serve(REAL)
  const one = await page(real.url),
    two = await page(other.url)
  two.c.disconnect()
  await until(() => !two.c.connected())
  one.setDrafts((m) => new Map(m).set('local/w2', 'first window'))
  await one.idle()
  two.setDrafts((m) => new Map(m).set('local/w2', 'second window')) // over the "" it shows
  await two.c.reconnect()
  await two.idle()
  expect(db().drafts['local/w2']?.text).toBe('second window')
  const lost = db().lost.filter((x) => x.key === 'local/w2')
  expect(lost.map((x) => lostText(x.id))).toEqual(['first window'])
  await until(() => one.drafts().get('local/w2') === 'second window' && one.lostOf('local/w2').length === 1)
  expect(two.lostOf('local/w2')).toEqual(lost)
  ;(one.c.disconnect(), two.c.disconnect())
  await other.stop()
})

test("check 9: real → mock → real: a mock page's ops stay in the mock db; unsent ops die with their page", async () => {
  const r1 = await page(real.url, () => new Promise(() => {})) // ops that never get through
  r1.setDrafts((m) => new Map(m).set('local/r9', 'real only'))
  r1.c.disconnect()
  const mock = await serve(MOCK)
  const m = await page(mock.url)
  expect(m.drafts().get('local/r9')).toBeUndefined()
  m.setDrafts((x) => new Map(x).set('local/m9', 'mock only'))
  m.shelfOp({ t: 'place', key: 'local/w9m', where: 'pin' })
  m.keepCopy(m.drafts(), 'local/m9') // useDrafts' effect: main.rs's error page reads the text
  expect(JSON.parse(ls.getItem('duckdock.draft')!).text).toBe('mock only')
  await m.idle()
  m.c.disconnect()
  await mock.stop()
  const r2 = await page(real.url)
  expect(r2.drafts().get('local/r9')).toBeUndefined()
  const s = db()
  expect(s.drafts['local/r9']).toBeUndefined()
  expect(s.drafts['local/m9']).toBeUndefined()
  expect(s.shelf.pins).not.toContain('local/w9m')
  r2.c.disconnect()
})

test("a page reloaded while serve was away (a phone asleep): the open draft's copy comes back over the same db, never over a later write", async () => {
  const p1 = await page(real.url, () => new Promise(() => {})) // typed while serve is away: never answered
  p1.setDrafts((m) => new Map(m).set('local/c11', 'typed asleep'))
  p1.keepCopy(p1.drafts(), 'local/c11') // useDrafts' effect
  p1.c.disconnect()
  const p2 = await page(real.url)
  expect(p2.drafts().get('local/c11')).toBe('typed asleep')
  await p2.idle()
  expect(db().drafts['local/c11']?.text).toBe('typed asleep')
  p2.c.disconnect()

  const p3 = await page(real.url, () => new Promise(() => {}))
  p3.setDrafts((m) => new Map(m).set('local/c11', 'phone text'))
  p3.keepCopy(p3.drafts(), 'local/c11')
  p3.c.disconnect()
  tui({ t: 'draft', key: 'local/c11', text: 'tui text', base: db().drafts['local/c11']!.rev }) // written elsewhere since
  const p4 = await page(real.url)
  expect(p4.drafts().get('local/c11')).toBe('tui text')
  expect(p4.sent).toEqual([])
  p4.c.disconnect()
  ls.removeItem('duckdock.draft')
})

test('check 10: an older app against this serve: state messages carry no id (old ws.ts ignores them), the hosts follow', async () => {
  const ws = new WebSocket(real.url),
    got: any[] = []
  ws.onmessage = (e) => got.push(JSON.parse(e.data))
  await until(() => got.some((m) => m.type === 'hosts'))
  ws.close()
  expect(got[0]).toEqual({ type: 'state', state: 1, dbId: expect.any(String) })
  expect(got[1].snapshot.dbId).toBe(got[0].dbId)
  expect(got.filter((m) => m.type === 'state').every((m) => !('id' in m))).toBe(true)
})

test('r3 budget over serve: 2k drafts of 50 KB: the snapshot once, typing sends deltas of the typed draft only', async () => {
  const big = join(home, 'big'),
    s0 = openState(join(big, 'duckdock')),
    j = journal()
  for (let i = 0; i < 2000; i++)
    j.push({ t: 'draft', key: `local/b${i}`, text: String(i).padEnd(50_000, 'x'), base: 0 })
  for (let b; (b = j.take());) j.ack(s0.apply(b))
  expect(Object.keys(s0.snapshot().drafts)).toHaveLength(2000)
  s0.close()
  const srv = await serve({ ...REAL, XDG_CONFIG_HOME: big })
  const sizes: number[] = []
  let full = 0,
    typed = false
  const c = createWsClient(srv.url)
  clients.push(c)
  c.on(
    (u) =>
      void (
        u.type === 'state'
        && (u.snapshot
          ? (full = JSON.stringify(u).length)
          : u.delta
            && (sizes.push(JSON.stringify(u).length), (typed ||= JSON.stringify(u.delta).includes('hello world'))))
      ),
  )
  const sh: typeof import('./shared.ts') = await import(`./shared.ts?p${++pages}`)
  await sh.startShared({ on: c.on, connected: c.connected, stateApply: c.stateApply }, () => {})
  expect(sh.drafts().size).toBe(2000)
  const t0 = performance.now()
  for (const ch of 'hello world')
    (sh.setDrafts((m) => new Map(m).set('local/b7', `${m.get('local/b7')}${ch}`)), await Bun.sleep(10))
  await until(() => sizes.length && sh.drafts().get('local/b7')?.endsWith('hello world'))
  await until(() => typed) // the last delta
  console.log(
    `snapshot ${(full / 1e6).toFixed(1)} MB once; ${sizes.length} deltas while typing 11 chars in ${Math.round(performance.now() - t0)} ms: ${sizes.join(', ')} bytes`,
  )
  expect(Math.max(...sizes)).toBeLessThan(51_000) // the one draft
  c.disconnect()
  await srv.stop()
})

// A page on a serve of the test's own: emit(u) is serve's message. A reply with no hi has the whole batch.
type Reply = { hi?: number; revs: Record<string, number> } | { busy: true }
async function fakePage(apply: (b: Batch) => Promise<Reply>, connected = () => true) {
  const fns: ((u: any) => void)[] = [],
    out = { reloads: 0 }
  const sh: typeof import('./shared.ts') = await import(`./shared.ts?p${++pages}`)
  void sh.startShared(
    {
      on: (fn) => fns.push(fn),
      connected,
      stateApply: async (b) => {
        const r = await apply(b)
        return 'busy' in r ? r : { hi: b.from + b.ops.length - 1, ...r }
      },
    },
    () => out.reloads++,
  )
  const emit = async (u: object) => (fns.forEach((fn) => fn(u)), await Bun.sleep(10))
  return Object.assign(out, { sh, emit })
}
const snapshot = (dbId: string, drafts: Record<string, { text: string; rev: number }> = {}) => ({
  dbId,
  seen: {},
  drafts,
  lost: [],
  shelf: { groups: [], pins: [], chatOrder: {}, chatPins: [] },
})

test("F10: a queued edit's base is the rev of the text shown when typed (one of its own writes' after), never a newer snapshot's not shown", async () => {
  const sent: Op[][] = [],
    replies: ((r: { revs: Record<string, number> }) => void)[] = []
  const f = await fakePage((b) => (sent.push(b.ops), new Promise((r) => replies.push(r))))
  await f.emit({ type: 'state', state: 1, dbId: 'f10' })
  await f.emit({
    type: 'state',
    state: 1,
    dbId: 'f10',
    snapshot: snapshot('f10', { 'h/a': { text: 'old', rev: 1 }, 'h/b': { text: 'b', rev: 1 } }),
  })
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'new'))
  await f.emit({
    type: 'state',
    state: 1,
    dbId: 'f10',
    delta: { drafts: { 'h/a': { text: 'from a TUI', rev: 4 }, 'h/b': { text: 'b2', rev: 6 } } },
  })
  expect([f.sh.drafts().get('h/a'), f.sh.drafts().get('h/b')]).toEqual(['new', 'b2']) // in flight: its text kept
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'new!').set('h/b', 'b2!'))
  replies.shift()!({ revs: { 'h/a': 5 } })
  await Bun.sleep(10)
  expect(sent).toEqual([
    [{ t: 'draft', key: 'h/a', text: 'new', base: 1 }],
    [
      { t: 'draft', key: 'h/a', text: 'new!', base: 1 },
      { t: 'draft', key: 'h/b', text: 'b2!', base: 6 },
    ],
  ]) // over its own "new": no loss
  replies.shift()!({ revs: { 'h/a': 6, 'h/b': 7 } })
  await Bun.sleep(10)
  expect([f.sh.drafts().get('h/a'), f.sh.drafts().get('h/b')]).toEqual(['new!', 'b2!']) // the answered texts, before their delta
  await f.emit({ type: 'state', state: 1, dbId: 'another db' })
  expect(f.reloads).toBe(1)
})

test("F16: an answer after a TUI's delete (its delta first) never brings the draft back", async () => {
  const replies: ((r: Reply) => void)[] = []
  const f = await fakePage(() => new Promise((r) => replies.push(r)))
  await f.emit({ type: 'state', state: 1, dbId: 'f16', snapshot: snapshot('f16', { 'h/x': { text: 'a', rev: 4 } }) })
  f.sh.setDrafts((m) => new Map(m).set('h/x', 'ab'))
  await f.emit({ type: 'state', state: 1, dbId: 'f16', delta: { drafts: { 'h/x': { text: '', rev: 6 } } } })
  replies.shift()!({ revs: { 'h/x': 5 } })
  await Bun.sleep(10)
  expect(f.sh.drafts().has('h/x')).toBe(false)
})

// The answer and the echo of a typed draft show nothing new: no App frame for them, the shown map stays, and its revs
// still move (the next edit's base is the echo's rev).
test('an ack or echo equal to what is shown bumps nothing; its rev still moves', async () => {
  const sent: Op[][] = []
  const f = await fakePage(async (b) => (sent.push(b.ops), { revs: { 'h/a': 2 } }))
  await f.emit({ type: 'state', state: 1, dbId: 'eq', snapshot: snapshot('eq', { 'h/a': { text: 'a', rev: 1 } }) })
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'ab'))
  const typed = f.sh.drafts(),
    app = versionOf((s) => s === 'app')
  await Bun.sleep(10) // the answer
  await f.emit({ type: 'state', state: 1, dbId: 'eq', delta: { drafts: { 'h/a': { text: 'ab', rev: 3 } } } })
  expect(f.sh.drafts()).toBe(typed)
  expect(versionOf((s) => s === 'app')).toBe(app)
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'abc'))
  await Bun.sleep(10)
  expect(sent.at(-1)).toEqual([{ t: 'draft', key: 'h/a', text: 'abc', base: 3 }])
})

// App re-renders for the open draft's text only (drafts.ts): another draft's change bumps drafts, not app, and an edit
// over the open text still shown takes the shown rev, not the one of the map App rendered before.
test("another draft's change bumps drafts alone; an edit over the unchanged open text takes its shown rev", async () => {
  const sent: Op[][] = []
  const f = await fakePage(async (b) => (sent.push(b.ops), { revs: {} }))
  const two = { 'h/a': { text: 'a', rev: 1 }, 'h/b': { text: 'x', rev: 1 } }
  await f.emit({ type: 'state', state: 1, dbId: 'dr', snapshot: snapshot('dr', two) })
  const rendered = f.sh.drafts(),
    app = versionOf((s) => s === 'app'),
    drafts = versionOf((s) => s === 'drafts')
  const delta = { 'h/a': { text: 'a', rev: 5 }, 'h/b': { text: 'y', rev: 2 } }
  await f.emit({ type: 'state', state: 1, dbId: 'dr', delta: { drafts: delta } })
  expect(versionOf((s) => s === 'app')).toBe(app)
  expect(versionOf((s) => s === 'drafts')).toBe(drafts + 1)
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'a!'), rendered)
  await Bun.sleep(10)
  expect(sent).toEqual([[{ t: 'draft', key: 'h/a', text: 'a!', base: 5 }]])
})

test("F19: an edit typed over the rendered text takes its rev, not a newer snapshot's not rendered yet", async () => {
  const sent: Op[][] = []
  const f = await fakePage(async (b) => (sent.push(b.ops), { revs: {} }))
  await f.emit({ type: 'state', state: 1, dbId: 'f19', snapshot: snapshot('f19', { 'h/a': { text: 'old', rev: 1 } }) })
  const rendered = f.sh.drafts()
  await f.emit({ type: 'state', state: 1, dbId: 'f19', delta: { drafts: { 'h/a': { text: 'foreign', rev: 2 } } } })
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'old!'), rendered)
  await Bun.sleep(10)
  expect(sent).toEqual([[{ t: 'draft', key: 'h/a', text: 'old!', base: 1 }]])
})

test("F21: an overlay shown carries its own rev: typing after its answer (no rev back) keeps the hidden TUI text's conflict", async () => {
  const sent: Op[][] = [],
    replies: ((r: Reply) => void)[] = []
  const f = await fakePage((b) => (sent.push(b.ops), new Promise((r) => replies.push(r))))
  await f.emit({
    type: 'state',
    state: 1,
    dbId: 'f21',
    snapshot: snapshot('f21', { 'h/a': { text: 'orig', rev: 1 } }),
  })
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'mine'))
  await f.emit({ type: 'state', state: 1, dbId: 'f21', delta: { drafts: { 'h/a': { text: 'foreign', rev: 3 } } } })
  const rendered = f.sh.drafts()
  expect(rendered.get('h/a')).toBe('mine')
  replies.shift()!({ revs: {} }) // a resend's answer: the row is the TUI's now
  await Bun.sleep(10)
  f.sh.setDrafts((m) => new Map(m).set('h/a', 'mine!'), rendered)
  await Bun.sleep(10)
  expect(sent[1]).toEqual([{ t: 'draft', key: 'h/a', text: 'mine!', base: 1 }])
})

test("F22: a remote draft taken while the TUI composer shows a recalled message keeps the shown text's rev", () => {
  const store = openState(dir),
    t = synced(store, () => {})
  tui({ t: 'draft', key: 'local/f22', text: 'draft', base: 0 })
  t.remote(store.snapshot())
  const r1 = store.snapshot().drafts['local/f22']!.rev
  t.hides = (k) => k === 'local/f22'
  tui({ t: 'draft', key: 'local/f22', text: 'valuable remote', base: r1 })
  t.remote(store.snapshot())
  t.drafts.set('local/f22', 'previous sent message!')
  t.flush()
  const s = store.snapshot()
  expect(s.drafts['local/f22']!.text).toBe('previous sent message!')
  expect(s.lost.filter((x) => x.key === 'local/f22').map((x) => store.lostText(x.id))).toEqual(['valuable remote'])
  store.close()
})

test('F23: an op serve would refuse is never queued; a refused batch is kept, not dropped', async () => {
  const sent: Batch[] = []
  let refuse = true
  const f = await fakePage(async (b) => {
    sent.push(b)
    if (refuse) throw new Error('state.db is read-only')
    return { revs: { 'h/d': 2 } }
  })
  await f.emit({ type: 'state', state: 1, dbId: 'f23', snapshot: snapshot('f23', { 'h/d': { text: 'old', rev: 1 } }) })
  f.sh.shelfOp({ t: 'group.create', id: 'g', name: 'x'.repeat(201), color: 1 })
  f.sh.setDrafts((m) => new Map(m).set('h/d', 'valuable'))
  await Bun.sleep(10)
  expect(sent.map((b) => b.ops.map((o) => o.t))).toEqual([['draft']])
  refuse = false
  await f.emit({ type: 'state', state: 1, dbId: 'f23', snapshot: snapshot('f23', { 'h/d': { text: 'old', rev: 1 } }) }) // the next connection
  expect(sent.map((b) => [b.from, b.ops.map((o) => o.t === 'draft' && o.text)])).toEqual([
    [1, ['valuable']],
    [1, ['valuable']],
  ])
  expect(f.sh.drafts().get('h/d')).toBe('valuable')
})

test('F14: a BUSY answer resends from the same seq, typing meanwhile after it in the batch; nothing wedges', async () => {
  const sent: Batch[] = [],
    replies: ((r: Reply) => void)[] = []
  const f = await fakePage((b) => (sent.push(b), new Promise((r) => replies.push(r))))
  await f.emit({ type: 'state', state: 1, dbId: 'f14', snapshot: snapshot('f14') })
  f.sh.setDrafts((m) => new Map(m).set('h/y', 'a'))
  f.sh.setDrafts((m) => new Map(m).set('h/y', 'ab'))
  replies.shift()!({ busy: true })
  await until(() => replies.length) // the resend after BUSY
  replies.shift()!({ revs: { 'h/y': 2 } })
  await Bun.sleep(10)
  expect(sent.map((b) => [b.from, b.ops.map((o) => o.t === 'draft' && o.text)])).toEqual([
    [1, ['a']],
    [1, ['a', 'ab']],
  ])
  expect(replies).toEqual([])
  expect(f.sh.drafts().get('h/y')).toBe('ab')
})

test('before the first snapshot: an edit and a pin are shown and wait for it, then go out', async () => {
  const sent: Op[][] = []
  const f = await fakePage(async (b) => (sent.push(b.ops), { revs: { 'h/e': 3 } }))
  await f.emit({ type: 'state', state: 1, dbId: 'early' })
  f.sh.setDrafts((m) => new Map(m).set('h/e', 'early'))
  f.sh.shelfOp({ t: 'place', key: 'h/w', where: 'pin' })
  expect([f.sh.drafts().get('h/e'), f.sh.shelf().pins]).toEqual(['early', ['h/w']])
  await Bun.sleep(10)
  expect(sent).toEqual([])
  await f.emit({
    type: 'state',
    state: 1,
    dbId: 'early',
    snapshot: snapshot('early', { 'h/e': { text: 'stored', rev: 2 } }),
  })
  expect(sent).toEqual([
    [
      { t: 'draft', key: 'h/e', text: 'early', base: 0 },
      { t: 'place', key: 'h/w', where: 'pin' },
    ],
  ]) // base 0: "stored" was not shown
  expect(f.sh.drafts().get('h/e')).toBe('early')
})

test("F8: the sidebar's pin button reads and toggles the shared shelf, not the prefs", async () => {
  const { createElement, isValidElement } = await import('react')
  const { testRender } = await import('@opentui/react/test-utils')
  const { Sidebar } = await import('./side.tsx')
  const { setLinks } = await import('./models.tsx')
  setLinks({ labs: ['factory'] }) // the Factory row shows with its lab on
  const sh = await import('./shared.ts')
  const fns: ((u: any) => void)[] = []
  void sh.startShared(
    { on: (fn) => fns.push(fn), connected: () => false, stateApply: () => new Promise(() => {}) },
    () => {},
  )
  const shelf = {
    groups: [{ id: 'g', name: 'G', color: 1, members: ['local/w8'] }],
    pins: ['local/w8'],
    chatOrder: {},
    chatPins: [],
  }
  for (const u of [
    { type: 'state', state: 1, dbId: 'f8' },
    { type: 'state', state: 1, dbId: 'f8', snapshot: { ...snapshot('f8'), shelf } },
  ])
    fns.forEach((fn) => fn(u))
  await until(() => sh.on())
  // The sidebar's tree (as strip.test reads the strip's): the group's workspace row and its pin button.
  const h = {
      name: 'local',
      connected: true,
      sessions: [],
      workspaces: [{ id: 'w8', label: 'w8', branch: 'b', mode: 'worktree' }],
    } as any,
    put: unknown[] = []
  let factory = 0
  const a = new Proxy(
    {
      wsAt: () => [{ h, p: { id: 'p', name: 'p' }, w: h.workspaces[0] }],
      putWs: (...x: unknown[]) => put.push(x),
      factory: { on: false, n: { needs: 5, gate: 2 }, open: () => factory++ },
    } as any,
    { get: (o, k) => o[k] ?? (() => undefined) },
  )
  let el: any
  const Host = () => (
    (el = Sidebar({
      behind: false,
      curHost: 'local',
      otherN: 0,
      needs: [],
      others: [],
      connecting: false,
      pinned: [],
      ugs: shelf.groups,
      isLive: () => true,
      side: [],
      wsKey: null,
      projSel: null,
      flash: null,
      renaming: null,
      card: null,
      a,
    } as any)),
    createElement('text', null, 'side')
  )
  const s = await testRender(createElement(Host), { width: 10, height: 1 })
  const all = (n: any, out: any[] = []): any[] => (
    Array.isArray(n)
      ? n.forEach((x) => all(x, out))
      : isValidElement(n) && (out.push(n), all((n.props as any).children, out)),
    out
  )
  const pin = all(el).find((x) => x.props.icon === 'pin')!.props
  s.renderer.destroy()
  expect([pin['aria-pressed'], pin.label.startsWith(t('menu.unpin'))]).toEqual([true, true])
  pin.onClick({ stopPropagation() {} })
  expect(put).toEqual([['local/w8', null]])
  const facRow = all(el).find(
    (x) =>
      x.props.className?.startsWith('nav-it')
      && all(x.props.children).some((c) => c.props.children === t('factory.title')),
  )!
  expect(all(facRow).find((x) => x.props.className === 'badge-need')?.props.children).toBe(5) // closed: its Needs you count on the row
  facRow.props.onClick()
  expect(factory).toBe(1) // the Factory page has its row under Work and Usage
  expect(all(el).some((x) => x.props['data-fv'])).toBe(false) // closed: no view rows
  setLinks({ labs: [] })
})

test('the open Factory is one sidebar row: no view rows, the row opens it', async () => {
  const { createElement, isValidElement } = await import('react')
  const { testRender } = await import('@opentui/react/test-utils')
  const { Sidebar } = await import('./side.tsx')
  const { setLinks } = await import('./models.tsx')
  setLinks({ labs: ['factory'] })
  const opened: unknown[] = []
  const factory = {
    on: true,
    fv: 'floor',
    n: { needs: 3, gate: 1, first: { host: 'local', id: 'p1' } },
    open: (v?: string) => opened.push(v),
  }
  const a = new Proxy({ wsAt: () => [], factory } as any, { get: (o, k) => o[k] ?? (() => undefined) })
  let el: any
  const Host = () => (
    (el = Sidebar({
      behind: false,
      curHost: 'local',
      otherN: 0,
      needs: [],
      others: [],
      connecting: false,
      pinned: [],
      ugs: [],
      isLive: () => true,
      side: [],
      wsKey: null,
      projSel: null,
      flash: null,
      renaming: null,
      card: null,
      a,
    } as any)),
    createElement('text', null, 'side')
  )
  const s = await testRender(createElement(Host), { width: 10, height: 1 })
  s.renderer.destroy()
  const all = (n: any, out: any[] = []): any[] => (
    Array.isArray(n)
      ? n.forEach((x) => all(x, out))
      : isValidElement(n) && (out.push(n), all((n.props as any).children, out)),
    out
  )
  expect(all(el).some((x) => x.props['data-fv'])).toBe(false) // one menu item: Floor and Board are its tabs
  all(el)
    .find(
      (x) =>
        x.props.className?.startsWith('nav-it')
        && all(x.props.children).some((c) => c.props.children === t('factory.title')),
    )!
    .props.onClick()
  expect(opened).toEqual([undefined])
  setLinks({ labs: [] })
})
