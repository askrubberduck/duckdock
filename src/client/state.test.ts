import { Database } from 'bun:sqlite'
import { afterAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { t } from '../i18n/index.ts'
import { until } from '../test-hostd.ts'
import { synced } from '../tui/synced.ts'
import { applyShelf, journal, MAX_TEXT, validOp, type Batch, type Op } from './journal.ts'
import { dismiss, live } from './notices.ts'
import { openState, type State } from './state.ts'
import { state } from './store.ts'

const dirs: string[] = []
const fresh = () => (dirs.push(mkdtempSync(join(tmpdir(), 'dd-state-'))), dirs.at(-1)!)
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const b = (client: string, from: number, ...ops: Op[]): Batch => ({ client, from, ops })
const seen = (key: string, seq: number): Op => ({ t: 'seen', key, seq })
const draft = (key: string, text: string, base = 0): Op => ({ t: 'draft', key, text, base })
const busy = (fn: () => unknown) => {
  try {
    fn()
  } catch (e: any) {
    return String(e.code)
  }
  return 'committed'
}
// Another process on the db: runs sql, says "held", then COMMIT after ms (a stop holds it longer); "done".
function holder(dir: string, sql: string, ms = 400) {
  const code = `const { Database } = require("bun:sqlite"); const db = new Database(process.env.DB); db.run(${JSON.stringify(sql)});
    console.log("held"); setTimeout(() => { db.run("COMMIT"); console.log("done"); }, ${ms});`
  const p = Bun.spawn([process.execPath, '-e', code], {
    env: { ...process.env, DB: join(dir, 'state.db') },
    stdout: 'pipe',
  })
  const r = p.stdout.getReader()
  let out = ''
  const wait = async (w: string) => {
    while (!out.includes(w)) {
      const { value, done } = await r.read()
      if (done) throw new Error(`holder ended before ${w}: ${out}`)
      out += new TextDecoder().decode(value)
    }
  }
  return { p, wait }
}
// A second connection in this process holding the write lock.
const locker = (s: State) => {
  const db = new Database(join(s.dir, 'state.db'))
  db.run('BEGIN IMMEDIATE')
  return () => (db.run('ROLLBACK'), db.close())
}

test('check 1: two processes (duckdock state selftest), 1000 interleaved ops: every key there, competing seen at its max', () => {
  const r = Bun.spawnSync([process.execPath, join(import.meta.dir, '../main.ts'), 'state', 'selftest'], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const out = r.stdout.toString()
  expect(r.exitCode).toBe(0)
  expect(out).toContain('journal_mode=delete synchronous=2 busy_timeout=250')
  expect(out).toContain('500 keys, race=500 (want 500 and 500) ok')
})

test('check 2: a writer stopped inside BEGIN IMMEDIATE makes BUSY, the batch stays pending and commits after SIGCONT; SIGKILL frees the lock', async () => {
  const s = openState(fresh()),
    j = journal()
  const h = holder(s.dir, "BEGIN IMMEDIATE; INSERT INTO seen VALUES ('held', 1)")
  await h.wait('held')
  h.p.kill('SIGSTOP')
  j.push(seen('a', 1))
  const t0 = performance.now()
  expect(busy(() => j.ack(s.apply(j.take()!)))).toBe('SQLITE_BUSY')
  console.log(`BUSY after ${Math.round(performance.now() - t0)} ms (busy_timeout 250)`)
  j.fail()
  expect(j.j.ops).toEqual([seen('a', 1)])
  expect(s.db.inTransaction).toBe(false)
  h.p.kill('SIGCONT')
  await h.wait('done')
  j.ack(s.apply(j.take()!))
  expect(j.j.ops).toEqual([])
  expect(s.snapshot().seen).toEqual({ held: 1, a: 1 })

  const k = holder(s.dir, "BEGIN IMMEDIATE; INSERT INTO seen VALUES ('killed', 1)", 60_000)
  await k.wait('held')
  k.p.kill('SIGKILL')
  await k.p.exited
  j.push(seen('b', 2))
  j.ack(s.apply(j.take()!))
  expect(s.snapshot().seen).toEqual({ held: 1, a: 1, b: 2 })
})

test('an open waits out a lock that another process holds for seconds', async () => {
  const dir = fresh()
  openState(dir).db.close()
  const h = holder(dir, 'BEGIN EXCLUSIVE', 4000)
  await h.wait('held')
  expect(openState(dir).snapshot().dbId).not.toBe('')
  await h.p.exited
}, 15_000)

test('check 2: a stopped reader makes COMMIT BUSY; rolled back, not left in a transaction; commits once the reader is gone', async () => {
  const s = openState(fresh())
  s.apply(b('c', 1, seen('x', 1)))
  const h = holder(s.dir, 'BEGIN; SELECT * FROM seen', 60_000)
  await h.wait('held')
  h.p.kill('SIGSTOP')
  expect(busy(() => s.apply(b('c', 2, seen('y', 1))))).toBe('SQLITE_BUSY')
  expect(s.db.inTransaction).toBe(false)
  h.p.kill('SIGKILL')
  await h.p.exited
  expect(s.apply(b('c', 2, seen('y', 1)))).toBe(2)
  expect(s.snapshot().seen).toEqual({ x: 1, y: 1 })
})

test('check 2: a watcher blocked by an exclusive lock reads again once it is gone, with no further change', async () => {
  const s = openState(fresh()),
    snaps: Record<string, number>[] = []
  const stop = s.watch((x) => snaps.push(x.seen), 300)
  await until(() => snaps.length, 5000) // the first read
  expect(snaps).toEqual([{}])
  // committed elsewhere, then that process takes an exclusive lock before this one reads
  const h = holder(s.dir, "INSERT INTO seen VALUES ('x', 1); BEGIN EXCLUSIVE", 60_000)
  await h.wait('held')
  await Bun.sleep(700)
  expect(snaps).toEqual([{}])
  h.p.kill('SIGKILL')
  await h.p.exited
  await until(() => snaps.length > 1, 5000)
  await Bun.sleep(700) // and no further change
  expect(snaps).toEqual([{}, { x: 1 }])
  stop()
})

test('r3: contiguous batches: 12 before 11 refused, BUSY on 11, overlapping resends applied once, hi never back', () => {
  const s = openState(fresh())
  expect(s.apply(b('c', 1, ...Array.from({ length: 10 }, (_, i) => seen(`k${i}`, 1))))).toBe(10)
  expect(s.apply(b('c', 12, draft('d', 'twelve')))).toBe(10) // a gap: nothing
  expect(s.snapshot().drafts).toEqual({})
  const unlock = locker(s)
  expect(busy(() => s.apply(b('c', 11, draft('d', 'eleven'))))).toBe('SQLITE_BUSY')
  unlock()
  expect(s.apply(b('c', 12, draft('d', 'twelve')))).toBe(10) // 11 still missing
  expect(s.apply(b('c', 11, draft('d', 'eleven'), draft('d', 'twelve')))).toBe(12)
  expect(s.apply(b('c', 10, seen('k9', 1), draft('d', 'eleven'), draft('d', 'twelve'), draft('d', 'thirteen')))).toBe(
    13,
  ) // 10-12 again: only 13
  expect(s.snapshot().drafts).toEqual({ d: { text: 'thirteen', rev: 3 } })
  expect(s.apply(b('c', 1, seen('k0', 1)))).toBe(13)
  expect(s.apply(b('other', 1, seen('k0', 5)))).toBe(1) // per client
})

test("journal: one batch in flight, ack by hi, a draft merges only into its key's one not sent yet", () => {
  const j = journal({ id: 'j', next: 1, ops: [] })
  j.push(draft('k', 'a'))
  j.push(draft('k', 'ab'))
  const b1 = j.take()!
  expect(b1).toEqual(b('j', 1, draft('k', 'ab')))
  expect(j.take()).toBeUndefined()
  j.push(draft('k', 'abc')) // after the send: its own seq
  j.push(seen('s', 1))
  j.push(draft('k', 'abcd')) // into "abc", past the seen
  j.fail()
  expect(j.take()).toEqual(b('j', 1, draft('k', 'ab'), draft('k', 'abcd'), seen('s', 1)))
  expect(j.ack(1)).toEqual([draft('k', 'ab')])
  expect(j.j).toEqual({ id: 'j', next: 4, ops: [draft('k', 'abcd'), seen('s', 1)] })
  expect(j.pending('k')).toBe(true)
  j.ack(3)
  expect(j.pending('k')).toBe(false)
})

test("journal: batches under serve's limits, 10k ops and 16 MB; a text over that alone; restored, nothing merges into a sent op", () => {
  const j = journal({ id: 'j', next: 1, ops: [] })
  for (let i = 0; i < 25_000; i++) j.push(seen(`k${i}`, 1))
  const sizes: number[] = []
  for (let x; (x = j.take());) (sizes.push(x.ops.length), j.ack(x.from + x.ops.length - 1))
  expect(sizes).toEqual([10_000, 10_000, 5000])
  const mb = 'x'.repeat(1 << 20)
  for (let i = 0; i < 12; i++) j.push(draft(`d${i}`, mb))
  const x = j.take()!
  expect(x.ops.length).toBe(5) // 3 bytes a unit: 5 of 3 MB
  expect(x.from).toBe(25_001)
  j.ack(25_005)
  expect(j.take()!.ops.length).toBe(5)
  const r = journal({ id: 'r', next: 3, ops: [draft('k', 'a'), draft('k', 'ab')] })
  r.push(draft('k', 'abc'))
  expect(r.j.ops).toHaveLength(3)
})

test('check 6: draft revs only grow; a stale write over newer text keeps that in lost, both after reopening; own queued edits make none', () => {
  const dir = fresh()
  let s = openState(dir)
  s.apply(b('tui', 1, draft('k', 'a'), draft('k', 'ab'), draft('k', ''), draft('k', 'new'))) // queued on base 0
  expect(s.snapshot()).toMatchObject({ drafts: { k: { text: 'new', rev: 4 } }, lost: [] })
  s.apply(b('app', 1, draft('k', 'stale offline', 1)))
  s.close()
  s = openState(dir)
  const snap = s.snapshot()
  expect(snap.drafts).toEqual({ k: { text: 'stale offline', rev: 5 } })
  expect(snap.lost).toEqual([{ id: 1, key: 'k' }])
  expect(s.lostText(1)).toBe('new')
  s.apply(b('app', 2, draft('k', 'seen it', 5), { t: 'lost.dismiss', id: 1 }, draft('k', '', 6))) // deletes keep the rev
  expect(s.snapshot()).toMatchObject({ drafts: {}, lost: [] })
  s.apply(b('tui', 5, draft('k', 'x'), draft('k', 'y')))
  s.apply(b('app', 5, draft('k', 'z', 7)))
  expect(s.snapshot()).toMatchObject({ drafts: { k: { text: 'z', rev: 10 } }, lost: [{ id: 2, key: 'k' }] }) // id 1 not reused
  expect(s.lostText(2)).toBe('y')
})

test("a batch resent after a lost reply changes nothing (F15); revs only for the batch's drafts still the client's", () => {
  const s = openState(fresh()),
    app = 'a'.repeat(32),
    ops: Op[] = [
      draft('k', 'mine'),
      seen('k', 3),
      { t: 'group.create', id: 'g', name: 'G', color: 1 },
      { t: 'place', key: 'h/w', where: 'g' },
      { t: 'rekey', from: 'h/w', to: 'x/w' },
    ]
  const revs = {}
  expect(s.apply(b(app, 1, ...ops), revs)).toBe(5)
  expect(revs).toEqual({ k: 1 })
  s.apply(b('tui', 1, { t: 'group.delete', id: 'g' }, draft('k', 'tui', 1)))
  const once = s.snapshot(),
    again = {}
  expect(s.apply(b(app, 1, ...ops), again)).toBe(5) // the group stays deleted, the TUI's text stays
  expect(s.snapshot()).toEqual(once)
  expect(again).toEqual({}) // k is the TUI's now: its rev is no base of the app's
  expect(once.shelf).toEqual({ pins: [], groups: [], chatOrder: {}, chatPins: [] })
  const more = {}
  s.apply(b(app, 6, draft('k', 'mine!', 1)), more)
  expect(more).toEqual({ k: 3 })
  expect(s.snapshot().lost).toEqual([{ id: 1, key: 'k' }])
  expect(s.lostText(1)).toBe('tui')
})

test("F20: Undo of an ungroup, then of the group's delete: the group back in its place, both members in order", () => {
  const s = openState(fresh()),
    g = (id: string, at?: number): Op => ({ t: 'group.create', id, name: id.toUpperCase(), color: 1, at })
  s.apply(
    b(
      'app',
      1,
      g('g0'),
      g('g1'),
      g('g2'),
      { t: 'place', key: 'h/a', where: 'g1' },
      { t: 'place', key: 'h/b', where: 'g1' },
    ),
  )
  s.apply(b('app', 6, { t: 'place', key: 'h/a', where: null }, { t: 'group.delete', id: 'g1' }))
  s.apply(b('app', 8, g('g1'), { t: 'place', key: 'h/a', where: 'g1', at: 0 })) // the ungroup's Undo: g1 again, at the end
  s.apply(
    b(
      'app',
      10,
      g('g1', 1),
      { t: 'place', key: 'h/a', where: 'g1', at: 0 },
      { t: 'place', key: 'h/b', where: 'g1', at: 1 },
    ),
  )
  expect(s.snapshot().shelf.groups.map((x) => [x.id, x.members])).toEqual([
    ['g0', []],
    ['g1', ['h/a', 'h/b']],
    ['g2', []],
  ])
  // A drag within its place: at moves it among the others, in a group and in the pins.
  s.apply(
    b(
      'app',
      13,
      { t: 'place', key: 'h/b', where: 'g1', at: 0 },
      { t: 'place', key: 'h/p', where: 'pin' },
      { t: 'place', key: 'h/q', where: 'pin' },
      { t: 'place', key: 'h/q', where: 'pin', at: 0 },
      { t: 'place', key: 'h/p', where: 'pin' }, // without at: stays
    ),
  )
  expect(s.snapshot().shelf.groups[1]!.members).toEqual(['h/b', 'h/a'])
  expect(s.snapshot().shelf.pins).toEqual(['h/q', 'h/p'])
})

test('F16: a deleted draft stays in the snapshot as "" with its rev', () => {
  const s = openState(fresh())
  s.apply(b('tui', 1, draft('k', 'x'), draft('k', '', 1)))
  expect(s.snapshot().drafts).toEqual({ k: { text: '', rev: 2 } })
})

test('check 5 / r3: rekey and an app place; a deleted group unplaces; group edit patches', () => {
  const s = openState(fresh())
  const shelf = () => s.snapshot().shelf
  s.apply(
    b(
      'app',
      1,
      { t: 'group.create', id: 'g', name: 'G', color: 2 },
      { t: 'place', key: 'h/w1', where: 'pin' },
      { t: 'place', key: 'h/w2', where: 'g' },
    ),
  )
  s.apply(b('tui', 1, { t: 'rekey', from: 'h/w1', to: 'x/w9' }))
  s.apply(b('app', 4, { t: 'place', key: 'h/w3', where: 'pin' }))
  expect(shelf()).toMatchObject({
    pins: ['x/w9', 'h/w3'],
    groups: [{ id: 'g', name: 'G', color: 2, members: ['h/w2'] }],
  })
  s.apply(b('tui', 2, { t: 'rekey', from: 'h/w2', to: 'h/w3' })) // taken: the source goes
  expect(shelf()).toMatchObject({ pins: ['x/w9', 'h/w3'], groups: [{ id: 'g', name: 'G', color: 2, members: [] }] })
  s.apply(b('app', 5, { t: 'group.edit', id: 'g', collapsed: true }, { t: 'place', key: 'h/w4', where: 'g' }))
  expect(shelf().groups).toEqual([{ id: 'g', name: 'G', color: 2, members: ['h/w4'], collapsed: true }])
  s.apply(b('app', 7, { t: 'group.delete', id: 'g' }))
  s.apply(b('offline', 1, { t: 'place', key: 'h/w5', where: 'g' }, { t: 'place', key: 'x/w9', where: 'g' }))
  expect(shelf()).toMatchObject({ pins: ['h/w3'], groups: [] })
})

test("chat tabs: one order per workspace, [] drops it; pins idempotent, in pin order; the app's view (applyShelf) agrees", () => {
  const s = openState(fresh())
  const ops: Op[] = [
    { t: 'chat.order', ws: 'h/w', keys: ['h/c2', 'h/c1'] },
    { t: 'chat.order', ws: 'h/v', keys: ['h/c9'] },
    { t: 'chat.order', ws: 'h/v', keys: [] },
    { t: 'chat.pin', key: 'h/c2', on: true },
    { t: 'chat.pin', key: 'h/c1', on: true },
    { t: 'chat.pin', key: 'h/c2', on: true },
    { t: 'chat.pin', key: 'h/c1', on: false },
  ]
  s.apply(b('app', 1, ...ops))
  const { chatOrder, chatPins } = s.snapshot().shelf
  expect([chatOrder, chatPins]).toEqual([{ 'h/w': ['h/c2', 'h/c1'] }, ['h/c2']])
  expect(ops.reduce(applyShelf, { groups: [], pins: [], chatOrder: {}, chatPins: [] })).toEqual(s.snapshot().shelf)
  expect([
    validOp(ops[0]),
    validOp({ t: 'chat.pin', key: 'h/c' }),
    validOp({ t: 'chat.order', ws: 'h/w', keys: [''] }),
  ]).toEqual([true, false, false])
})

test('check 9: 0600 file, 0700 dir under umask 022; a wider existing dir and file narrowed; the journal file too', () => {
  const was = process.umask(0o022)
  try {
    const dir = join(fresh(), 'cfg', 'duckdock')
    let s = openState(dir)
    expect([statSync(dir).mode & 0o777, statSync(join(dir, 'state.db')).mode & 0o777]).toEqual([0o700, 0o600])
    s.db.run("BEGIN IMMEDIATE; INSERT INTO seen VALUES ('p', 1)")
    expect(statSync(join(dir, 'state.db-journal')).mode & 0o777).toBe(0o600)
    s.db.run('ROLLBACK')
    s.close()
    ;(Bun.spawnSync(['chmod', '755', dir]), Bun.spawnSync(['chmod', '644', join(dir, 'state.db')]))
    s = openState(dir)
    expect([statSync(dir).mode & 0o777, statSync(join(dir, 'state.db')).mode & 0o777]).toEqual([0o700, 0o600])
  } finally {
    process.umask(was)
  }
})

test('check 9 / r3: mock runs get a fresh db each, never the real one', () => {
  const cfg = fresh(),
    conf = join(cfg, 'duckdock')
  mkdirSync(conf)
  const run = (mock: boolean) => {
    const code = `import(${JSON.stringify(join(import.meta.dir, 'state.ts'))}).then(({ openState }) => { const s = openState();
      console.log(JSON.stringify({ dir: s.dir, id: s.dbId, snap: s.snapshot() })); })`
    const { DUCKDOCK_MOCK: _, ...rest } = process.env,
      env = { ...rest, XDG_CONFIG_HOME: cfg, ...(mock && { DUCKDOCK_MOCK: '1' }) }
    const r = Bun.spawnSync([process.execPath, '-e', code], { env, stdout: 'pipe', stderr: 'pipe' })
    expect(r.stderr.toString()).toBe('')
    return JSON.parse(r.stdout.toString())
  }
  const m1 = run(true),
    m2 = run(true)
  expect(m1.dir).not.toBe(conf)
  expect(m1.id).not.toBe(m2.id)
  expect([m1.snap.seen, m1.snap.drafts]).toEqual([{}, {}])
  expect([existsSync(m1.dir), existsSync(join(conf, 'state.db'))]).toEqual([false, false]) // its temp dir gone with it
  expect(readdirSync(conf)).toEqual([])
  expect(run(false).dir).toBe(conf)
})

test('r3: a newer schema is read-only: no writes, pending files kept', () => {
  const dir = fresh()
  let s = openState(dir)
  s.apply(b('c', 1, seen('a', 1)))
  s.db.run("UPDATE meta SET v = '99' WHERE k = 'schema'")
  s.close()
  s.keep({ id: 'ab', next: 2, ops: [seen('b', 1)] })
  s = openState(dir)
  expect(s.readonly).toBe(true)
  expect(() => s.apply(b('c', 2, seen('c', 1)))).toThrow('read-only')
  expect(s.snapshot().seen).toEqual({ a: 1 })
  expect(existsSync(join(dir, 'pending-ab.json'))).toBe(true)
})

// The TUI's side (tui/synced.ts) against the store and another writer ("app").
test('check 4: start and remote refreshes make no ops, an app deletion in the first 500 ms too; a failed commit stays pending against snapshots', async () => {
  const dir = fresh(),
    app = openState(dir)
  app.apply(b('app', 1, draft('k', 'app text'), draft('m', 'other')))
  const s = openState(dir),
    logs: string[] = [],
    tui = synced(s, (l) => logs.push(l))
  expect([...tui.drafts]).toEqual([
    ['k', 'app text'],
    ['m', 'other'],
  ])
  app.apply(b('app', 3, draft('k', '', 1)))
  tui.remote(s.snapshot())
  expect([...tui.drafts]).toEqual([['m', 'other']])
  await until(() => !tui.journal.j.ops.length, 5000)
  expect(tui.journal.j).toMatchObject({ next: 1, ops: [] })

  tui.drafts.set('m', 'mine')
  app.apply(b('app', 4, draft('m', 'theirs', 1)))
  const unlock = locker(s)
  tui.flush()
  expect(logs.at(-1)).toContain('state ✕')
  tui.remote(s.snapshot())
  expect(tui.drafts.get('m')).toBe('mine')
  unlock()
  await until(() => !tui.journal.j.ops.length, 5000) // the retry
  expect(tui.journal.j.ops).toEqual([])
  tui.remote(s.snapshot())
  expect([tui.drafts.get('m'), s.snapshot().lost.length, s.lostText(1)]).toEqual(['mine', 1, 'theirs'])
})

test("a TUI refuses a draft over the size limit, as the app does: told, not sent, kept against another writer's commit", () => {
  const dir = fresh(),
    app = openState(dir),
    s = openState(dir),
    tui = synced(s, () => {}),
    big = 'x'.repeat(MAX_TEXT + 1)
  tui.drafts.set('k', big)
  expect(live().at(-1)).toMatchObject({ text: t('shared.tooLong'), level: 'error' })
  dismiss(live().at(-1)!.id)
  expect(tui.journal.j.ops).toEqual([])
  app.apply(b('app', 1, seen('h/x', 1)))
  tui.remote(s.snapshot())
  expect(tui.drafts.get('k')).toBe(big)
})

test('check 8: an app change reaches the TUI within 1 s: seen max, a clean draft and the composer showing it', async () => {
  const dir = fresh(),
    app = openState(dir),
    s = openState(dir)
  const tui = synced(s, () => {}),
    shown: [string, string][] = []
  tui.onDraft = (k, text) => shown.push([k, text])
  const stop = s.watch(tui.remote)
  state.seen.set('h/c', 4)
  app.apply(b('app', 1, seen('h/c', 9), seen('h/d', 2), draft('h/c', 'from the app')))
  await until(() => state.seen.get('h/d') === 2 && tui.drafts.get('h/c') === 'from the app', 1000)
  await Bun.sleep(300) // no second onDraft
  expect([state.seen.get('h/c'), state.seen.get('h/d')]).toEqual([9, 2])
  expect([tui.drafts.get('h/c'), shown]).toEqual(['from the app', [['h/c', 'from the app']]])
  app.apply(b('app', 4, seen('h/c', 3)))
  tui.seen.save({ 'h/c': 9, 'h/e': 1 }) // only the new mark is an op
  expect(tui.journal.j.ops).toEqual([seen('h/e', 1)])
  stop()
})

test('r3: exit under BUSY writes pending-<id>.json after 2 s; the next start takes it in', () => {
  const dir = fresh(),
    s = openState(dir),
    tui = synced(s, () => {})
  tui.drafts.set('k', 'typed before quitting')
  const unlock = locker(s),
    t0 = Date.now()
  tui.exit()
  expect(Date.now() - t0).toBeGreaterThanOrEqual(2000)
  unlock()
  const f = join(dir, `pending-${tui.journal.j.id}.json`)
  expect(statSync(f).mode & 0o777).toBe(0o600)
  const again = openState(dir)
  expect(again.snapshot().drafts).toEqual({ k: { text: 'typed before quitting', rev: 1 } })
  expect(existsSync(f)).toBe(false)
})

test('a batch refused busy by a writer holding the lock is applied once, in seq order, when the lock frees; a writer that exits under busy has it applied at the next start', () => {
  const dir = fresh(),
    s = openState(dir),
    j = journal()
  const order = (...keys: string[]): Op => ({ t: 'chat.order', ws: 'h/w', keys })
  j.push(order('a'))
  j.push(order('a', 'b'))
  j.push(order('b', 'a')) // the last in seq order wins
  const unlock = locker(s)
  const batch = j.take()!
  expect(busy(() => j.ack(s.apply(batch)))).toBe('SQLITE_BUSY')
  j.fail()
  expect(s.snapshot().shelf.chatOrder).toEqual({})
  unlock()
  j.ack(s.apply(j.take()!))
  expect(j.j.ops).toEqual([])
  expect(s.apply(batch)).toBe(3) // a resend: hi already 3, nothing applied again
  expect(s.snapshot().shelf.chatOrder).toEqual({ 'h/w': ['b', 'a'] })

  // A writer that exits under BUSY: its journal kept, taken in at the next start in seq order.
  const w = journal()
  w.push(order('x'))
  w.push(order('y', 'x'))
  const held = locker(s)
  expect(busy(() => s.apply(w.take()!))).toBe('SQLITE_BUSY')
  s.keep(w.j)
  held()
  expect(openState(dir).snapshot().shelf.chatOrder).toEqual({ 'h/w': ['y', 'x'] })
  expect(readdirSync(dir).filter((f) => f.startsWith('pending-'))).toEqual([])
})

test('r3 budget: 2k drafts of 50 KB, 2k tombstones, 100 lost: typing transaction and snapshot', () => {
  const s = openState(fresh()),
    big = 'x'.repeat(50_000)
  const drafts = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`h/${i}`, big + i]))
  s.apply(
    b(
      'seed',
      1,
      ...Object.entries(drafts).map(([k, x]) => draft(k, x)),
      ...Array.from({ length: 5000 }, (_, i) => seen(`h/s${i}`, i)),
    ),
  )
  s.apply(
    b(
      'seed',
      7001,
      ...Array.from({ length: 2000 }, (_, i) => draft(`h/t${i}`, 'x')),
      ...Array.from({ length: 2000 }, (_, i) => draft(`h/t${i}`, '')),
    ),
  )
  s.apply(b('app', 1, ...Array.from({ length: 100 }, (_, i) => draft(`h/${i}`, 'over', 0))))
  const ms: number[] = []
  for (let i = 0; i < 20; i++) {
    const t = performance.now()
    s.apply(b('tui', i + 1, draft('h/typing', big.slice(0, 1000 + i))))
    ms.push(performance.now() - t)
  }
  ms.sort((x, y) => x - y)
  let t = performance.now()
  const snap = s.snapshot()
  const read = performance.now() - t
  t = performance.now()
  const bytes = JSON.stringify(snap).length
  console.log(
    `typing tx median ${ms[10]!.toFixed(2)} ms, max ${ms[19]!.toFixed(2)} ms; snapshot read ${read.toFixed(0)} ms, `
      + `${(bytes / 1e6).toFixed(1)} MB serialised in ${(performance.now() - t).toFixed(0)} ms; ${snap.lost.length} lost`,
  )
  expect(snap.lost.length).toBe(100)
  expect(Object.keys(snap.drafts).length).toBe(4001) // the tombstones too
})
