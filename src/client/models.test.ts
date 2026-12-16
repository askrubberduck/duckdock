import { expect, test } from 'bun:test'

import type { UsageWindow } from '../protocol.ts'
import { byEffort, nextEffort, railWindows, typesafeOf } from './models.ts'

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
