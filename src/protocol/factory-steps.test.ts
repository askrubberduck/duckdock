import { expect, test } from 'bun:test'

import {
  canMove,
  hasPr,
  hasWindow,
  holdsTree,
  isAfterMerge,
  isBegun,
  isDead,
  isEnd,
  isJudging,
  isLive,
  isOffLine,
  isStarted,
  LINE,
  type LineFacts,
  lineOf,
  nextOf,
  notStarted,
  type Place,
  PLACES,
  placesWhere,
  placeOf,
  reaches,
  standingAt,
  stepsOf,
  takesWip,
} from './factory-steps.ts'

// What hostd counts, polls and refuses by, as the line's positions give it: a step moved or put in shows here.
test('what each place means, from its position on the line', () => {
  const at = (f: (p: Place) => boolean) => placesWhere(f).join(' ')
  expect({
    notStarted: at(notStarted),
    takesWip: at(takesWip),
    isBegun: at(isBegun),
    isJudging: at(isJudging),
    holdsTree: at(holdsTree),
    hasPr: at(hasPr),
    isLive: at(isLive),
    isStarted: at(isStarted),
    isEnd: at(isEnd),
    isOffLine: at(isOffLine),
    isDead: at(isDead),
    hasWindow: at(hasWindow),
    isAfterMerge: at(isAfterMerge),
  }).toEqual({
    notStarted: 'proposed deferred queued',
    takesWip: 'plan build check review',
    isBegun: 'plan build',
    isJudging: 'check review',
    holdsTree: 'check review pr merge',
    hasPr: 'pr merge',
    isLive: 'plan build check review pr merge hold',
    isStarted: 'plan build check review pr merge accept hold',
    isEnd: 'kept escaped closed dropped accepted already applied',
    isOffLine: 'window kept escaped closed dropped accepted already applied',
    isDead: 'escaped closed dropped',
    hasWindow: 'window accepted',
    isAfterMerge: 'window kept escaped',
  })
})

test('each place reads back from its fields, and an ended one moves only by the human or a revert', () => {
  for (const p of PLACES) if (p !== 'hold') expect(placeOf(standingAt(p))).toBe(p)
  expect(placeOf({ ...standingAt('review'), hold: 1 })).toBe('hold')
  expect(PLACES.filter(isEnd).flatMap((a) => PLACES.filter((b) => canMove(a, b)).map((b) => `${a} ${b}`))).toEqual([
    'dropped queued',
    'accepted escaped',
  ])
})

const code: LineFacts = { doc: false, plan: false, reviewers: 1, check: true, merge: true }
test.each<[string, Partial<LineFacts>, string]>([
  ['code, all rules set', {}, 'build check review pr merge window'],
  ['a deep one', { plan: true }, 'plan build check review pr merge window'],
  ['no check, no merge rule', { check: false, merge: false }, 'build review pr window'],
  ['no reviewer', { reviewers: 0 }, 'build check pr merge window'],
  ['no reviewer, no check', { reviewers: 0, check: false }, 'build pr merge window'],
  ['a document', { doc: true }, 'build review accept'],
])('the line of %s', (_, o, want) =>
  expect(
    lineOf({ ...code, ...o })
      .map((s) => s.id)
      .join(' '),
  ).toBe(want),
)

// Where each outcome of the built-in line leads. A merge, a close and a moved head leave the line or judge it again; a way
// back is one of the attempts, or the human's with none left.
test.each<[string, Partial<LineFacts> & { retryLeft?: boolean }, string]>([
  ['plan', {}, 'pass:build split:dropped'],
  ['build', {}, 'pass:check already:check'],
  ['build', { check: false }, 'pass:review already:review'],
  ['build', { check: false, reviewers: 0 }, 'pass:pr already:pr'],
  ['build', { doc: true }, 'pass:review already:review'],
  ['check', {}, 'pass:review fail:build!'],
  ['check', { reviewers: 0, retryLeft: false }, 'pass:pr fail:hold'],
  ['review', {}, 'pass:pr fail:build! diverge:build already:already unchecked:check'],
  ['review', { doc: true, retryLeft: false }, 'pass:accept fail:hold diverge:build already:already unchecked:review'],
  ['pr', {}, 'pass:merge merged:window moved:check closed:closed'],
  ['pr', { merge: false, check: false }, 'pass:window merged:window moved:review closed:closed'],
  ['merge', {}, 'merged:window moved:check conflict:build! behind:build fail:build! off:pr closed:closed'],
  [
    'merge',
    { retryLeft: false },
    'merged:window moved:check conflict:hold behind:build fail:hold off:pr closed:closed',
  ],
  ['window', {}, 'kept:kept escaped:escaped'],
  ['accept', { doc: true }, 'accept:accepted reject:build!'],
])('from %s with %j', (step, o, want) => {
  const s = LINE.find((x) => x.id === step)!,
    f = { ...code, retryLeft: true, ...o }
  expect(
    s.outcomes
      .map((x) => {
        const n = nextOf(LINE, s.id, x, f)
        return `${x}:${n.to}${n.spends ? '!' : ''}`
      })
      .join(' '),
  ).toBe(want)
})

// The machine's refusals: a place that neither a fixed move nor an outcome of the step reaches.
test('no step is skipped: an item reaches a place only by its line', () => {
  const f = { ...code, retryLeft: true },
    to = (from: Place, o: Partial<typeof f> = {}) =>
      PLACES.filter((p) => reaches(LINE, from, p, { ...f, ...o })).join(' ')
  expect(to('build')).toBe('check review window hold dropped')
  expect(to('build', { check: false, reviewers: 0 })).toBe('review pr window hold dropped')
  expect(to('check')).toBe('build review window hold dropped')
  expect(to('review', { retryLeft: false })).toBe('build check pr window hold dropped already')
  // A document comes to its acceptor only from its review.
  expect(to('build', { doc: true })).toBe('review window hold dropped')
  expect(to('review', { doc: true })).toBe('build review window accept hold dropped already')
  expect(to('pr', { merge: false })).toBe('check window closed dropped')
  expect(to('window')).toBe('kept escaped')
})

// d done, N now, x failed, . ahead, over build check review pr merge window.
interface Went {
  verdict: boolean | null
  checkFailed: boolean
}
const none: Went = { verdict: null, checkFailed: false }
test.each<[string, Exclude<Place, 'hold'>, Partial<Went>, string]>([
  ['not started', 'queued', {}, '......'],
  ['at its review', 'review', {}, 'ddN...'],
  ['sent back by its review', 'build', { verdict: false }, 'N.x...'],
  ['sent back by its check', 'build', { checkFailed: true }, 'Nx....'],
  ['in its window', 'window', { verdict: true }, 'dddddN'],
  ['kept', 'kept', { verdict: true }, 'dddddd'],
  ['reverted', 'escaped', { verdict: true }, 'dddddx'],
  ['its PR closed', 'closed', { verdict: true }, 'ddddx.'],
  ['dropped', 'dropped', {}, '......'],
])('the steps of an item %s', (_, p, o, want) => {
  const marks = { done: 'd', now: 'N', failed: 'x', ahead: '.' }
  const steps = stepsOf(standingAt(p), { ...code, ...none, ...o })
  expect(steps.map((s) => marks[s.mark]).join('')).toBe(want)
  for (const s of steps)
    if (s.outcome && !isEnd(p)) expect(LINE.find((x) => x.id === s.id)!.outcomes).toContain(s.outcome)
})
