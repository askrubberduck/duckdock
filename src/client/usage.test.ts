import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { type Account, HostError, type SessionEvent, type UsageReport, type UsageRow } from '../protocol.ts'
import type { Client } from './types.ts'
import { fetchReport, notes, spentOf, table, totals } from './usage.ts'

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
      old: new HostError('unknown_method', 'unknown method usage.report'),
    }),
    { from: 0, to: 1, by: 'week', tz: 'UTC' },
  )
  expect([m.rows.length, m.accounts.length, m.offline, m.outdated, m.missing, m.scanning]).toEqual([
    2,
    1,
    [],
    ['old'],
    1,
    ['box'],
  ])
  const t = totals(m.rows)
  expect([t.sessions, t.messages, t.tokens.in, t.costUsd, t.unpriced]).toEqual([2, 4, 20, 0.5, true])
  expect(table(m, { by: 'project' })).toContain('duck')
})

test('a disconnected host is offline, apart from an outdated one; table labels accounts', async () => {
  const c = fake({
    local: { rows: [row()], accounts: [{ ...acc, label: 'max', name: 'Work' }], missing: 0, scanning: false },
  })
  const m = await fetchReport(
    {
      call: c.call,
      hosts: () => [...c.hosts(), { name: 'gone', connected: false } as ReturnType<Client['hosts']>[number]],
    },
    { from: 0, to: 1, by: 'day', tz: 'UTC' },
  )
  expect([m.offline, m.outdated]).toEqual([['gone'], []])
  expect(table(m, { by: 'account' })).toContain('claude · Work')
  expect(table(m, { by: 'provider' }).split('\n')[1]).toContain('claude')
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

test('a pending account reads as words; claude and codex on one email differ by agent and plan; ru text', () => {
  const m = {
    rows: [
      { ...row({ account: 'pending' }), host: 'local' },
      { ...row(), host: 'local' },
      { ...row({ agent: 'codex' }), host: 'local' },
    ],
    accounts: [
      { ...acc, label: 'max', email: 'a@x' },
      { id: 'a@x', agent: 'codex', kind: 'subscription', label: 'pro', email: 'a@x' } as Account,
    ],
    offline: ['box'],
    outdated: [],
    missing: 2,
    scanning: [],
  }
  const en = table(m, { by: 'account' })
  expect(en).toContain('claude · account not known yet')
  expect(en).not.toContain('· pending')
  expect([en.includes('claude · a@x · max'), en.includes('codex · a@x · pro')]).toEqual([true, true])
  setLang('ru')
  try {
    const ru = table(m, { by: 'account' })
    expect(ru.split('\n')[0]).toStartWith('Шаг')
    expect(ru).toContain('claude · аккаунт ещё не известен')
    expect(ru.split('\n').at(-1)).toStartWith('Итого')
    expect(notes(m)).toEqual(['Не в сети, не учтены: box', expect.stringContaining('2')])
  } finally {
    setLang('en')
  }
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
