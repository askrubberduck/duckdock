import { expect, test } from 'bun:test'

import { because, FACTORY_WHY, PLACES, type Place, type FactoryWhy, type FactoryWhyCode } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { factoryItem, type LineItem } from './factory/lane-fixture.ts'
import { whyLine } from './factory/lane.ts'
import { CONDS, fmt, PHASES, type Fmt, type FmtCtx } from './fmt.ts'

const P = asProjectId('p1'),
  NOW = Date.UTC(2026, 10, 13, 12, 0)
const PR = because('pr', { url: 'https://github.com/me/demo/pull/48', n: '48' })
// Every code with an arg each (a number for counts): the vocabulary holds for each, wherever it stands.
const CODES = Object.keys(FACTORY_WHY) as FactoryWhyCode[]
const sample = (code: FactoryWhyCode): FactoryWhy => ({
  code,
  args: Object.fromEntries(
    FACTORY_WHY[code].map((a: string) => [a, ['n', 'failing', 'pending'].includes(a) ? 2 : `${a}1`]),
  ),
})
const at = (state: Place, o: Partial<LineItem> = {}) => factoryItem(P, 'DD-1', state, NOW - 180_000, o)
const ctx: FmtCtx = {
  now: NOW,
  config: { merge: { signoff: 'protected' } } as never,
  mergeQueue: ['DD-0', 'DD-1'],
  release: { next: 'v0.2.98', sha: '7c41d0e2a9b8', tags: [] },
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
  for (const s of PLACES) for (const x of [{}, ctx, { ...ctx, halted: true }]) valid(fmt(at(s), x))
  for (const code of CODES) {
    const w = sample(code)
    for (const s of PLACES) for (const x of [{}, ctx]) valid(fmt(at(s, { why: w }), x))
    const f = fmt(at('merge', { merges: true, mergeWhy: w, sha: 'abc', why: PR }), ctx)
    valid(f)
    expect(f.phase).toBe('MERGE')
    for (const s of ['window', 'kept', 'escaped'] as const) valid(fmt(at(s, { releaseWhy: w }), ctx))
  }
})

test("every code's phrase: its args filled, none left as a placeholder", () => {
  for (const code of CODES) {
    const line = whyLine(sample(code))
    expect([code, line.trim().length > 0, /\{\w+\}/.test(line)]).toEqual([code, true, false])
  }
})
