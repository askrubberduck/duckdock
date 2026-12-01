import { expect, test } from 'bun:test'

import { canSquash, checkTiming, diffBases as withHints } from '../client/prs.ts'
import type { PullRequest } from '../protocol.ts'
import { checkMsg } from './panel-pr.tsx'

const diffBases = (...a: Parameters<typeof withHints>) => withHints(...a).map(({ hint: _, ...b }) => b)

const pr = (number: number, head: string, base: string, o: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: '',
  url: '',
  author: '',
  head,
  base,
  state: 'open',
  draft: false,
  crossRepo: false,
  review: null,
  checks: null,
  mergeable: 'clean',
  updatedAt: '',
  ...o,
})

test("Changes bases: this PR's branch, the PRs below nearest first (the nearest is the default), then the trunk", () => {
  const stack = [pr(41, 'a', 'main'), pr(42, 'b', 'a'), pr(43, 'c', 'b'), pr(44, 'd', 'c')]
  expect(diffBases(stack[2], stack)).toEqual([
    { value: 'c', label: '#43' },
    { label: '#42' },
    { value: 'a', label: '#41' },
    { value: 'main', label: 'main' },
  ])
  expect(diffBases(stack[0], stack)).toEqual([{ value: 'a', label: '#41' }, { label: 'main' }]) // bottom: its base is the trunk
  expect(diffBases(pr(7, 'x', 'main'), null)).toEqual([{ value: 'x', label: '#7' }, { label: 'main' }])
  expect(diffBases(pr(8, 'pr/8', 'main', { crossRepo: true }), null)).toEqual([{ label: 'main' }]) // a fork's head is not on origin
  expect(diffBases(pr(9, 'y', 'main', { state: 'merged' }), null)).toEqual([])
  expect(diffBases(undefined, null)).toEqual([])
})

test('check timing uses the reported start and end and ticks only while pending', () => {
  const from = Date.UTC(2026, 9, 1),
    to = from + 6000
  const startedAt = new Date(from).toISOString(),
    completedAt = new Date(to).toISOString()
  expect(checkTiming({ name: 't', state: 'pass', startedAt, completedAt })).toEqual({ from, to })
  expect(checkTiming({ name: 't', state: 'pending', startedAt })).toEqual({ from, to: undefined })
  expect(checkTiming({ name: 't', state: 'pending' })).toBeUndefined()
  expect(checkTiming({ name: 't', state: 'pass', startedAt })).toBeUndefined()
  expect(checkTiming({ name: 't', state: 'skipped', startedAt, completedAt })).toBeUndefined()
})

test('squash and merge only on a hostd that has pr.merge (0.2.51 on)', () => {
  expect([
    canSquash('0.2.51+abc'),
    canSquash('0.3.0+x'),
    canSquash('0.2.50+abc'),
    canSquash('0.2.9+x'),
    canSquash(undefined),
  ]).toEqual([true, true, false, false, false])
})

test('Send to agent under a failed check: the message says the log tail is attached and fences it; no log, no fence', () => {
  const m = checkMsg('test (macos-14)', 7, 'a\nb')
  expect(m).toStartWith('Check "test (macos-14)" fails on PR #7. The tail of its failed log')
  expect(m).toEndWith('\n\n```\na\nb\n```')
  expect(checkMsg('lint', 7, '')).toBe('Check "lint" fails on PR #7; fix the cause.')
})
