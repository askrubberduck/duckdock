import { expect, test } from 'bun:test'

import { byEffort, nextEffort } from './models.ts'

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

test("nextEffort cycles the model's levels, then back to the default", () => {
  expect(nextEffort(['low', 'high'], '')).toBe('low')
  expect(nextEffort(['low', 'high'], 'low')).toBe('high')
  expect(nextEffort(['low', 'high'], 'high')).toBe('')
  expect(nextEffort(['low', 'high'], 'gone')).toBe('')
})
