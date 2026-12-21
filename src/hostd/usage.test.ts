import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'

import { totals } from '../client/usage.ts'
import { periodOf } from '../protocol.ts'
import { grokByEmail, recordUsage, settlePending, spentOf, usageReport, usageTables } from './usage.ts'

const db = () => {
  const d = new Database(':memory:')
  d.run('CREATE TABLE sessions (id TEXT PRIMARY KEY, workspace_id TEXT, chat_archived_at INTEGER)')
  d.run('CREATE TABLE workspaces (id TEXT PRIMARY KEY, dir TEXT, archived_at INTEGER)')
  d.run('CREATE TABLE projects (id TEXT PRIMARY KEY)')
  usageTables(d)
  return d
}

const acc = { id: 'a@x', agent: 'claude' as const, kind: 'subscription' as const }

const proj = { id: 'p1', name: 'duck', path: '/r/duck' }

const T = (i: number, o: number) => ({ in: i, out: o, cacheRead: 0, cacheWrite: 0 })

const at = (iso: string) => Date.parse(iso)

const H = '/h' // hostd's home

test('periods: local day, Monday weeks, DST week', () => {
  expect(periodOf(at('2026-10-28T22:30:00Z'), 'day', 'Europe/Moscow')).toBe('2026-10-29') // 01:30 MSK
  expect(periodOf(at('2026-10-28T22:30:00Z'), 'day', 'UTC')).toBe('2026-10-28')
  expect(periodOf(at('2026-11-01T12:00:00Z'), 'week', 'Europe/Berlin')).toBe('2026-10-26') // Sunday → Monday before
  expect(periodOf(at('2026-10-25T23:30:00Z'), 'week', 'Europe/Berlin')).toBe('2026-10-26') // Mon 00:30 CET, after DST end
})

test('rows group by period, project, account and model; a turn is a message of its primary model only', () => {
  const d = db()
  d.run("INSERT INTO workspaces (id, archived_at) VALUES ('w1', NULL)")
  d.run("INSERT INTO sessions (id, workspace_id) VALUES ('s1', 'w1')")
  const base = {
    agent: 'claude' as const,
    agentSession: 'A',
    ts: at('2026-10-27T10:00:00Z'),
    sessionId: 's1',
    project: proj,
    account: acc,
    assumed: false,
    source: 'live' as const,
  }
  recordUsage(d, {
    ...base,
    turn: 1,
    usage: [
      { model: 'claude-opus-5-5', tokens: T(10, 3) },
      { model: 'claude-haiku-5-5', tokens: T(5, 1) },
    ],
  })
  recordUsage(d, { ...base, turn: 2, usage: [{ model: 'claude-opus-5-5', tokens: T(20, 2) }] })
  recordUsage(d, { ...base, turn: 2, usage: [{ model: 'claude-opus-5-5', tokens: T(999, 9) }] }) // repeat: ignored
  const r = usageReport(d, { from: 0, to: at('2027-01-01T00:00:00Z'), by: 'week', tz: 'UTC' }, H)
  const opus = r.rows.find((x) => x.model === 'claude-opus-5-5')!
  expect([opus.period, opus.sessions, opus.sessionIds, opus.messages, opus.tokens.in, opus.state]).toEqual([
    '2026-10-26',
    1,
    ['A'],
    2,
    30,
    'live',
  ])
  expect(r.rows.find((x) => x.model === 'claude-haiku-5-5')).toMatchObject({
    sessions: 1,
    messages: 0,
    tokens: T(5, 1),
  })
  expect(r.accounts).toEqual([acc])
  // A name from host settings sits beside the plan, never over it.
  const named = usageReport(d, { from: 0, to: at('2027-01-01T00:00:00Z'), by: 'week', tz: 'UTC' }, H, {
    [`claude:${acc.id}`]: { name: 'Work' },
  }).accounts[0]
  expect(named).toEqual({ ...acc, name: 'Work' })
})

test('removed, archived and external rows stay and are told apart; model without a price is unpriced', () => {
  const d = db()
  d.run("INSERT INTO workspaces (id, archived_at) VALUES ('w2', 123)")
  d.run("INSERT INTO sessions (id, workspace_id) VALUES ('s2', 'w2')")
  const base = {
    agent: 'claude' as const,
    turn: 1,
    ts: 1000,
    project: proj,
    account: acc,
    assumed: true,
    usage: [{ model: 'mystery', tokens: T(1, 1) }],
  }
  recordUsage(d, { ...base, agentSession: 'R', sessionId: 'gone', source: 'live' })
  recordUsage(d, { ...base, agentSession: 'S', sessionId: 's2', source: 'live' })
  recordUsage(d, { ...base, agentSession: 'X', sessionId: null, source: 'transcript' })
  const states = usageReport(d, { from: 0, to: 2000, by: 'day', tz: 'UTC' }, H)
    .rows.map((x) => x.state)
    .sort()
  expect(states).toEqual(['archived', 'external', 'removed'])
  expect(usageReport(d, { from: 0, to: 2000, by: 'day', tz: 'UTC' }, H).rows[0]).toMatchObject({
    costUsd: 0,
    unpriced: true,
  })
})

test("a project's state is its own; a row with no session in hostd's wt or views dir is removed", () => {
  const d = db()
  d.run("INSERT INTO projects VALUES ('p1')")
  d.run("INSERT INTO workspaces VALUES ('w1', '/h/wt/duck-live', NULL)") // a hand-run agent in it is outside duckdock
  const base = {
    agent: 'claude' as const,
    turn: 1,
    ts: 1000,
    sessionId: null,
    account: acc,
    assumed: false,
    source: 'transcript' as const,
    usage: [{ model: 'm', tokens: T(1, 1) }],
  }
  recordUsage(d, { ...base, agentSession: 'L', project: proj, cwd: '/h/wt/duck-x' })
  recordUsage(d, { ...base, agentSession: 'G', project: { ...proj, id: 'p2' }, cwd: '/h/views/gate-duck-abc' })
  recordUsage(d, { ...base, agentSession: 'E', project: { id: null, name: 'e', path: '/e' }, cwd: '/h/wtx' })
  recordUsage(d, { ...base, agentSession: 'W', project: proj, cwd: '/h/wt/duck-live/src' })
  const rows = usageReport(d, { from: 0, to: 2000, by: 'day', tz: 'UTC' }, H).rows
  expect(rows.map((x) => [x.sessionIds[0], x.state, x.projectState]).sort()).toEqual([
    ['E', 'external', 'external'],
    ['G', 'removed', 'removed'],
    ['L', 'removed', 'live'],
    ['W', 'external', 'live'],
  ])
})

test('a row is assumed only when its agent has more than one real account', () => {
  const d = db()
  const base = {
    agent: 'claude' as const,
    turn: 1,
    ts: 1000,
    sessionId: null,
    project: proj,
    assumed: true,
    source: 'transcript' as const,
    usage: [{ model: 'm', tokens: T(1, 1) }],
  }
  recordUsage(d, { ...base, agentSession: 'A', account: acc })
  recordUsage(d, { ...base, agentSession: 'U', account: { id: 'unknown', agent: 'claude', kind: 'other' } })
  const assumed = () => usageReport(d, { from: 0, to: 2000, by: 'day', tz: 'UTC' }, H).rows.map((x) => x.assumed)
  expect(assumed()).toEqual([false, false])
  recordUsage(d, { ...base, agentSession: 'B', account: { ...acc, id: 'b@x', kind: 'apiKey' } })
  expect(assumed()).toEqual([true, true, true])
})

test('a group mixing priced and unpriced rows keeps the priced sum; days and weeks of a range add up the same', () => {
  const d = db()
  const base = {
    agent: 'claude' as const,
    agentSession: 'M',
    sessionId: null,
    project: proj,
    account: acc,
    assumed: false,
    source: 'live' as const,
  }
  recordUsage(d, {
    ...base,
    turn: 1,
    ts: at('2026-10-27T10:00:00Z'),
    usage: [{ model: 'm', tokens: T(1, 1), costUsd: 2 }],
  })
  recordUsage(d, { ...base, turn: 2, ts: at('2026-10-28T10:00:00Z'), usage: [{ model: 'm', tokens: T(1, 1) }] }) // no price
  recordUsage(d, {
    ...base,
    turn: 3,
    ts: at('2026-10-29T10:00:00Z'),
    usage: [{ model: 'm', tokens: T(1, 1), costUsd: 0.5 }],
  })
  const q = { from: at('2026-10-26T00:00:00Z'), to: at('2026-11-02T00:00:00Z'), tz: 'UTC' }
  const week = usageReport(d, { ...q, by: 'week' }, H).rows,
    days = usageReport(d, { ...q, by: 'day' }, H).rows
  expect(week).toEqual([expect.objectContaining({ costUsd: 2.5, unpriced: true })])
  const sum = (rs: typeof days) => rs.reduce((a, r) => a + r.costUsd, 0)
  expect(sum(days)).toBe(sum(week))
})

test('one session, a two-model turn and a turn the next day: 1 session and 2 messages by day and by week', () => {
  const d = db()
  const base = {
    agent: 'claude' as const,
    agentSession: 'A',
    sessionId: null,
    project: proj,
    account: acc,
    assumed: false,
    source: 'live' as const,
  }
  recordUsage(d, {
    ...base,
    turn: 1,
    ts: at('2026-10-27T10:00:00Z'),
    usage: [
      { model: 'claude-opus-5-5', tokens: T(10, 1) },
      { model: 'claude-haiku-5-5', tokens: T(5, 1) },
    ],
  }) // a tie
  recordUsage(d, {
    ...base,
    turn: 2,
    ts: at('2026-10-28T10:00:00Z'),
    usage: [{ model: 'claude-opus-5-5', tokens: T(20, 2) }],
  })
  for (const by of ['day', 'week'] as const) {
    const rows = usageReport(d, { from: 0, to: at('2027-01-01T00:00:00Z'), by, tz: 'UTC' }, H).rows
    expect([by, totals(rows).sessions, totals(rows).messages]).toEqual([by, 1, 2])
    const per = (m: string) => rows.filter((x) => x.model === m).reduce((n, x) => n + x.messages, 0)
    expect([per('claude-haiku-5-5'), per('claude-opus-5-5')]).toEqual([1, 1]) // the tie goes to the first name
  }
})

test('a re-read transcript turn updates its tokens only; a live row is never replaced', () => {
  const d = db()
  const base = { agent: 'claude' as const, agentSession: 'R', turn: -1, ts: 1000, account: acc, assumed: true }
  recordUsage(d, {
    ...base,
    sessionId: 's',
    project: proj,
    title: 'Mine',
    source: 'backfill',
    usage: [{ model: 'claude-opus-5-5', tokens: T(1, 1) }],
  })
  recordUsage(d, {
    ...base,
    sessionId: null,
    project: { id: null, name: 'elsewhere', path: '/x' },
    source: 'transcript',
    usage: [{ model: 'claude-opus-5-5', tokens: T(7, 1) }],
  })
  expect(d.query('SELECT source, session_id, project_name, title, tokens_in FROM usage').all()).toEqual([
    { source: 'backfill', session_id: 's', project_name: 'duck', title: 'Mine', tokens_in: 7 },
  ])
  const live = { ...base, turn: 1, sessionId: 's', project: proj, source: 'live' as const }
  recordUsage(d, { ...live, usage: [{ model: 'claude-opus-5-5', tokens: T(2, 2) }] })
  recordUsage(d, { ...live, usage: [{ model: 'claude-opus-5-5', tokens: T(9, 9) }] })
  expect(d.query('SELECT tokens_in FROM usage WHERE turn = 1').all()).toEqual([{ tokens_in: 2 }])
})

test('startup settling leaves pending rows when the account does not resolve', async () => {
  const d = db()
  recordUsage(d, {
    agent: 'claude',
    agentSession: 's',
    turn: 1,
    ts: 1,
    started: 1,
    sessionId: 's',
    project: proj,
    workspaceName: 'w',
    title: 't',
    cwd: '/r',
    branch: 'b',
    account: { id: 'pending', agent: 'claude', kind: 'other' },
    assumed: false,
    source: 'live',
    usage: [{ model: 'm', tokens: T(1, 1) }],
  } as any)
  const acct = () => (d.query('SELECT account FROM usage').get() as any).account
  await settlePending(d, async () => ({ id: 'unknown', agent: 'claude', kind: 'other' }))
  expect(acct()).toBe('pending')
  await settlePending(d, async () => acc)
  expect(acct()).toBe('a@x')
})

// Catches: the usage or the charge day of a grok account lost when its id became the email.
test('a grok account moves from its user id to its email with its usage and facts, once', () => {
  const d = db()
  d.run('CREATE TABLE settings (scope TEXT PRIMARY KEY, json TEXT NOT NULL)')
  d.run(`INSERT INTO settings VALUES ('host', '{"shell":"sh","accounts":{"grok:u1":{"charge":"2026-12-01"}}}')`)
  const row = (agentSession: string, id: string, email?: string) =>
    recordUsage(d, {
      agent: 'grok',
      agentSession,
      turn: 1,
      ts: 1,
      sessionId: null,
      project: proj,
      account: { id, agent: 'grok', kind: 'subscription', ...(email && { email }) },
      assumed: false,
      source: 'live',
      usage: [{ model: 'm', tokens: T(1, 1) }],
    })
  row('a', 'u1', 'Me@x')
  row('b', 'cursor|2') // no email known: it stays
  for (let i = 0; i < 2; i++) {
    grokByEmail(d)
    expect(d.query('SELECT account FROM usage ORDER BY agent_session').values()).toEqual([['me@x'], ['cursor|2']])
    expect(d.query('SELECT id FROM accounts ORDER BY id').values()).toEqual([['cursor|2'], ['me@x']])
    expect(JSON.parse(d.query<{ json: string }, []>('SELECT json FROM settings').get()!.json)).toEqual({
      shell: 'sh',
      accounts: { 'grok:me@x': { charge: '2026-12-01' } },
    })
  }
})

test("a key's spend sums its own rows of 30 days and of 24 hours; a row with no price marks it", () => {
  const d = db()
  const now = at('2026-11-25T12:00:00Z'),
    key = { id: 'k1', agent: 'claude' as const, kind: 'apiKey' as const }
  const row = (
    agentSession: string,
    ts: number,
    usage: { model: string; tokens: ReturnType<typeof T> }[],
    a: typeof key | typeof acc = key,
  ) =>
    recordUsage(d, {
      agent: 'claude',
      agentSession,
      turn: 1,
      ts,
      sessionId: null,
      project: proj,
      account: a,
      assumed: false,
      source: 'live',
      usage,
    })
  const priced = (usd: number) => [{ model: 'claude-opus-5-5', tokens: T(0, 0), costUsd: usd }]
  row('old', now - 31 * 86_400_000, priced(100)) // older than 30 days
  row('week', now - 7 * 86_400_000, priced(3))
  row('today', now - 3_600_000, priced(1.5))
  row('other', now - 3_600_000, priced(50), acc) // another account's
  row('future', now + 3_600_000, priced(50)) // a clock ahead: not spent yet
  expect(spentOf(d, 'claude', 'k1', now)).toEqual({ day: 1.5, month: 4.5, unpriced: false })
  row('nameless', now - 3_600_000, [{ model: 'no-such-model', tokens: T(10, 1) }])
  expect(spentOf(d, 'claude', 'k1', now).unpriced).toBe(true)
})
