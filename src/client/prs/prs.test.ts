import { expect, test } from 'bun:test'

import { HostError, type PullRequest, type Workspace } from '../../protocol.ts'
import type { HostState } from '../types.ts'
import {
  askedPick,
  diffBases,
  diffLayers,
  layerRebase,
  prOf,
  stackGate,
  stackOf,
  switchPr,
  type PrSwitchDeps,
} from './prs.ts'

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

// GitHub's own stack wins over the chain: a merged middle layer stays in, and a PR that only looks stacked is not.
test("stackOf: GitHub's stack, by position, merged layers too; the Changes tab skips merged layers", () => {
  const st = (position: number) => ({ stack: { number: 9, position, size: 3, base: 'main' } })
  const [a, b, c] = [pr(1, 'a', 'main', st(1)), pr(2, 'b', 'a', { ...st(2), state: 'merged' }), pr(3, 'c', 'b', st(3))]
  const lookalike = pr(4, 'd', 'c') // based on c's head, but not in the stack
  for (const p of [a, b, c]) expect([p.number, nums(stackOf([lookalike, c, b, a], p))]).toEqual([p.number, [1, 2, 3]])
  expect(stackOf([lookalike, c, b, a], lookalike)).toBeNull() // the guess would put it on top of c
  // b merged, c not retargeted yet: c's own base is still b's branch
  expect(diffBases(c, stackOf([a, b, c], c)).map((d) => [d.label, d.value])).toEqual([
    ['#3', 'c'],
    ['#2', undefined],
    ['#1', 'a'],
    ['main', 'main'],
  ])
  const retargeted = { ...c, base: 'a' }
  expect(diffBases(retargeted, stackOf([a, b, retargeted], retargeted)).map((d) => d.label)).toEqual([
    '#3',
    '#1',
    'main',
  ])
})

// Catches: a layer's press that compares with the layer itself, not with the one below it, so its own changes are missing.
test('diffLayers: a layer below takes the changes from it up to the PR; one above has no pick', () => {
  const all = [pr(1, 'a', 'main'), pr(2, 'b', 'a'), pr(3, 'c', 'b'), pr(4, 'd', 'c')]
  const rows = (pick: string) => diffLayers(all[2], all, pick).map((r) => [r.pr.number, r.pick, r.on])
  expect(rows('')).toEqual([
    [4, undefined, false],
    [3, '', true],
    [2, 'b:a', false],
    [1, 'b:main', false],
  ])
  expect(rows('b:a').map((r) => r[2])).toEqual([false, true, true, false])
  expect(rows('u').some((r) => r[2])).toBe(false)
  // at the bottom only the trunk is below
  expect(diffLayers(all[0], all, '').at(-1)).toMatchObject({ pick: '', on: true })
})

// Catches: a merge of the stack offered while a layer below fails, or held by a merged layer or by one above.
test('stackGate: the open layers up to the PR, held by the lowest that fails, runs, conflicts, is a draft or behind', () => {
  const gate = (stack: PullRequest[], at: number) => {
    const g = stackGate(stack, stack[at]!)
    return g ? [nums(g.merges), g.hold ? [g.hold.pr.number, g.hold.why] : null] : null
  }
  const ok = (n: number, o: Partial<PullRequest> = {}) =>
    pr(n, `b${n}`, 'x', { stack: { number: 9, position: n, size: 3, base: 'main' }, ...o })
  expect(gate([ok(1, { state: 'merged', checks: 'fail' }), ok(2), ok(3, { checks: 'fail' })], 1)).toEqual([[2], null])
  expect(gate([ok(1, { checks: 'pending' }), ok(2, { draft: true }), ok(3)], 2)).toEqual([
    [1, 2, 3],
    [1, 'pending'],
  ])
  expect(gate([ok(1), ok(2, { mergeable: 'conflict' }), ok(3)], 2)).toEqual([
    [1, 2, 3],
    [2, 'conflict'],
  ])
  // its own failure is prMain's; its own base that moved on holds the stack
  expect(gate([ok(1), ok(2, { checks: 'fail' })], 1)).toEqual([[1, 2], null])
  expect(gate([ok(1), ok(2, { behind: true })], 1)).toEqual([
    [1, 2],
    [2, 'behind'],
  ])
})

// Catches: a layer rebased onto a merged branch instead of the trunk, or its own commits counted from the wrong
// branch after the layer below merged.
test('layerRebase: onto the nearest open layer below, else the trunk; from the layer just below when it differs', () => {
  const st = (position: number) => ({ stack: { number: 9, position, size: 3, base: 'main' } })
  const [a, b, c] = [pr(1, 'a', 'main', st(1)), pr(2, 'b', 'a', st(2)), pr(3, 'c', 'b', st(3))]
  const merged = { ...b, state: 'merged' as const }
  const cases: [string, PullRequest[], PullRequest, ReturnType<typeof layerRebase>][] = [
    ['open below', [a, b, c], c, { onto: 'b', due: false }],
    ['merged just below', [a, merged, c], c, { onto: 'a', from: 'b', retarget: true, due: true }],
    ['bottom layer', [a, b, c], a, { onto: 'main', due: false }],
    ['behind', [a, b, { ...c, behind: true }], { ...c, behind: true }, { onto: 'b', due: true }],
    ['conflict', [a, { ...b, mergeable: 'conflict' }], { ...b, mergeable: 'conflict' }, { onto: 'a', due: true }],
    [
      'merged itself',
      [a, { ...b, state: 'merged', behind: true }],
      { ...b, state: 'merged', behind: true },
      { onto: 'a', due: false },
    ],
    // a closed layer below that never merged: no retarget, no offer while c is not behind
    ['closed just below', [a, { ...b, state: 'closed' }, c], c, { onto: 'a', from: 'b', due: false }],
    // a stale list: the PR left the stack, so no layer below is known; nothing is offered
    ['not in the stack', [a, b], { ...c, behind: true }, { onto: 'a', due: false }],
  ]
  for (const [name, stack, p, want] of cases) expect({ name, ...layerRebase(stack, p) }).toEqual({ name, ...want })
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

// A frontend that skipped these gave a merged PR a switch, or lost a dirty tree's checkpoint.
function rig(o: { dirty: boolean; switchFails?: boolean }) {
  const w = { id: 'w1', projectId: 'p1', name: 'w', branch: 'x' } as Workspace
  const h = { name: 'h', workspaces: [w], projects: [{ id: 'p1' }] } as HostState
  const calls: { op: string; force?: boolean }[] = []
  const asked: { act: () => Promise<unknown> }[] = []
  const toasts: [string, string?][] = []
  const d = {
    call: async (_h: string, op: string, p: { force?: boolean }) => {
      calls.push({ op, force: p.force })
      if (op === 'workspace.switch' && o.switchFails && !p.force) throw new HostError('dirty', 'dirty')
      return op === 'workspace.status' ? { dirty: o.dirty } : w
    },
    notify: (x: string, l?: string) => void toasts.push([x, l]),
    pickWs: () => {},
    ask: (c: { act: () => Promise<unknown> }) => void asked.push(c),
    newWs: async () => w,
    refresh: () => {},
  } satisfies Partial<Omit<PrSwitchDeps, 'call'>> & { call: unknown }
  return { w, h, calls, asked, toasts, d: d as unknown as PrSwitchDeps }
}

test('switchPr: a merged PR is refused before any call', async () => {
  const r = rig({ dirty: false })
  await switchPr(r.d, r.h, r.w, pr(7, 'z', 'main', { state: 'merged' }))
  expect(r.calls).toEqual([])
  expect(r.toasts[0]![1]).toBe('error')
})

test('switchPr: a dirty tree asks, then forces', async () => {
  const r = rig({ dirty: true })
  await switchPr(r.d, r.h, r.w, pr(8, 'y', 'main'))
  expect(r.asked).toHaveLength(1)
  await r.asked[0]!.act()
  expect(r.calls).toEqual([{ op: 'workspace.status' }, { op: 'workspace.switch', force: true }])
})

test('switchPr: a tree that turned dirty after the confirm gets the dirty question, then forces', async () => {
  const r = rig({ dirty: false, switchFails: true })
  await switchPr(r.d, r.h, r.w, pr(8, 'y', 'main'))
  await r.asked[0]!.act()
  expect(r.asked).toHaveLength(2)
  await r.asked[1]!.act()
  expect(r.calls.at(-1)).toEqual({ op: 'workspace.switch', force: true })
})

// Catches: "the changes of this layer" over the whole stack's, in a workspace whose stack was built in place.
test('askedPick: the default view names the layer below when the workspace has another base', () => {
  const all = [pr(1, 'a', 'main'), pr(2, 'b', 'a')]
  const ask = (pick: string, baseBranch: string, n = 1) => askedPick(pick, all[n], all, { baseBranch })
  expect(ask('', 'main')).toBe('b:a')
  expect(ask('', 'a')).toBe('')
  expect(ask('u', 'main')).toBe('u')
  expect(ask('', 'develop', 0)).toBe('') // the trunk is hostd's own to name
})
