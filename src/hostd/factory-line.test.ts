// The line's pure helpers (factory-line.ts): no hostd.
import { expect, test } from 'bun:test'

import { checkCriteria } from './factory-line.ts'

test("a verdict's criteria: each asked one once, in the asked order, evidence on a pass, redacted", () => {
  const want = [
      { id: 'c1', text: 'one' },
      { id: 'c2', text: 'two' },
    ],
    redact = (s: string) => s.replace('tok-1', '***')
  const check = (criteria: { id: string; pass: boolean; evidence?: string }[]) => () =>
    checkCriteria(want, { criteria }, redact)
  expect(
    check([
      { id: 'c2', pass: false },
      { id: 'c1', pass: true, evidence: ' ran tok-1 ' },
    ])(),
  ).toEqual([
    { id: 'c1', text: 'one', pass: true, evidence: 'ran ***' },
    { id: 'c2', text: 'two', pass: false, evidence: '' },
  ])
  expect(check([{ id: 'c1', pass: true, evidence: 'x' }])).toThrow('factory_verdict: missing criteria c2')
  expect(check([{ id: 'c3', pass: false }])).toThrow('factory_verdict: no criterion c3')
  expect(
    check([
      { id: 'c1', pass: false },
      { id: 'c1', pass: false },
    ]),
  ).toThrow('factory_verdict: criterion c1 given twice')
  expect(
    check([
      { id: 'c1', pass: true, evidence: ' ' },
      { id: 'c2', pass: false },
    ]),
  ).toThrow('factory_verdict: criterion c1 passes without evidence')
})
