// hostd's first start over a 0.10 database: the chat columns move to factory_chats (chatsFromColumns), the states become
// places (standingFromState). Both go with 0.11's upgrade path.
import type { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'

import { verdictOf } from '../client/lane.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import {
  type FactoryItem,
  type FactoryLogCode,
  type FactoryLogWhy,
  type Place,
  type Result,
  because,
  placeOf,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { createFactoryStore } from './factory-store.ts'
import {
  act,
  agent,
  aTick,
  cleanup,
  client,
  fakeGh,
  line,
  putLog,
  seats,
  start,
  temp,
  tune,
  until,
} from './hostd-harness.ts'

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
    planning: 'queued',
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
    ['h-planning', ['queued', 'planning', 'waiting-human'], 'queued'],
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
    [2, 'role:qa', 0, 'q1', null, 0, 0, 0],
  ]
  expect(chats()).toEqual(want)
  const cols = (t: string) => raw.query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${t}')`).all()
  const now = [...cols('factory_items'), ...cols('factory_runs')].map((c) => c.name)
  expect([now.includes('session'), now.includes('state')]).toEqual([false, false])
  createFactoryStore(raw)
  expect(chats()).toEqual(want)
})

// Before 0.12.0: what the product still had to answer or to have confirmed is the human's, once.
test("a 0.11 database's open product matters become the human's; its settled ones stay", async () => {
  const raw = openDb(await temp()).raw
  createFactoryStore(raw)
  raw.run('CREATE TABLE factory_product (project TEXT PRIMARY KEY, session TEXT)')
  for (const c of ['asked', 'acceptor']) raw.run(`ALTER TABLE factory_items ADD COLUMN ${c} TEXT`)
  const put = (key: string, o: Record<string, string>) =>
    raw
      .query(
        `INSERT INTO factory_items (project, key, prompt, created_at, updated_at, ${Object.keys(o).join(', ')})
        VALUES ('p', ?, 'x', 0, 0, ${Object.keys(o)
          .map(() => '?')
          .join(', ')})`,
      )
      .run(key, ...Object.values(o))
  put('ENG-1', { asked: 'product:pm' })
  put('ENG-2', { asked: 'role:qa', asking: '{"to":"human","question":"q?","product":true}' })
  put('ENG-3', { dispute: '{"criterion":"c1","product":true}' })
  put('ENG-4', { asking: '{"to":"human","question":"q?","by":"product:pm"}', answer: 'yes' }) // not told yet
  put('ENG-5', { acceptor: 'role:pm', line: '[{"id":"accept","ask":"product"}]' })
  for (const [outcome, pending] of [
    ['asked', 0],
    ['watching', 0],
    ['confirm', 1],
    ['applied', 0],
  ] as const)
    raw
      .query(
        `INSERT INTO factory_decisions (project, key, run, subject, matter, by, outcome, pending, at, ts, updated_at)
        VALUES ('p', 'ENG-1', 1, 'gate', '', 'product:pm', ?, ?, 0, 0, 0)`,
      )
      .run(outcome, pending)
  const now = () => [
    raw.query('SELECT asking, dispute, answer FROM factory_items ORDER BY key').values(),
    raw.query('SELECT outcome, pending FROM factory_decisions ORDER BY id').values(),
  ]
  createFactoryStore(raw)
  const want = [
    [
      [null, null, null],
      ['{"question":"q?"}', null, null],
      [null, '{"criterion":"c1"}', null],
      ['{"question":"q?"}', null, null],
      [null, null, null],
    ],
    [
      ['void', 0],
      ['void', 0],
      ['confirm', 0],
      ['applied', 0],
    ],
  ]
  expect(now()).toEqual(want)
  createFactoryStore(raw)
  expect(now()).toEqual(want)
})

// Before 0.14.0: what the decide model and a late defect had open holds no item.
test("a 0.13 database's decide model and late defects go: a disputed item is the human's, a kept one waits for nothing", async () => {
  const { home, p, c, s } = await line('hang')
  const raw = openDb(home).raw
  raw.run('CREATE TABLE factory_watch_evals (project TEXT, model TEXT)')
  raw.run('CREATE TABLE factory_defects (project TEXT, key TEXT, run INTEGER, fix TEXT, state TEXT)')
  raw.run('CREATE TABLE factory_late (project TEXT, key TEXT, run INTEGER, seen TEXT)')
  raw.run("INSERT INTO factory_defects VALUES (?, 'ENG-2', 1, 'abc', 'suspect')", [p.id])
  const put = (key: string, phase: string, end: string | null, dispute: string | null) =>
    raw
      .query(
        "INSERT INTO factory_items (project, key, prompt, phase, end, dispute, class, class_by, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, ?, 'deep', 'decide', 0, 0)",
      )
      .run(p.id, key, phase, end, dispute)
  put('ENG-1', 'build', null, '{"criterion":"c1","text":"x","why":"y","evidence":"","ts":1}')
  put('ENG-2', 'ended', 'kept', null)
  raw
    .query(
      "INSERT INTO factory_decisions (project, key, run, subject, matter, by, outcome, at, watch_usd, ts, updated_at) VALUES (?, 'ENG-1', 1, 'dispute', 'c1', 'decide:typesafe', 'shadow', 0, 0.01, 0, 0)",
    )
    .run(p.id)
  await c.call('factory.halt', { project: p.id, on: true }) // the rows alone, no builder
  c.close()
  await s.stop()
  const c2 = await client((await start(home, agent('hang').factory)).path)
  const { items } = await c2.call<Result<'factory.list'>>('factory.list', { project: p.id })
  expect(
    items
      .toSorted((a, b) => a.key.localeCompare(b.key))
      .map((i) => [i.key, placeOf(i), i.class, i.classBy, i.waits.map((w) => `${w.kind} ${w.by}`)]),
  ).toEqual([
    ['ENG-1', 'build', 'deep', 'default', ['dispute human']],
    ['ENG-2', 'kept', 'deep', 'default', []],
  ])
  expect(
    raw
      .query("SELECT name FROM sqlite_master WHERE name IN ('factory_defects', 'factory_late', 'factory_watch_evals')")
      .values(),
  ).toEqual([])
  expect(await c2.call<unknown[]>('factory.decisions', { project: p.id })).toHaveLength(1)
}, 30_000)

// Before 0.14.0: an item at the line's plan step goes on, a parked one stays the human's, and the project's own step
// before the build keeps its place and its journal.
test("a 0.13 database's plan step goes: its items are queued again, a project's step before the build keeps its place", async () => {
  const raw = openDb(await temp()).raw
  const store = () => createFactoryStore(raw)
  store()
  for (const c of ['plan TEXT', 'subtasks TEXT', 'split INTEGER']) raw.run(`ALTER TABLE factory_items ADD COLUMN ${c}`)
  const steps = (...ids: string[]) => JSON.stringify(ids.map((id) => ({ id })))
  const old = steps('plan', 'plan/scan', 'build', 'check')
  for (const [key, phase, step, hold, code] of [
    ['ENG-1', 'running', 'plan', 0, null],
    ['ENG-2', 'running', 'plan', 1, 'noPlan'],
    ['ENG-3', 'running', 'plan/scan', 0, null],
    ['ENG-4', 'running', 'build', 0, null],
  ] as const)
    raw
      .query(
        `INSERT INTO factory_items (project, key, prompt, created_at, updated_at, phase, step, hold, line, wait_until, why, reason)
        VALUES ('p', ?, 'x', 0, 0, ?, ?, ?, ?, 9, ?, 'was')`,
      )
      .run(key, phase, step, hold, old, code && JSON.stringify({ code, args: {} }))
  raw.run("INSERT INTO factory_talk VALUES ('p', 'ENG-1', 1, 0, 'plan', '{}')")
  for (const [from, to] of [
    ['queued', 'plan'],
    ['plan', 'plan/scan'],
  ])
    raw.run("INSERT INTO factory_log (project, key, ts, from_state, to_state) VALUES ('p', 'ENG-3', 0, ?, ?)", [
      from!,
      to!,
    ])
  const now = () => [
    raw.query('SELECT key, phase, step, hold, line, wait_until, why FROM factory_items ORDER BY key').values(),
    raw.query('SELECT from_state, to_state FROM factory_log').values(),
    raw.query('SELECT count(*) FROM factory_talk').values(),
  ]
  const s = store(),
    line = steps('build/scan', 'build', 'check'),
    want = [
      [
        ['ENG-1', 'queued', null, 0, null, null, null],
        ['ENG-2', 'queued', null, 1, null, null, '{"code":"other","args":{"text":"was"}}'],
        ['ENG-3', 'running', 'build/scan', 0, line, 9, null],
        ['ENG-4', 'running', 'build', 0, line, 9, null],
      ],
      [
        ['queued', 'build/plan'],
        ['build/plan', 'build/scan'],
      ],
      [[0]],
    ]
  expect(now()).toEqual(want)
  const run = { project: asProjectId('p'), key: 'ENG-3', run: 1 }
  expect([!!s.startedRun(run), s.wasBuilt(run)]).toEqual([true, false]) // its ticket moves once, its step is not over
  store()
  expect(now()).toEqual(want)
})

// Before 0.14.0: what waited for a role or at a project's step with ask or agent is the human's or goes on.
test("a 0.13 database's roles and its steps with ask or agent go: no item waits for them, no chat of theirs works for the line", async () => {
  const raw = openDb(await temp()).raw
  createFactoryStore(raw)
  for (const c of ['asked', 'acceptor', 'report', 'outcome', 'lowered'])
    raw.run(`ALTER TABLE factory_items ADD COLUMN ${c} TEXT`)
  const line = JSON.stringify([
    { id: 'build/spec', type: 'ask', outcomes: ['pass', 'fail'] },
    { id: 'build', type: 'use', outcomes: ['pass'] },
    { id: 'check/risk', type: 'run', outcomes: ['pass', 'high'], on: { high: { to: 'check/docs' } } },
    { id: 'check/docs', type: 'agent', outcomes: ['pass'] },
    { id: 'review', type: 'use', outcomes: ['pass'] },
    { id: 'pr', type: 'use', outcomes: ['pass', 'moved'], on: { moved: { to: 'check/docs', free: true } } },
    { id: 'pr/legal', type: 'ask', outcomes: ['ok'] },
    { id: 'merge', type: 'use', outcomes: ['merged'], on: { merged: { to: 'window/tell' } } },
    { id: 'window/tell', type: 'agent', outcomes: ['pass'] },
    { id: 'window', type: 'use', outcomes: ['kept'] },
  ])
  const put = (key: string, o: Record<string, string | number>) =>
    raw
      .query(
        `INSERT INTO factory_items (project, key, prompt, created_at, updated_at, reason, ${Object.keys(o).join(', ')})
        VALUES ('p', ?, 'x', 0, 0, 'was', ${Object.keys(o).map(() => '?')})`,
      )
      .run(key, ...Object.values(o))
  for (const [key, step] of [
    ['ENG-1', 'build/spec'],
    ['ENG-2', 'check/docs'],
    ['ENG-3', 'pr/legal'],
    ['ENG-4', 'window/tell'],
    ['ENG-5', 'review'],
  ] as const)
    put(key, { phase: 'running', step, line, asked: 'role:pm' })
  put('ENG-6', {
    phase: 'running',
    step: 'build',
    asking: '{"to":"pm","question":"q?","ts":1,"unanswered":"pm"}',
    answer: 'not told yet',
  })
  put('ENG-7', { phase: 'running', step: 'accept', acceptor: 'role:pm' })
  // its gate stands before its review: the merge is by hand too
  put('ENG-9', {
    phase: 'running',
    step: 'build',
    line: '[{"id":"build"},{"id":"check/ok","type":"ask"},{"id":"merge"}]',
  })
  put('ENG-8', {
    phase: 'ended',
    end: 'accepted',
    acceptor: 'role:pm',
    accepted_by: 'role:pm',
    held_until: 9,
    held_days: 7,
  })
  raw.run(
    "INSERT INTO factory_chats (project, key, run, role, session, created_at) VALUES ('p', 'ENG-6', 1, 'role:pm', 's1', 0)",
  )
  raw.run('PRAGMA foreign_keys = OFF')
  raw.run(
    `INSERT INTO sessions (id, workspace_id, agent, status, permission, title, created_at, opts)
    VALUES ('s1', 'w', 'claude', 'idle', 'ask', 't', 0, '{"factory":true,"role":"role:pm","write":true}')`,
  )
  const now = () => ({
    items: raw.query('SELECT key, phase, step, hold, line IS NULL FROM factory_items ORDER BY key').values(),
    why: raw.query('SELECT key, why FROM factory_items WHERE why IS NOT NULL ORDER BY key').values(),
    line: JSON.parse(
      raw.query<{ line: string }, []>("SELECT line FROM factory_items WHERE key = 'ENG-5'").get()!.line,
    ) as unknown,
    asking: raw.query("SELECT asking, answer FROM factory_items WHERE key = 'ENG-6'").values(),
    early: raw.query("SELECT line FROM factory_items WHERE key = 'ENG-9'").values(),
    held: raw.query("SELECT accepted_by, held_until FROM factory_items WHERE key = 'ENG-8'").values(),
    chat: raw.query('SELECT opts FROM sessions').values(),
  })
  const s = createFactoryStore(raw),
    left = (name: string) => JSON.stringify({ code: 'other', args: { text: `its step ${name} has left the line` } })
  const want = {
    items: [
      ['ENG-1', 'queued', null, 1, 1],
      ['ENG-2', 'running', 'check', 1, 0],
      ['ENG-3', 'running', 'pr', 0, 0],
      ['ENG-4', 'running', 'window', 0, 0],
      ['ENG-5', 'running', 'review', 0, 0],
      ['ENG-6', 'running', 'build', 0, 1],
      ['ENG-7', 'running', 'accept', 0, 1],
      ['ENG-8', 'ended', null, 0, 1],
      ['ENG-9', 'running', 'build', 0, 0],
    ],
    why: [
      ['ENG-1', left('spec')],
      ['ENG-2', left('docs')],
    ],
    line: [
      { id: 'build', type: 'use', outcomes: ['pass'] },
      { id: 'check/risk', type: 'run', outcomes: ['pass', 'high'], on: { high: { to: 'hold' } } },
      { id: 'review', type: 'use', outcomes: ['pass'] },
      { id: 'pr', type: 'use', outcomes: ['pass', 'moved'], on: { moved: { to: 'review', free: true } } },
      { id: 'merge', type: 'use', outcomes: ['merged'], on: { merged: { to: 'window' } }, off: true }, // a gate is gone: by hand
      { id: 'window', type: 'use', outcomes: ['kept'] },
    ],
    asking: [['{"question":"q?","ts":1}', null]],
    early: [['[{"id":"build"},{"id":"merge","off":true}]']],
    held: [['role:pm', null]],
    chat: [['{"factory":true,"reviewer":true,"readOnly":true}']],
  }
  expect(now()).toEqual(want)
  // the role's chat is none of the item's now
  expect([s.chatsOf({ project: asProjectId('p'), key: 'ENG-6', run: 1 }), s.chatsOn(asSessionId('s1'))]).toEqual([
    [],
    [],
  ])
  createFactoryStore(raw)
  expect(now()).toEqual(want)
})

// Before 0.12.0: an open twin of a race drops, once; its item and the twins of old races stay as they are.
test("a 0.11 database's open race ends: its item builds on alone", async () => {
  const raw = openDb(await temp()).raw
  createFactoryStore(raw)
  const p = asProjectId('p')
  for (const [key, race, phase, step, end, why] of [
    ['ENG-1', null, 'running', 'review', null, null],
    ['ENG-1-RACE1', 'ENG-1', 'running', 'review', null, null],
    ['ENG-2-RACE1', 'ENG-2', 'ended', null, 'dropped', '{"code":"raceLost","args":{"to":"codex"}}'],
  ])
    raw
      .query(
        `INSERT INTO factory_items (project, key, prompt, created_at, updated_at, race, phase, step, end, why)
        VALUES ('p', ?, 'x', 0, 0, ?, ?, ?, ?, ?)`,
      )
      .run(key!, race!, phase!, step!, end!, why!)
  const now = () => raw.query('SELECT key, phase, step, end, ver, why FROM factory_items ORDER BY key').values()
  const [item, , old] = now()
  for (const _ of [1, 2]) {
    const store = createFactoryStore(raw)
    const [i, twin, o] = now()
    expect([i, o]).toEqual([item, old])
    expect(twin!.slice(1, 4)).toEqual(['ended', null, 'dropped'])
    expect(twin![5]).toContain('"raceOff"')
    expect(store.listItems(p).map((r) => r.key)).toEqual(['ENG-1'])
    expect(store.toTick().map((r) => r.key)).toEqual(['ENG-1'])
  }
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

// The journal's codes (codesFromReasons, before 0.11.0): the metrics and the week cap read them, never the text. The
// same rows as this build writes them, then as an older one left them.
test('the metrics and the week cap count the same over a journal from before its codes', async () => {
  const one = await line('hang')
  const raw = openDb(one.home).raw,
    now = Date.now(),
    m = 60_000
  const note = (code: FactoryLogCode, text: string): [Place, Place, FactoryLogWhy] => ['build', 'build', { code, text }]
  const go = (why: FactoryLogWhy): [Place | null, Place, FactoryLogWhy] => ['proposed', 'queued', why]
  const DECIDE = 'decide:typesafe:small'
  const runs: Record<string, [Place | null, Place, FactoryLogWhy][]> = {
    RULE: [[null, 'proposed', 'from A-1 run 1'], go(because('goByRule', { rule: 2 }))],
    PRODUCT: [go(because('goBy', { by: 'product:pm' }))],
    DECIDE: [go(because('goByNote', { by: DECIDE, note: 'small' }))],
    HUMAN: [go(because('byNote', { by: 'the human', note: 'go by rule 2' }))],
    RESEARCH: [[null, 'queued', { code: 'productResearch', text: 'research for A-1 by product:pm' }]],
    MINE: [[null, 'queued', 'research for A-1']],
    RACE: [[null, 'queued', { code: 'race', text: 'race of A-1: codex against claude' }]],
    LIMITS: [['build', 'hold', because('turns', { n: 30 })]],
    DOLLARS: [['build', 'hold', because('usd', { usd: 4 })]],
    STALLED: [['build', 'hold', because('stall', { n: 3 })]],
    PARKED: [['build', 'hold', because('defect', { text: 'it took 30 turns or over $4' })]],
    RETRIED: [
      ['build', 'build', because('retry', { text: 'no commit' })],
      ['merge', 'window', because('landed', { sha: 'a'.repeat(40) })],
      ['window', 'kept', null],
    ],
    CLEAN: [
      ['review', 'pr', because('pr', { url: 'https://github.com/me/x/pull/7', n: 7 })],
      ['pr', 'window', because('landed', { sha: 'b'.repeat(40) })],
      ['window', 'window', because('released', { tag: 'v1.2.0' })],
      ['window', 'kept', null],
    ],
    ASKED: [
      note('questionAsked', 'question asked'),
      note('questionOver', 'question withdrawn after 1m'),
      note('questionAsked', 'question asked'),
      note('questionDropped', 'question dropped (hold)'),
      note('toHuman', 'to human: role gave no answer'),
      note('humanAnswered', 'answered by human after 1m: yes'),
      note('toHuman', 'asked human (no role qa): which one?'),
      note('askClosed', 'ask closed (hold)'),
      ['build', 'build', 'asked qa: which one?'],
      ['build', 'build', 'answered by qa after 1m: that one'],
    ],
    SETTLED: [
      ['window', 'escaped', because('revert', { sha: 'abc1234' })],
      ['escaped', 'escaped', { code: 'settled', text: 'settled by the human' }],
    ],
    GATE: [
      ['proposed', 'proposed', because('clarifyBy', { by: DECIDE, note: 'which?' })],
      ['proposed', 'deferred', because('after', { key: 'FP-12' })],
      ['deferred', 'deferred', because('other', { text: 'after FP-12 lands' })],
      ['deferred', 'dropped', because('splitSkipped', { keys: 'A-2', skipped: 'A-3 (done)' })],
    ],
  }
  for (const [n, [key, rows]] of Object.entries(runs).entries()) {
    raw
      .query(
        "INSERT INTO factory_items (project, key, phase, end, prompt, spent, created_at, updated_at) VALUES (?, ?, 'ended', 'dropped', ?, ?, 0, 0)",
      )
      .run(one.p.id, key, key, 2 ** n)
    rows.forEach(([from, to, why], i) => putLog(raw, one.p.id, key, now - 60 * m + i * m, from, to, why))
  }
  const counts = async (c: typeof one.c) => {
    const { projects, log } = await c.call<Result<'factory.list'>>('factory.list', { project: one.p.id }),
      [x] = await c.call<Result<'factory.metrics'>>('factory.metrics', { project: one.p.id }),
      of = (key: string) => ({ project: one.p.id, key, run: 1 })
    return {
      week: projects[one.p.id]!.week,
      metrics: x!,
      gate: log.filter((l) => l.key === 'GATE').map(verdictOf),
      pr: createFactoryStore(raw).prOf(of('CLEAN')),
      settled: createFactoryStore(raw).settledRun(one.p.id, 'SETTLED', 1),
    }
  }
  const coded = await counts(one.c)
  expect(coded).toMatchObject({
    week: 1 + 2 + 4 + 16 + 64, // the rule's, the product's, decide's, the product's research, the race's
    metrics: { limited: { k: 3 }, released: 1, humanMin: 4, fpy: { k: 1, n: 2 } },
    gate: ['clarify', 'research', undefined, 'go'],
    pr: 'https://github.com/me/x/pull/7',
    settled: true,
  })
  one.c.close()
  await one.s.stop()
  raw.run('ALTER TABLE factory_log DROP COLUMN code')
  const { path } = await start(one.home, agent('hang').factory)
  expect(await counts(await client(path))).toEqual(coded)
}, 30_000)
