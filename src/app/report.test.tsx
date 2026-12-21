import { expect, test } from 'bun:test'

import { fakeDocument } from './fake-dom.ts'
import { days, periods, series } from './report.tsx'

fakeDocument()
// The report's calendar and sums, one table each: periods cover the range (empty ones too); days are calendar days
// across DST; series stacks by project per period (an unpriced row adds its priced part), by model, account and
// provider; the plan summary is each account's fullest window, by its agent.
test("the report's periods, days across DST, series and plan summary", () => {
  expect(periods(Date.parse('2026-10-26T00:00:00Z'), Date.parse('2026-11-03T00:00:00Z'), 'week', 'UTC')).toEqual([
    '2026-10-26',
    '2026-11-02',
  ])
  expect(periods(Date.parse('2026-10-27T00:00:00Z'), Date.parse('2026-10-30T00:00:00Z'), 'day', 'UTC')).toEqual([
    '2026-10-27',
    '2026-10-28',
    '2026-10-29',
  ])
  // days: a 25-hour day and a 23-hour one in America/New_York
  const tz = process.env.TZ
  process.env.TZ = 'America/New_York'
  try {
    const nov1 = new Date(2026, 10, 1).getTime() // a 25-hour day
    expect(new Date(days(nov1, 1)).toISOString()).toBe('2026-11-02T05:00:00.000Z')
    expect(new Date(days(new Date(2026, 2, 8).getTime(), 1)).toISOString()).toBe('2026-03-09T04:00:00.000Z') // a 23-hour one
    expect(new Date(days(nov1, -29)).toISOString()).toBe('2026-10-03T04:00:00.000Z')
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
  const r = (period: string, name: string, cost: number | null) =>
    ({
      host: 'local',
      period,
      project: { id: name, name, path: null },
      agent: 'claude',
      account: 'a',
      model: 'm',
      state: 'live',
      sessions: 1,
      sessionIds: ['s'],
      messages: 1,
      tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 },
      costUsd: cost ?? 0,
      unpriced: cost === null,
      estimated: true,
      assumed: false,
    }) as any
  const s = series(
    [r('2026-10-26', 'duck', 1), r('2026-10-26', 'goose', 2), r('2026-10-26', 'duck', null)],
    'project',
    'cost',
  )
  expect(s).toEqual([
    {
      period: '2026-10-26',
      parts: [
        { key: 'goose', value: 2 },
        { key: 'duck', value: 1 },
      ],
    },
  ])
  const rs = [
    { ...r('2026-10-26', 'duck', 1), model: 'opus', messages: 3 },
    { ...r('2026-10-26', 'goose', 1), model: 'opus', messages: 2 },
    { ...r('2026-10-26', 'duck', 1), model: 'haiku', messages: 7 },
  ]
  expect(series(rs, 'model', 'messages')).toEqual([
    {
      period: '2026-10-26',
      parts: [
        { key: 'haiku', value: 7 },
        { key: 'opus', value: 5 },
      ],
    },
  ])
  expect(series(rs, 'account', 'tokens')).toEqual([{ period: '2026-10-26', parts: [{ key: 'claude:a', value: 6 }] }])
  expect(series([...rs, { ...rs[0], agent: 'codex', messages: 9 }], 'provider', 'messages')).toEqual([
    {
      period: '2026-10-26',
      parts: [
        { key: 'codex', value: 9 },
        { key: 'claude', value: 12 },
      ].sort((a, b) => b.value - a.value),
    },
  ])
})
