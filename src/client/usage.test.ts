import { expect, test } from 'bun:test'

import { type Account, type AgentUsage, type SessionEvent, type UsageReport, type UsageRow } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { accountsOf } from './agents/accounts.ts'
import type { Client } from './types.ts'
import { fetchReport, spentOf, table, totals } from './usage.ts'

const row = (o: Partial<UsageRow> = {}): UsageRow => ({
  period: '2026-10-26',
  project: { id: asProjectId('p'), name: 'duck', path: '/r' },
  agent: 'claude',
  account: 'a@x',
  model: 'claude-opus-5-5',
  state: 'live',
  projectState: 'live',
  sessions: 1,
  sessionIds: ['s1'],
  messages: 2,
  tokens: { in: 10, out: 1, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0.5,
  unpriced: false,
  estimated: true,
  assumed: false,
  ...o,
})
const fake = (answers: Record<string, UsageReport | Error>) =>
  ({
    hosts: () => Object.keys(answers).map((name) => ({ name, connected: true })),
    call: async (h: string) => (answers[h] instanceof Error ? Promise.reject(answers[h]) : answers[h]),
  }) as unknown as Pick<Client, 'call' | 'hosts'>
const acc: Account = { id: 'a@x', agent: 'claude', kind: 'subscription' }

test('two hosts merge; a shared account is one; an offline host is named, the rest still reported', async () => {
  const m = await fetchReport(
    fake({
      local: { rows: [row()], accounts: [acc], missing: 1, scanning: false },
      box: {
        rows: [row({ costUsd: 0, unpriced: true, sessionIds: ['s2'] })],
        accounts: [acc],
        missing: 0,
        scanning: true,
      },
      old: new Error('boom'),
    }),
    { from: 0, to: 1, by: 'week', tz: 'UTC' },
  )
  expect([m.rows.length, m.accounts.length, m.offline, m.missing, m.scanning]).toEqual([2, 1, ['old'], 1, ['box']])
  const t = totals(m.rows)
  expect([t.sessions, t.messages, t.tokens.in, t.costUsd, t.unpriced]).toEqual([2, 4, 20, 0.5, true])
  expect(table(m, { by: 'project' })).toContain('duck')
})

test('two logins on the same plan stay two rows, shown by email; a name from any host shows', async () => {
  const b: Account = { id: 'b@x', agent: 'claude', kind: 'subscription', label: 'max', email: 'b@x' }
  const m = await fetchReport(
    fake({
      local: {
        rows: [row(), row({ account: 'b@x' })],
        accounts: [{ ...acc, label: 'max', email: 'a@x' }, b],
        missing: 0,
        scanning: false,
      },
      box: { rows: [], accounts: [{ ...acc, label: 'max', email: 'a@x', name: 'Work' }], missing: 0, scanning: false },
    }),
    { from: 0, to: 1, by: 'week', tz: 'UTC' },
  )
  const t = table(m, { by: 'account' })
  expect(t).toContain('claude · Work · max')
  expect(t).toContain('claude · b@x · max')
  expect(t.split('\n').length).toBe(4) // header, two accounts, total
})

test('totals count a session in several rows once', () => {
  const t = totals([
    row(),
    row({ model: 'claude-haiku-5-5', messages: 0 }),
    row({ period: '2026-11-02', sessionIds: ['s1', 's3'], sessions: 2 }),
  ])
  expect([t.sessions, t.messages]).toEqual([2, 4])
})

test("a chat's spend sums its turns' cost and every token, cache included; undefined until a turn reports it", () => {
  const end = (costUsd?: number, n = 0) =>
    ({
      type: 'turn_end',
      turn: 1,
      costUsd,
      usage: n ? [{ model: 'm', tokens: { in: n, out: n, cacheRead: n, cacheWrite: n } }] : undefined,
    }) as SessionEvent
  expect(spentOf([])).toEqual({ cost: undefined, used: undefined })
  expect(spentOf([end(0.5, 10), { type: 'turn_start', turn: 2 } as SessionEvent, end(0.25, 100)])).toEqual({
    cost: 0.75,
    used: 440,
  })
  expect(spentOf([end(undefined, 1)])).toEqual({ cost: undefined, used: 4 })
})

const reading = (id: string | undefined, fetchedAt: number, pct = 0): AgentUsage => ({
  ...(id && { account: { id, kind: 'subscription' } }),
  windows: [{ label: '5h', usedPercent: pct, resetsAt: null }],
  fetchedAt,
})

test("accounts over hosts: one entry per account, its freshest reading and every host; a key's spend summed", () => {
  const es = accountsOf([
    { host: 'a', agent: 'claude', u: reading('me@x', 1, 10) },
    { host: 'b', agent: 'claude', u: reading('me@x', 2, 20) },
    { host: 'c', agent: 'claude', u: { ...reading('me@x', 3), windows: [], error: 'timed out' } }, // hides no limits
    { host: 'b', agent: 'codex', u: reading('me@x', 1) }, // same id, another agent: another account
    { host: 'a', agent: 'opencode', u: reading(undefined, 1) },
    { host: 'b', agent: 'opencode', u: reading(undefined, 1) },
    { host: 'a', agent: 'grok', u: null, missing: true }, // no login: one entry for its hosts
    { host: 'b', agent: 'grok', u: null, missing: true },
    { host: 'c', agent: 'grok', u: null }, // still loading
  ])
  expect(es.map((e) => [e.key, e.hosts])).toEqual([
    ['claude:me@x', ['a', 'b', 'c']],
    ['codex:me@x', ['b']],
    ['c/grok', ['c']],
    ['grok:', ['a', 'b']],
    ['a/opencode', ['a']],
    ['b/opencode', ['b']],
  ])
  expect(es[0]!.u!.windows[0]!.usedPercent).toBe(20)
  // a key's spend adds up over its hosts, the freshest reading does not replace it
  const key = (fetchedAt: number, day: number, month: number, unpriced = false): AgentUsage => ({
    account: { id: 'k', kind: 'apiKey' },
    windows: [],
    spent: { day, month, unpriced },
    fetchedAt,
  })
  const [k] = accountsOf([
    { host: 'a', agent: 'claude', u: key(1, 1, 10) },
    { host: 'b', agent: 'claude', u: key(2, 2, 20, true) },
  ])
  expect(k!.spent).toEqual({ day: 3, month: 30, unpriced: true })
  // a hide on one host holds when a fresher host missed it (it was offline at the hide)
  const hid = (fetchedAt: number, hidden: boolean): AgentUsage => ({
    account: { id: 'me@x', kind: 'subscription', ...(hidden && { hidden: true as const }) },
    windows: [],
    fetchedAt,
  })
  const at = (old: boolean, fresh: boolean) =>
    accountsOf([
      { host: 'a', agent: 'claude', u: hid(1, old) },
      { host: 'b', agent: 'claude', u: hid(2, fresh) },
    ])[0]!.hidden
  expect([at(true, false), at(false, true), at(false, false)]).toEqual([true, true, undefined])
})
