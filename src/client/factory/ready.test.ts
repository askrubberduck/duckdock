import { expect, test } from 'bun:test'

import { type FactoryReadyRow } from '../../protocol.ts'
import { fixesOf } from './ready.ts'

const row = (
  key: string,
  o: Partial<
    Record<'tracker' | 'factory' | 'open' | 'criteria' | 'kind' | 'blockers' | 'line' | 'epic', [boolean, string]>
  > = {},
): FactoryReadyRow => {
  const facts = (['tracker', 'factory', 'open', 'criteria', 'kind', 'blockers', 'line', 'epic'] as const).map((id) => ({
    id,
    ok: o[id]?.[0] ?? true,
    detail:
      o[id]?.[1]
      ?? {
        tracker: 'linear',
        factory: '',
        open: 'Todo',
        criteria: '3',
        kind: 'code',
        blockers: '',
        line: '',
        epic: '0',
      }[id],
  }))
  return {
    key,
    title: `${key} title`,
    url: '',
    kind: 'code',
    brief: `${key}: brief`,
    facts,
    ready: facts.every((f) => f.ok || f.id === 'blockers'),
    blocks: [],
  }
}

test('what to fix in a ticket: its failed facts, a closed ticket alone; an open blocker is waited for, and the foreman writes the criteria', () => {
  const red = row('ENG-2', {
    criteria: [false, '0'],
    blockers: [false, 'ENG-7 In Progress'],
    line: [false, 'build'],
  })
  expect(fixesOf(red)).toBe('add an “Acceptance criteria” list to the description; on the line: building') // no foreman
  const wrote = { ...red, facts: red.facts.map((f) => (f.id === 'criteria' ? { ...f, writes: true as const } : f)) }
  expect(fixesOf(wrote)).toBe('on the line: building')
  expect(fixesOf(row('ENG-4', { open: [false, 'Done'], epic: [false, '2'] }))).toBe(
    'the ticket is Done: only an open ticket goes on the line',
  )
  // E1, E8: hostd's why, as it is
  const unread = row('ENG-6', {
    tracker: [false, "ENG-6 is no ticket of this repo's mapped tracker here"],
    factory: [false, 'project demo has no factory settings ([factory] in its settings)'],
  })
  expect(fixesOf(unread)).toBe(
    "ENG-6 is no ticket of this repo's mapped tracker here; project demo has no factory settings ([factory] in its settings)",
  )
})
