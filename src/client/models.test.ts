import { expect, test } from 'bun:test'

import type { UsageWindow } from '../protocol.ts'
import { byEffort, creditsText, limitScale, nextEffort, railWindows, typesafeOf } from './models.ts'

test('byEffort: levels from the lowest up; an unknown level last, in the agent order', () => {
  for (const [raw, sorted] of [
    [
      ['xhigh', 'high', 'medium', 'low'],
      ['low', 'medium', 'high', 'xhigh'],
    ],
    [
      ['low', 'medium', 'high', 'xhigh', 'max'],
      ['low', 'medium', 'high', 'xhigh', 'max'],
    ],
    [
      ['ultra', 'max', 'low', 'medium'],
      ['low', 'medium', 'max', 'ultra'],
    ],
    [
      ['high', 'none', 'minimal'],
      ['none', 'minimal', 'high'],
    ],
    [
      ['b', 'high', 'a', 'low'],
      ['low', 'high', 'b', 'a'],
    ],
  ])
    expect(byEffort(raw!)).toEqual(sorted!)
})

const win = (label: string, usedPercent: number): UsageWindow => ({ label, usedPercent, resetsAt: null })

test('railWindows keeps the 5-hour window and the week, in that order, even when the week is fuller', () => {
  expect(railWindows([win('week', 39), win('5h', 88)]).map((w) => w?.label)).toEqual(['5h', 'week'])
  expect(railWindows([win('week', 39)]).map((w) => w?.label ?? null)).toEqual([null, 'week'])
  expect(railWindows([win('week:Fable', 4), win('5h:Fable', 2)]).map((w) => w?.label)).toEqual([
    '5h:Fable',
    'week:Fable',
  ])
})

test('limit scale shares the elapsed marker across normal, ahead, exhausted and unknown windows', () => {
  const now = 20 * 3_600_000
  const window = { label: '5h', resetsAt: now + 2.5 * 3_600_000 }
  const cases: ReturnType<typeof limitScale>[] = [
    { used: 30, mark: 50, state: null },
    { used: 70, mark: 50, state: 'ahead' },
    { used: 100, mark: 50, state: 'done' },
    { used: null, mark: 50, state: null },
  ]
  for (const expected of cases) expect(limitScale({ ...window, usedPercent: expected.used }, now)).toEqual(expected)
  expect(limitScale({ ...window, usedPercent: null, status: 'rejected' }, now)).toEqual(cases[2]!)
  expect(limitScale({ ...window, usedPercent: 70, resetsAt: null }, now)).toEqual({
    used: 70,
    mark: null,
    state: null,
  })
})

test("nextEffort cycles the model's levels, then back to the default", () => {
  expect(nextEffort(['low', 'high'], '')).toBe('low')
  expect(nextEffort(['low', 'high'], 'low')).toBe('high')
  expect(nextEffort(['low', 'high'], 'high')).toBe('')
  expect(nextEffort(['low', 'high'], 'gone')).toBe('')
})

test('typesafeOf: a hostd before 0.9.1 holds host.typesafe and takes its patch there; a newer one decision.typesafe', () => {
  const old = typesafeOf({ typesafe: { model: 'jev-2' } })
  expect([old.provider.model, old.provider.key, old.patch({ url: null })]).toEqual([
    'jev-2',
    'TYPESAFE_API_KEY',
    { typesafe: { url: null } },
  ])
  const now = typesafeOf({ decision: { typesafe: { key: 'TS_KEY' } }, typesafe: { model: 'stale' } })
  expect([now.provider.model, now.provider.key, now.patch({ model: 'm' })]).toEqual([
    'jev-latest',
    'TS_KEY',
    { decision: { typesafe: { model: 'm' } } },
  ])
})

// codex's credits read as a balance: a gateway's spend with no cap must not.
test("creditsText: a codex gateway's month spend with no cap, in USD or in credits, not codex's balance", () => {
  expect(creditsText({ used: 50, limit: null, currency: 'USD', source: 'codex' })).toBe('$50.00 used · no limit')
  expect(creditsText({ used: 7, limit: null, source: 'codex' })).toBe('7 credits used · no limit')
  expect(creditsText({ balance: '3', unlimited: false, source: 'codex' })).toBe('Balance: 3')
})
