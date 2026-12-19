import { expect, test } from 'bun:test'

import { prRole, prWords } from '../client/look.ts'
import { checkTiming, diffBases as withHints } from '../client/prs.ts'
import type { PullRequest } from '../protocol.ts'
import { checkMsg } from './pr-checks.tsx'
import { prMain } from './pr-parts.tsx'

const diffBases = (...a: Parameters<typeof withHints>) => withHints(...a).map(({ hint: _, ...b }) => b)

const pr = (number: number, head: string, base: string, o: Partial<PullRequest> = {}): PullRequest => ({
  number,
  forge: 'github',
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

test('Send to agent under a failed check: the message says the log tail is attached and fences it; no log, no fence', () => {
  const m = checkMsg('test (macos-14)', 7, 'a\nb')
  expect(m).toStartWith('Check "test (macos-14)" fails on PR #7. The tail of its failed log')
  expect(m).toEndWith('\n\n```\na\nb\n```')
  expect(checkMsg('lint', 7, '')).toBe('Check "lint" fails on PR #7; fix the cause.')
})

// Catches: a wrong main action, an Archive of the current workspace from another branch's merged PR in a tab.
test("the PR's main action and what blocks it", () => {
  const ws = (o: { archivedAt?: number } = {}): Parameters<typeof prMain>[1] => ({
    branch: 'a',
    mode: 'worktree',
    ...o,
  })
  const merged = { state: 'merged', mergedAt: '2026-11-30T00:00:00Z' } as const
  const cases = [
    ['draft', pr(1, 'a', 'main', { draft: true }), ws(), { act: 'ready' }],
    ['open, conflict', pr(1, 'a', 'main', { mergeable: 'conflict' }), ws(), { act: 'merge', why: 'conflict' }],
    ['open, a check failed', pr(1, 'a', 'main', { checks: 'fail' }), ws(), { act: 'merge', why: 'failed' }],
    ['open, review required', pr(1, 'a', 'main', { review: 'required' }), ws(), { act: 'merge', why: 'review' }],
    ['open, blocked or behind', pr(1, 'a', 'main', { mergeable: 'blocked' }), ws(), { act: 'merge', why: 'blocked' }],
    ['open, clean', pr(1, 'a', 'main'), ws(), { act: 'merge' }],
    [
      'open, review required, checks running',
      pr(1, 'a', 'main', { review: 'required', checks: 'pending' }),
      ws(),
      { act: 'merge', why: 'review' },
    ],
    ['merged, own worktree', pr(1, 'a', 'main', merged), ws(), { act: 'archive' }],
    ["merged, another branch's PR", pr(2, 'b', 'main', merged), ws(), { act: null }],
    ['merged, archived workspace', pr(1, 'a', 'main', merged), ws({ archivedAt: 1 }), { act: null }],
  ] as const
  for (const [name, p, w, want] of cases) expect([name, prMain(p, w)]).toEqual([name, want])
})

// Catches: the side list's badge and the panel's head telling one PR's status two ways (green while checks run).
test("a PR's status reads the same in the badge and the panel's head", () => {
  const cases = [
    ['checks running', { checks: 'pending' }, 'gh-attention', 'Checks are running'],
    [
      'checks running, review required',
      { checks: 'pending', review: 'required' },
      'gh-attention',
      'Checks are running',
    ],
    ['conflict, checks running', { checks: 'pending', mergeable: 'conflict' }, 'gh-danger', 'Conflicts with main'],
    ['checks failed', { checks: 'fail' }, 'gh-danger', 'Checks failed'],
    ['changes requested', { review: 'changes' }, 'gh-attention', 'Changes requested'],
    ['clean', {}, 'gh-success', 'Ready to merge'],
    ['draft, checks running', { draft: true, checks: 'pending' }, 'gh-neutral', 'The PR is a draft'],
  ] as const
  for (const [name, o, role, words] of cases) {
    const p = pr(1, 'a', 'main', o)
    expect([name, prRole(p), prWords(p)]).toEqual([name, role, words])
  }
})
