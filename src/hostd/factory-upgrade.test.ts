// hostd's first start over a 0.10 database: the chat columns move to factory_chats (chatsFromColumns), the states become
// places (standingFromState). Both go with 0.11's upgrade path.
import type { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import { type FactoryItem, type Place, type Result, placeOf } from '../protocol.ts'
import { openDb } from './db.ts'
import { createFactoryStore } from './factory-store.ts'
import { act, agent, aTick, cleanup, client, fakeGh, line, seats, start, temp, tune, until } from './hostd-harness.ts'

fakeGh()
afterEach(cleanup)

// The two tables as 0.10.0 declares them.
const OLD = [
  `CREATE TABLE factory_items (
    project TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, prompt TEXT NOT NULL, attempts INTEGER NOT
    NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, stall INTEGER NOT NULL
    DEFAULT 0, workspace TEXT, session TEXT, reason TEXT, run INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT
    NULL, updated_at INTEGER NOT NULL, sha TEXT, reviewer TEXT, round INTEGER NOT NULL DEFAULT 0, dirty INTEGER,
    base TEXT, criteria TEXT, review_sent INTEGER NOT NULL DEFAULT 0, review_turns INTEGER NOT NULL DEFAULT 0,
    seat INTEGER NOT NULL DEFAULT 0, comment TEXT, watch TEXT, ask TEXT, wait_until INTEGER, waits INTEGER NOT
    NULL DEFAULT 0, held_until INTEGER, held_days INTEGER, spent REAL NOT NULL DEFAULT 0, pr_base TEXT,
    merged_at INTEGER, source TEXT NOT NULL DEFAULT 'human', spawned_from TEXT, acceptor TEXT NOT NULL DEFAULT
    'human', max_usd REAL, max_turns INTEGER, file INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT
    'code', doc INTEGER, blocked_by TEXT, blocked INTEGER NOT NULL DEFAULT 0, asking TEXT, answer TEXT, roles
    TEXT, role_sent INTEGER NOT NULL DEFAULT 0, role_turns INTEGER NOT NULL DEFAULT 0, asks INTEGER NOT NULL
    DEFAULT 0, asks_attempt INTEGER NOT NULL DEFAULT 0, dispute TEXT, disputes INTEGER NOT NULL DEFAULT 0,
    dropped_criteria TEXT, lowered INTEGER NOT NULL DEFAULT 0, accepted_by TEXT, report INTEGER NOT NULL DEFAULT
    0, lessons TEXT, done TEXT NOT NULL DEFAULT 'commits', builder_agent TEXT, builder_model TEXT, builder_asked
    TEXT, pick_agent TEXT, pick_model TEXT, check_out TEXT, release TEXT, url TEXT, ticket_tracker TEXT,
    acceptance TEXT, ticket_at TEXT, spec TEXT, desc TEXT, gate_by TEXT, parent TEXT, parent_title TEXT, seen_at
    TEXT, signed TEXT, merge_wait TEXT, release_wait TEXT, why TEXT, merge_why TEXT, release_why TEXT, writes
    TEXT, rows TEXT, views TEXT, view_dir TEXT, class TEXT, class_by TEXT, rank REAL NOT NULL DEFAULT 5,
    reviewer_agent TEXT, reviewer_fallback TEXT, already TEXT, PRIMARY KEY (project, key)
  )`,
  `CREATE TABLE factory_runs (
    project TEXT NOT NULL, key TEXT NOT NULL, run INTEGER NOT NULL, state TEXT NOT NULL, spent REAL NOT NULL, ts
    INTEGER NOT NULL, reason TEXT, workspace TEXT, pr_base TEXT, merged_at INTEGER, held_until INTEGER, session
    TEXT, reviewer TEXT, kind TEXT NOT NULL DEFAULT 'code', roles TEXT, accepted_by TEXT, lessons TEXT, prompt
    TEXT, done TEXT NOT NULL DEFAULT 'commits', builder_agent TEXT, builder_model TEXT, builder_asked TEXT,
    ticket_at TEXT, spec TEXT, held_days INTEGER
  )`,
]
// Back to 0.10's shape: its tables, each row in the state, its builder's chat a column of it.
function old010(raw: Database, state = 'working') {
  createFactoryStore(raw)
  const cols = (t: string) =>
    raw
      .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?)')
      .all(t)
      .map((c) => c.name)
  for (const [i, t] of ['factory_items', 'factory_runs'].entries()) {
    raw.run(`ALTER TABLE ${t} RENAME TO was`)
    raw.run(OLD[i]!)
    const both = cols('was')
      .filter((c) => cols(t).includes(c))
      .join(', ')
    raw.run(`
      INSERT INTO ${t} (${both}, state, session)
      SELECT ${both}, '${state}', (
        SELECT session FROM factory_chats c
        WHERE c.project = was.project AND c.key = was.key AND c.run = was.run AND c.role = 'builder'
      ) FROM was
    `)
    raw.run('DROP TABLE was')
  }
  raw.run('DELETE FROM factory_chats')
}
const row = (raw: Database, key: string, state: string, o: Record<string, string | number> = {}) => {
  const r = { project: 'p', key, state, prompt: 'x', created_at: 0, updated_at: 0, ...o },
    cols = Object.keys(r)
  raw
    .query(`INSERT INTO factory_items (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
    .run(...Object.values(r))
}

// A row lost or stuck by the upgrade is the human's open work: one of each old state, the parked ones from each place.
test("a 0.10.0 database's states become places: each item where it stood, a parked one at its step", async () => {
  const raw = openDb(await temp()).raw
  old010(raw)
  const log = (key: string, run: number, ...path: string[]) =>
    path.forEach((to, i) =>
      raw
        .query('INSERT INTO factory_log (project, key, ts, from_state, to_state, run) VALUES (?, ?, 0, ?, ?, ?)')
        .run('p', key, path[i - 1] ?? null, to, run),
    )
  // [its state, its log, where it stands after]
  const states = {
    proposed: 'proposed',
    deferred: 'deferred',
    queued: 'queued',
    planning: 'plan',
    working: 'build',
    claimed: 'check', // its round not open: the line's step opens it
    reviewing: 'review',
    pr: 'pr',
    merged: 'window',
    delivered: 'accept',
    kept: 'kept',
    escaped: 'escaped',
    closed: 'closed',
    dropped: 'dropped',
    accepted: 'accepted',
    already: 'already',
    applied: 'applied',
  }
  for (const s of Object.keys(states)) row(raw, s, s, { session: `s-${s}`, workspace: 'w', criteria: '[]' })
  const parked: [string, string[], string][] = [
    ['h-queued', ['queued', 'waiting-human'], 'queued'],
    ['h-planning', ['queued', 'planning', 'waiting-human'], 'plan'],
    ['h-working', ['queued', 'working', 'waiting-human', 'waiting-human'], 'build'], // a note on the parked one
    ['h-claimed', ['queued', 'working', 'claimed', 'waiting-human'], 'review'],
    ['h-check', ['working', 'claimed', 'reviewing', 'waiting-human'], 'check'],
    ['h-reviewing', ['working', 'waiting-human', 'claimed', 'reviewing', 'waiting-human'], 'review'], // parked twice
    ['h-delivered', ['reviewing', 'delivered', 'waiting-human'], 'accept'],
  ]
  for (const [key, path] of parked) {
    row(raw, key, 'waiting-human', {
      session: `s-${key}`,
      workspace: 'w',
      run: 2,
      why: JSON.stringify({ code: key === 'h-check' ? 'checkFailed' : 'stopped', args: {} }),
    })
    log(key, 1, 'reviewing', 'waiting-human', 'dropped') // an earlier run's park says nothing
    log(key, 2, ...path)
  }
  row(raw, 'h-nolog', 'waiting-human', { workspace: 'w' })
  row(raw, 'h-nolog-unstarted', 'waiting-human')
  for (const s of ['merged', 'kept', 'dropped', 'accepted'])
    raw.run(`INSERT INTO factory_runs (project, key, run, state, spent, ts) VALUES ('p', '${s}', 1, '${s}', 0, 0)`)

  createFactoryStore(raw)
  const items = () =>
    raw
      .query<{ key: string; phase: string; step: string | null; end: string | null; hold: number }, []>(
        'SELECT key, phase, step, end, hold FROM factory_items',
      )
      .all()
  const ENDS = ['kept', 'escaped', 'closed', 'dropped', 'accepted', 'already', 'applied'],
    GATE = ['proposed', 'deferred', 'queued']
  const at = (p: string) => ({
    phase: ENDS.includes(p) ? 'ended' : GATE.includes(p) ? p : 'running',
    step: ENDS.includes(p) || GATE.includes(p) ? null : p,
    end: ENDS.includes(p) ? p : null,
  })
  const want = [
    ...Object.entries(states).map(([key, p]) => ({ key, ...at(p), hold: 0 })),
    ...parked.map(([key, , p]) => ({ key, ...at(p), hold: 1 })),
    { key: 'h-nolog', ...at('build'), hold: 1 },
    { key: 'h-nolog-unstarted', ...at('queued'), hold: 1 },
  ]
  expect(items()).toEqual(want)
  expect(
    raw
      .query(
        "SELECT key FROM factory_items WHERE key = step AND criteria IS NULL OR key = 'claimed' AND criteria IS NULL",
      )
      .values(),
  ).toEqual([['claimed']])
  expect(raw.query('SELECT key, phase, step, end FROM factory_runs').all()).toEqual(
    ['window', 'kept', 'dropped', 'accepted'].map((p) => ({ key: p === 'window' ? 'merged' : p, ...at(p) })),
  )
  // the journal in the same words
  expect(
    raw.query("SELECT from_state, to_state FROM factory_log WHERE key = 'h-reviewing' AND run = 2").values(),
  ).toEqual([
    [null, 'build'],
    ['build', 'hold'],
    ['hold', 'check'],
    ['check', 'review'],
    ['review', 'hold'],
  ])
  const before = items()
  createFactoryStore(raw)
  expect(items()).toEqual(before)
})

// The one-time move of the chat columns (before 0.11.0): a builder whose last turn no message answered (R1's, or one
// that ended just before the upgrade) is judged once by the tick, not left unjudged (fe-chats review).
test("a 0.10.0 database's chat columns move to factory_chats; a second start changes nothing", async () => {
  const raw = openDb(await temp()).raw
  old010(raw)
  raw.run(`
    INSERT INTO factory_items (project, key, state, prompt, created_at, updated_at, run, seat, asking, session,
      reviewer, reviewer_agent, review_sent, roles, role_sent, role_turns)
    VALUES ('p', 'ENG-1', 'working', 'x', 0, 0, 2, 1, '{"to":"qa"}', 'b1', 'r1', 'codex', 1, '{"qa":"q1"}', 2, 1)
  `)
  raw.run(`
    INSERT INTO factory_runs (project, key, run, state, spent, ts, session, reviewer, roles)
    VALUES ('p', 'ENG-1', 1, 'dropped', 0, 0, 'b0', 'r0', '{"qa":"q0"}')
  `)
  const events = (id: string, types: string[]) =>
    types.forEach((type, i) =>
      raw
        .query("INSERT INTO events (session_id, seq, ts, type, payload) VALUES (?, ?, 0, ?, '{}')")
        .run(id, i + 1, type),
    )
  events('b1', ['user', 'turn_start', 'turn_end', 'user', 'turn_start', 'turn_end']) // its last turn unanswered
  events('b0', ['user', 'turn_start', 'turn_end', 'user'])
  const chats = () =>
    raw
      .query('SELECT run, role, seat, session, agent, sent, turns, judged FROM factory_chats ORDER BY run, role')
      .values()
  createFactoryStore(raw)
  const want = [
    [1, 'builder', 0, 'b0', null, 0, 0, 3],
    [1, 'reviewer', 0, 'r0', null, 0, 0, 0],
    [1, 'role:qa', 0, 'q0', null, 0, 0, 0],
    [2, 'builder', 0, 'b1', null, 0, 0, 3],
    [2, 'reviewer', 1, 'r1', 'codex', 1, 0, 0],
    [2, 'role:qa', 0, 'q1', null, 2, 1, 0],
  ]
  expect(chats()).toEqual(want)
  const cols = (t: string) => raw.query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${t}')`).all()
  const now = [...cols('factory_items'), ...cols('factory_runs')].map((c) => c.name)
  expect([now.includes('session'), now.includes('state')]).toEqual([false, false])
  createFactoryStore(raw)
  expect(chats()).toEqual(want)
})

test('an upgrade start judges a 0.10.0 builder chat cut mid-turn exactly once', async () => {
  const one = await line('held', { retries: 5 })
  await one.c.call('factory.enqueue', { project: one.p.id, key: 'ENG-12' })
  await until(() => one.a.emits[0], 10_000, 'its prompt') // mid-turn: its end never comes
  one.c.close()
  await one.s.stop()
  const raw = openDb(one.home).raw
  old010(raw)
  raw.close()

  const a = agent('hang')
  const c = await client((await start(one.home, a.factory)).path)
  await until(() => a.sends.length > 0, 10_000, 'the retry')
  await aTick()
  await aTick()
  expect(a.sends).toHaveLength(1)
  const { items } = await c.call<{ items: FactoryItem[] }>('factory.list', {})
  expect([items[0]!.step, items[0]!.attempts]).toEqual(['build', 1])
}, 30_000)

// Halted at the update, 0.10 leaves an item built and not judged. Its builder's chat may be gone or failed by then: the
// finished work is judged, and nothing builds it again.
test('an upgrade start judges a claimed item as its project has it now, and the human requeues a parked one', async () => {
  const cases: { state?: string; chat?: string; reviewers?: number; check?: string[]; to?: Place }[] = [
    {},
    { chat: "DELETE FROM sessions WHERE id = 's'" },
    { chat: "UPDATE sessions SET status = 'error' WHERE id = 's'" },
    { check: ['t'] },
    { reviewers: 0, to: 'pr' },
    { state: 'waiting-human', to: 'build' },
  ]
  for (const { state = 'claimed', chat, reviewers = 1, check, to = 'review' } of cases) {
    const one = await line('commit', { ...seats(1), ...(check && { check }) })
    await one.c.call('settings.setLocal', {
      project: one.p.id,
      patch: { scripts: { run: { t: { command: 'true' } } } },
    })
    await one.enqueue('ENG-1')
    const { session } = await one.reach('ENG-1', 'review')
    one.c.close()
    await one.s.stop()
    const raw = openDb(one.home).raw
    old010(raw, state)
    if (chat) raw.run(chat.replace("'s'", `'${session}'`))
    raw.close()
    tune(seats(reviewers))

    const a = agent('hang')
    const c = await client((await start(one.home, a.factory)).path)
    const list = () => c.call<Result<'factory.list'>>('factory.list', {})
    if (state === 'waiting-human') {
      expect(placeOf((await list()).items[0]!)).toBe('hold')
      await act(c, one.p.id, 'ENG-1', { do: 'requeue' })
    }
    const { log } = await until(async () => ((l) => (placeOf(l.items[0]!) === to ? l : null))(await list()), 10_000, to)
    if (state === 'claimed') {
      expect(a.sends.filter((x) => x.includes('ENG-1: '))).toEqual([]) // no builder's prompt
      expect(log.filter((l) => l.to === 'check' && l.from !== 'check')).toHaveLength(check ? 1 : 0)
    }
    c.close()
  }
}, 60_000)
