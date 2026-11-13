import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryItem, FactoryState } from '../protocol.ts'
import { board, boardText, CONDS, fmt, fmtText, PHASES, type Fmt, type FmtCtx } from './fmt.ts'
import { factoryItem } from './lane-fixture.ts'

const P = asProjectId('p1'),
  NOW = Date.UTC(2026, 10, 13, 12, 0)
const STATES: FactoryState[] = [
  'proposed',
  'deferred',
  'queued',
  'working',
  'claimed',
  'reviewing',
  'pr',
  'merged',
  'kept',
  'escaped',
  'closed',
  'waiting-human',
  'dropped',
  'delivered',
  'accepted',
  'applied',
]
const MERGE_WAITS = [
  'waits for M1 (no reviewer pass on every criterion at 7c41d0e2a9b8)',
  'waits for M2 (the PR head is 1234, not 7c41d0e2a9b8)',
  'waits for M3 (CI: 2 pending on 7c41d0e2a9b8)',
  'waits for M3 (CI: 1 failing on 7c41d0e2a9b8)',
  'waits for M3 (CI: no checks on 7c41d0e2a9b8 yet)',
  'waits for M4 (2 unresolved review threads)',
  "waits for M5 (.github/x.yml: the human's accept on 7c41d0e2a9b8)",
  "waits for M6 (the human's accept on 7c41d0e2a9b8)",
  "waits for M7 (ticket unreadable: not in the repo's mapped tracker here)",
  'waits for M8 (the ticket is canceled)',
  'waits for M9 (GitHub: conflicting)',
  'waits: gh: rate limited',
  'failed: gh: refused',
  null,
]
const RELEASE_WAITS = [
  'waits for R2 (DD-3 escaped: settle it)',
  "waits for R3 (the candidate's tree at 7c41d0e2a9b8 is not clean)",
  'waits for R4 (no test in [factory.release])',
  'waits for R4 (test failed on 7c41d0e2a9b8: exit 1)',
  "waits for R5 (the human's sign-off on 7c41d0e2a9b8)",
  'ready at 7c41d0e2a9b8',
  'recipe running on 7c41d0e2a9b8',
  'recipe failed on 7c41d0e2a9b8: exit 2',
  'recipe ran on 7c41d0e2a9b8, but no version tag contains it',
]
const at = (state: FactoryState, o: Partial<FactoryItem> = {}) => factoryItem(P, 'DD-1', state, NOW - 180_000, o)
const ctx: FmtCtx = {
  now: NOW,
  config: { merge: { signoff: 'protected' } } as never,
  mergeQueue: ['DD-0', 'DD-1'],
  release: { next: 'v0.2.98', sha: '7c41d0e2a9b8', tags: [] },
  signoff: '7c41d0e2a9b8',
}
// The vocabulary's rules: a PHASE of PHASES, at most one COND of CONDS, WAIT always naming its object, a DETAIL.
const valid = (f: Fmt) => {
  expect(PHASES).toContain(f.phase)
  if (f.cond) expect(CONDS).toContain(f.cond)
  if (f.cond === 'WAIT') expect(f.obj).toBeTruthy()
  else expect(f.obj).toBeUndefined()
  expect(f.detail.trim()).toBeTruthy()
  expect(f.detail).not.toMatch(/\.$/) // a fact, not a sentence
}

test('every state, every merge and release wait: a phase of the vocabulary, one cond at most, WAIT with its object, a detail', () => {
  for (const s of STATES) for (const x of [{}, ctx, { ...ctx, halted: true }]) valid(fmt(at(s), x))
  for (const mergeWait of MERGE_WAITS) {
    const f = fmt(at('pr', { mergeWait, sha: 'abc', reason: 'https://github.com/me/demo/pull/48' }), ctx)
    valid(f)
    expect(f.phase).toBe('MERGE')
  }
  for (const releaseWait of RELEASE_WAITS)
    for (const s of ['merged', 'kept', 'escaped'] as const) valid(fmt(at(s, { releaseWait }), ctx))
})

test('the words: phases by state, conds by priority, a fact as its detail', () => {
  const f = (s: FactoryState, o: Partial<FactoryItem> = {}, x: FmtCtx = ctx) => fmtText(at(s, o), x).replace(/ +/g, ' ')
  expect(f('working', { agent: 'claude', attempts: 2 })).toBe('BUILD ↺2 claude 3m')
  expect(f('working', { agent: 'claude', waitUntil: NOW + 60_000 })).toMatch(/^BUILD WAIT claude retry \d\d:\d\d$/)
  expect(f('working', { asking: { to: 'human', question: 'Fork?', ts: NOW } })).toBe('BUILD YOU answer')
  expect(f('queued', { blocked: true, blockedBy: ['DD-7'] })).toBe('QUEUE WAIT DD-7 blockers 1')
  expect(f('queued')).toBe('QUEUE #1 in queue')
  expect(f('queued', {}, { ...ctx, halted: true })).toBe('QUEUE STOP #1 in queue')
  expect(f('proposed')).toBe('GATE YOU put on line?')
  expect(f('deferred', { reason: 'after FP-3' })).toBe('GATE after FP-3')
  expect(f('pr', { mergeWait: MERGE_WAITS[2], sha: 'abc' })).toBe('MERGE WAIT CI M3 2 left')
  expect(f('pr', { mergeWait: MERGE_WAITS[7], sha: 'abc', reason: 'https://github.com/me/demo/pull/48' })).toBe(
    'MERGE YOU merge #48?',
  )
  expect(f('pr', { mergeWait: null, sha: 'abc', reason: 'https://github.com/me/demo/pull/48' })).toBe(
    'MERGE WAIT merge queue #2 in queue',
  )
  expect(f('merged', { heldUntil: NOW + 4.5 * 86_400_000 })).toBe('HELD 5d left')
  expect(f('merged', { releaseWait: RELEASE_WAITS[4] })).toBe('RELEASE YOU sign off v0.2.98')
  expect(f('merged', { releaseWait: RELEASE_WAITS[3] })).toBe('RELEASE WAIT release test R4 failed')
  expect(f('merged', { releaseWait: RELEASE_WAITS[7] })).toBe('RELEASE FAIL recipe failed')
  expect(f('kept', { release: 'v0.2.97' })).toBe('KEPT v0.2.97')
  expect(f('escaped')).toBe('FAILED FAIL reverted')
  expect(f('dropped', { reason: 'done outside' })).toBe('DONE done outside')
  expect(f('dropped', { notReady: true, reason: 'not ready: criteria: add them' })).toBe(
    'BACKLOG WAIT author criteria not ready',
  )
  expect(f('delivered', { acceptor: 'role:architect' })).toBe('REVIEW architect 3m')
  expect(f('delivered')).toBe('REVIEW YOU accept code')
})

test("the header's cells: always the five, in order, a zero dim; a provider's only while out", () => {
  const fs = [fmt(at('proposed'), ctx), fmt(at('escaped')), fmt(at('queued', { blocked: true }))]
  const cells = board(fs, { work: 1, wip: 3, stopped: false })
  expect(boardText(cells)).toBe('LINE RUN · WORK 1/3 · YOU 1 · WAIT 1 · FAIL 1')
  expect(cells.map((c) => c.lit)).toEqual([false, true, true, true, true])
  const out = { key: 'codex:a', agent: 'codex' as const, account: 'a', until: NOW, reason: '', waits: 1 }
  expect(boardText(board([], { work: 0, wip: null, stopped: true, providers: [out, out], you: 2 }))).toBe(
    'LINE STOP · WORK 0/– · YOU 2 · WAIT 0 · FAIL 0 · CODEX OUT',
  )
})

test("review fixes: a not-ready proposal is its author's, a To PR under way GitHub's, an unreadable ticket the tracker's", () => {
  const f = (s: FactoryState, o: Partial<FactoryItem> = {}) => fmtText(at(s, o), ctx).replace(/ +/g, ' ')
  // the human's go given, the ticket not ready: no go offered again, its author's fact
  expect(f('proposed', { notReady: true, reason: 'not ready: criteria: add them' })).toBe(
    'GATE WAIT author criteria not ready',
  )
  // its To PR under way: not the human's, GitHub's
  const busy = fmt(at('waiting-human', { busy: 'pr', reason: 'no commits after 2 retries' }), ctx)
  expect([busy.cond, busy.obj, busy.detail]).toEqual(['WAIT', 'GitHub', 'to PR'])
  expect(board([busy], { work: 0, wip: null, stopped: false })[2]!.text).toBe('YOU 0')
  // an unreadable ticket read again at its retry: the tracker's, not its agent's
  expect(
    f('queued', { agent: 'claude', reason: 'ticket unreadable: no answer in 30 s', waitUntil: NOW + 60_000 }),
  ).toMatch(/^QUEUE WAIT tracker retry \d\d:\d\d$/)
})
