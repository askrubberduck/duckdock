import { expect, test } from 'bun:test'

import type { PullRequest } from '../protocol.ts'
import { prOf, stackOf } from './prs.ts'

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
  mergeable: 'unknown',
  updatedAt: '',
  ...o,
})
const nums = (s: PullRequest[] | null) => s?.map((p) => p.number) ?? null

test('stackOf: siblings on one head are listed; a cycle ends; a merged middle PR breaks the chain', () => {
  const [a, b, c1, c2, d] = [pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(5, 'c1', 'b'), pr(3, 'c2', 'b'), pr(6, 'd', 'c2')]
  expect(nums(stackOf([d, c1, c2, b, a], b))).toEqual([1, 2, 3, 5, 6])
  expect(nums(stackOf([pr(1, 'x', 'y'), pr(2, 'y', 'x')], pr(1, 'x', 'y')))).toEqual([2, 1])
  const mid = pr(2, 'b', 'a', { state: 'merged' })
  const prs = [pr(1, 'a', 'main'), mid, pr(3, 'c', 'b')]
  expect(stackOf(prs, prs[0]!)).toBeNull()
  expect(stackOf(prs, prs[2]!)).toBeNull()
  expect(stackOf([pr(1, 'a', 'main'), pr(2, 'b', 'a', { crossRepo: true })], pr(1, 'a', 'main'))).toBeNull()
})

// gh stack merge lands a whole stack within seconds and keeps each PR's base.
test('stackOf of a merged PR: the merged layers; a reused branch name takes the latest layer merged before', () => {
  const m = (number: number, head: string, base: string, at: string) =>
    pr(number, head, base, { state: 'merged', mergedAt: `2026-12-02T04:34:${at}Z` })
  const stack = [m(3, 'c', 'b', '05'), m(2, 'b', 'a', '04'), m(1, 'a', 'main', '02')]
  for (const p of stack) expect([p.number, nums(stackOf(stack, p))]).toEqual([p.number, [1, 2, 3]])
  expect(stackOf([...stack, pr(4, 'd', 'c')], pr(4, 'd', 'c'))).toBeNull() // open ones do not mix in
  expect(stackOf([m(1, 'a', 'main', '02'), { ...m(2, 'b', 'a', '04'), crossRepo: true }], stack[2]!)).toBeNull()
  // 'a' was used before (8, its layer 9) and again after the stack (10)
  const all = [m(10, 'a', 'main', '30'), ...stack, m(9, 'old', 'a', '01'), m(8, 'a', 'main', '00')]
  const cases: [number, number[] | null][] = [
    [1, [1, 2, 3]],
    [2, [1, 2, 3]],
    [3, [1, 2, 3]],
    [8, [8, 9]],
    [9, [8, 9]],
    [10, null],
  ]
  for (const [n, want] of cases)
    expect([
      n,
      nums(
        stackOf(
          all,
          all.find((p) => p.number === n)!,
        ),
      ),
    ]).toEqual([n, want])
})

test('stackOf of a merged PR: PRs merged into a long-lived branch after its release are no stack', () => {
  const m = (number: number, head: string, base: string, at: string) =>
    pr(number, head, base, { state: 'merged', mergedAt: `2026-12-02T04:34:${at}Z` })
  const all = [m(1, 'develop', 'main', '01'), m(2, 'x', 'develop', '02'), m(3, 'y', 'develop', '03')]
  for (const p of all) expect([p.number, stackOf(all, p)]).toEqual([p.number, null])
})

test('prOf: open before the latest merged; fork PRs only by pr/<n>; no branch, no PR', () => {
  const prs = [
    pr(1, 'feat', 'main', { state: 'merged', mergedAt: '2026-01-01T00:00:00Z' }),
    pr(2, 'feat', 'main', { state: 'merged', mergedAt: '2026-03-01T00:00:00Z' }),
    pr(3, 'fix', 'main', { crossRepo: true }),
    pr(4, 'fix', 'main', { state: 'merged', mergedAt: '2026-02-01T00:00:00Z' }),
  ]
  expect(prOf(prs, 'feat')?.number).toBe(2)
  expect(prOf([...prs, pr(5, 'feat', 'main')], 'feat')?.number).toBe(5)
  expect(prOf(prs, 'fix')?.number).toBe(4)
  expect(prOf(prs, 'pr/3')?.number).toBe(3)
  expect(prOf(prs, null)).toBeUndefined()
  expect(prOf(prs, 'other')).toBeUndefined()
  // since (the workspace's creation): merged PRs before it are a reused name's; open ones always count.
  expect(prOf(prs, 'feat', Date.parse('2026-02-01T00:00:00Z'))?.number).toBe(2)
  expect(prOf(prs, 'feat', Date.parse('2026-04-01T00:00:00Z'))).toBeUndefined()
  expect(prOf([...prs, pr(5, 'feat', 'main')], 'feat', Date.parse('2026-04-01T00:00:00Z'))?.number).toBe(5)
})
