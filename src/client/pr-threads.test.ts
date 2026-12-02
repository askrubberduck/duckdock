import { expect, test } from 'bun:test'

import type { PrThread } from '../protocol.ts'
import { prLineThread, prLineThreads } from './pr-threads.ts'

const thread = (id: string, o: Partial<PrThread> = {}): PrThread => ({
  id,
  path: 'src/a.ts',
  line: 12,
  hunk: '',
  resolved: false,
  outdated: false,
  comments: [{ id: `${id}c1`, author: 'ann', at: '2026-11-01T10:00:00Z', body: 'why?' }],
  ...o,
})

test('a PR review thread as a line thread: its line, state, notes; an outdated one without a line stays off the diff; one on a removed line on the old side', () => {
  const calls: unknown[] = []
  const acts = {
    reply: async (thread: string, body: string) => (calls.push(['reply', thread, body]), true),
    resolve: (thread: string, resolved: boolean) => calls.push(['resolve', thread, resolved]),
  }
  const threads = [
    thread('open'),
    thread('resolved', { resolved: true }),
    thread('outdated', { line: undefined, outdated: true }),
    thread('removed', { hunk: '@@ -10,3 +10,2 @@\n ctx\n-gone' }),
    thread('several', {
      comments: [
        { id: 'a', author: 'ann', at: '2026-11-01T10:00:00Z', body: 'one' },
        { id: 'b', author: 'bob', at: '2026-11-01T11:00:00Z', body: 'two' },
      ],
    }),
  ]
  expect(
    prLineThreads({ threads }, acts).map(({ id, range, state, notes }) => ({ id, range, state, notes: notes.length })),
  ).toEqual([
    { id: 'open', range: { start: 12, end: 12 }, state: 'open', notes: 1 },
    { id: 'resolved', range: { start: 12, end: 12 }, state: 'resolved', notes: 1 },
    { id: 'removed', range: { start: 12, end: 12, side: 'deletions' }, state: 'open', notes: 1 },
    { id: 'several', range: { start: 12, end: 12 }, state: 'open', notes: 2 },
  ])
  const several = prLineThread(threads[4]!, acts)
  expect(several.notes).toEqual([
    { by: 'ann', text: 'one', at: Date.parse('2026-11-01T10:00:00Z') },
    { by: 'bob', text: 'two', at: Date.parse('2026-11-01T11:00:00Z') },
  ])
  // Reply goes to its thread; Resolve on an open card resolves it, on a resolved one opens it again
  void several.acts.reply?.('ok')
  prLineThread(threads[0]!, acts).acts.resolve?.(false)
  prLineThread(threads[1]!, acts).acts.resolve?.(true)
  expect(calls).toEqual([
    ['reply', 'several', 'ok'],
    ['resolve', 'open', true],
    ['resolve', 'resolved', false],
  ])
})
