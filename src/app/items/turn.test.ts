import { expect, test } from 'bun:test'

import { turnMenu } from './turn.tsx'

// Mid-turn a new tab or workspace from here still works; only the rewind waits. A waiting plan has no rewind or review.
test('turn menu: mid-turn only the rewind is off; a plan gets the two forks', () => {
  const calls: unknown[] = []
  const fork = (how: string, at: number) => void calls.push([how, at])
  const items = turnMenu({ seq: 7, busy: true, end: { turn: 2, last: false } }, fork).filter((x) => x !== null)
  expect(items.map((x) => !!x.disabled)).toEqual([false, false, true, false])
  for (const x of items) x.act?.()
  expect(calls).toEqual([
    ['tab', 7],
    ['workspace', 7],
    ['reset', 7],
    ['review', 2],
  ])
  expect(turnMenu({ seq: 9, busy: true }, fork)).toHaveLength(2)
})
