import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import {
  because,
  FACTORY_WHY,
  type FactoryItem,
  type FactoryState,
  type FactoryWhy,
  type FactoryWhyCode,
} from '../protocol.ts'
import { board, CONDS, fmt, oneSignoff, PHASES, type Fmt, type FmtCtx } from './fmt.ts'
import { factoryItem, fmtText } from './lane-fixture.ts'
import { whyLine } from './lane.ts'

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
const SHA = '7c41d0e2a9b8',
  PR = because('pr', { url: 'https://github.com/me/demo/pull/48', n: '48' })
// Every code with an arg each (a number for counts): the vocabulary holds for each, wherever it stands.
const CODES = Object.keys(FACTORY_WHY) as FactoryWhyCode[]
const sample = (code: FactoryWhyCode): FactoryWhy => ({
  code,
  args: Object.fromEntries(
    FACTORY_WHY[code].map((a: string) => [a, ['n', 'failing', 'pending'].includes(a) ? 2 : `${a}1`]),
  ),
})
const NOT_READY = because('notReady', { fact: 'criteria', text: 'add them' })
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

test('every state, every code as its why, merge wait or release wait: a phase of the vocabulary, one cond at most, WAIT with its object, a detail', () => {
  for (const s of STATES) for (const x of [{}, ctx, { ...ctx, halted: true }]) valid(fmt(at(s), x))
  for (const code of CODES) {
    const w = sample(code)
    for (const s of STATES) for (const x of [{}, ctx]) valid(fmt(at(s, { why: w }), x))
    const f = fmt(at('pr', { mergeWhy: w, sha: 'abc', why: PR }), ctx)
    valid(f)
    expect(f.phase).toBe('MERGE')
    for (const s of ['merged', 'kept', 'escaped'] as const) valid(fmt(at(s, { releaseWhy: w }), ctx))
  }
})

test("every code's phrase: its args filled, none left as a placeholder", () => {
  for (const code of CODES) {
    const line = whyLine(sample(code))
    expect([code, line.trim().length > 0, /\{\w+\}/.test(line)]).toEqual([code, true, false])
  }
  expect(whyLine(because('other', { text: 'the human said so' }))).toBe('the human said so') // as it is
  expect(whyLine(null)).toBe('')
  // hostd's words in an arg said in the language: the human, done or canceled
  expect(whyLine(because('deferred', { by: 'the human' }))).toBe('deferred by you')
  expect(whyLine(because('outside', { how: 'canceled' }))).toBe('canceled outside')
})

test('a merge wait by its fact, a release wait by its code', () => {
  const m = (w: FactoryWhy) => fmtText(at('pr', { mergeWhy: w, sha: 'abc', why: PR }), ctx).replace(/ +/g, ' ')
  expect(m(because('M1', { sha: SHA }))).toBe('MERGE WAIT review M1 verdict')
  expect(m(because('M2', { head: '1234', sha: SHA }))).toBe('MERGE WAIT GitHub M2 head')
  expect(m(because('M3', { sha: SHA, failing: 0, pending: 2 }))).toBe('MERGE WAIT CI M3 2 left')
  expect(m(because('M3', { sha: SHA, failing: 1, pending: 0 }))).toBe('MERGE WAIT CI M3 1 failing')
  expect(m(because('M3none', { sha: SHA }))).toBe('MERGE WAIT CI M3 CI')
  expect(m(because('M4', { n: 2 }))).toBe('MERGE WAIT review M4 2')
  expect(m(because('M4changes', { sha: SHA }))).toBe('MERGE WAIT review M4 changes')
  expect(m(because('M4unread', { text: '503' }))).toBe('MERGE WAIT review M4 changes')
  expect(m(because('M5', { paths: '.github/x.yml', sha: SHA }))).toBe('MERGE YOU merge #48?')
  expect(m(because('M5unlisted', { sha: SHA }))).toBe('MERGE YOU merge #48?')
  expect(m(because('M6', { sha: SHA }))).toBe('MERGE YOU merge #48?')
  expect(m(because('M7', { text: 'gone' }))).toBe('MERGE WAIT tracker M7 ticket')
  expect(m(because('M7changed', {}))).toBe('MERGE WAIT tracker M7 ticket')
  expect(m(because('M8', {}))).toBe('MERGE WAIT tracker M8 canceled')
  expect(m(because('M9', { state: 'conflicting' }))).toBe('MERGE WAIT GitHub M9 conflicting')
  expect(m(because('ghWait', { text: 'gh: rate limited' }))).toBe('MERGE WAIT GitHub gh error')
  expect(m(because('ghFailed', { text: 'gh: refused' }))).toBe('MERGE WAIT GitHub gh error')
  expect(m(because('mergeQueue', { key: 'DD-0' }))).toBe('MERGE WAIT merge queue #2 in queue')
  const r = (w: FactoryWhy) => fmtText(at('merged', { releaseWhy: w }), ctx).replace(/ +/g, ' ')
  expect(r(because('R2', { list: 'DD-3 escaped', key: 'DD-3' }))).toBe('RELEASE WAIT DD-3 R2 settle')
  expect(r(because('R3', { sha: SHA }))).toBe('RELEASE WAIT git R3 tree')
  expect(r(because('R3dirty', { sha: SHA }))).toBe('RELEASE WAIT git R3 tree')
  expect(r(because('R4none', {}))).toBe('RELEASE WAIT release test R4 test')
  expect(r(because('R4', { sha: SHA, how: 'exit 1' }))).toBe('RELEASE WAIT release test R4 failed')
  expect(r(because('R5', { sha: SHA }))).toBe('RELEASE YOU sign off v0.2.98')
  expect(r(because('releaseReady', { sha: SHA }))).toBe('RELEASE v0.2.98 ready')
  expect(r(because('recipeRunning', { sha: SHA }))).toBe('RELEASE v0.2.98 recipe')
  expect(r(because('recipeFailed', { sha: SHA, how: 'exit 2' }))).toBe('RELEASE FAIL recipe failed')
  expect(r(because('noTag', { sha: SHA }))).toBe('RELEASE WAIT git no tag')
})

test("review fixes: a not-ready proposal is its author's, a To PR under way GitHub's, an unreadable ticket the tracker's", () => {
  const f = (s: FactoryState, o: Partial<FactoryItem> = {}) => fmtText(at(s, o), ctx).replace(/ +/g, ' ')
  // the human's go given, the ticket not ready: no go offered again, its author's fact
  expect(f('proposed', { notReady: true, why: NOT_READY })).toBe('GATE WAIT author criteria not ready')
  // its To PR under way: not the human's, GitHub's
  const busy = fmt(at('waiting-human', { busy: 'pr', why: because('defect', { text: 'no commits' }) }), ctx)
  expect([busy.cond, busy.obj, busy.detail]).toEqual(['WAIT', 'GitHub', 'to PR'])
  expect(board([busy], { work: 0, wip: null, stopped: false })[2]!.text).toBe('YOU 0')
  // an unreadable ticket read again at its retry: the tracker's, not its agent's
  expect(
    f('queued', {
      agent: 'claude',
      why: because('unreadable', { text: 'no answer in 30 s' }),
      waitUntil: NOW + 60_000,
    }),
  ).toMatch(/^QUEUE WAIT tracker retry \d\d:\d\d$/)
})

test("a project's release sign-off is one YOU entry, whatever its held tickets; a card owing its own need stays", () => {
  const f = (phase: Fmt['phase'], detail = 'sign off v1.2.0'): Fmt => ({ phase, cond: 'YOU', detail })
  const xs = [
    { k: 'h/p1/DD-81', f: f('RELEASE'), so: 'abc' },
    { k: 'h/p1/DD-115', f: f('RELEASE'), so: 'abc' },
    { k: 'h/p1/DD-116', f: f('RELEASE', 'answer'), so: 'abc' },
    { k: 'h/p2/X-1', f: f('RELEASE'), so: 'def' },
    { k: 'h/p1/DD-9', f: f('REVIEW'), so: 'abc' },
    { k: 'h/p3/Y-1', f: f('RELEASE'), so: undefined },
    { k: 'h/p3/Y-2', f: f('RELEASE'), so: undefined },
  ]
  expect(oneSignoff(xs, (x) => x.so).map((x) => x.k)).toEqual([
    'h/p1/DD-81',
    'h/p1/DD-116',
    'h/p2/X-1',
    'h/p1/DD-9',
    'h/p3/Y-1',
    'h/p3/Y-2',
  ])
})
