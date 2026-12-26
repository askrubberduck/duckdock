import { expect, test } from 'bun:test'

import type { AutomationRun } from '../protocol.ts'
import { lastDue, standsStill } from './automation-policy.ts'

// A wrong time runs the human's work twice, or not at all.
test('a schedule is due once for the newest time that passed, over a sleep and a clock change', () => {
  const at = (s: string) => Date.parse(s),
    daily = { cron: '30 2 * * *', tz: 'Europe/Berlin' },
    five = { cron: '*/5 * * * *', tz: 'UTC' }
  const cases: [string, typeof daily, string, string, string | null][] = [
    ['nothing yet', five, '2026-01-01T10:00:00Z', '2026-01-01T10:04:59Z', null],
    ['on the minute', five, '2026-01-01T10:00:00Z', '2026-01-01T10:05:00Z', '2026-01-01T10:05:00Z'],
    ['a time that ran is not due again', five, '2026-01-01T10:05:00Z', '2026-01-01T10:06:00Z', null],
    ['a week asleep: the newest alone', five, '2026-01-01T10:01:00Z', '2026-01-08T10:03:00Z', '2026-01-08T10:00:00Z'],
    ['its own zone', daily, '2026-01-01T00:00:00Z', '2026-01-01T12:00:00Z', '2026-01-01T01:30:00Z'],
    [
      '02:30 skipped in spring: an hour later',
      daily,
      '2026-03-28T12:00:00Z',
      '2026-03-29T12:00:00Z',
      '2026-03-29T01:30:00Z',
    ],
    ['02:30 twice in autumn: the first', daily, '2026-10-24T12:00:00Z', '2026-10-25T12:00:00Z', '2026-10-25T00:30:00Z'],
    ['and not the second', daily, '2026-10-25T00:30:00Z', '2026-10-25T12:00:00Z', null],
    ['the clock went back', five, '2026-01-01T10:05:00Z', '2026-01-01T09:00:00Z', null],
  ]
  for (const [name, s, since, now, due] of cases)
    expect([name, lastDue(s, at(since), at(now))]).toEqual([name, due && at(due)])
})

// Without it a broken automation spends tokens for ever; with it too eager, one stops for good.
test('a place stands still after three failures in a row, till the human runs it', () => {
  // newest first: o ok, e error, u unknown; a capital: the human's own run
  const still = (runs: string) =>
    standsStill(
      [...runs].map((c) => ({
        state: ({ o: 'ok', e: 'error', u: 'unknown' } as const)[c.toLowerCase() as 'o'],
        source: c === c.toLowerCase() ? 'schedule' : 'manual',
      })) satisfies Pick<AutomationRun, 'state' | 'source'>[],
    )
  const cases = {
    '': false,
    ee: false,
    eee: true,
    eue: true,
    eoe: false,
    oee: false,
    Eee: false,
    eEe: false,
    eeE: true,
  }
  for (const [runs, want] of Object.entries(cases)) expect([runs, still(runs)]).toEqual([runs, want])
})
