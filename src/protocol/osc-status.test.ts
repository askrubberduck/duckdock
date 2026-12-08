import { expect, test } from 'bun:test'

import { programStatus } from './osc-status.ts'

const R = (body: string) => `\x1b]7501;${body}\x07`
// The root record's report only, as the spec (rev 0.4) reads it; the escape never reaches the text.
test('OSC 7501: which reports set, clear or leave the status, and what text stays', () => {
  const cases: [input: string, status: unknown, text?: string][] = [
    [R('state=working:app=brew:msg=SW5zdGFsbGluZw=='), { state: 'working' }],
    [R(' state = blocked : kind = auth '), { state: 'blocked', kind: 'auth' }],
    [R('state=working:kind=auth'), { state: 'working' }], // kind: blocked's only
    [R('state=blocked:kind=other'), { state: 'blocked' }],
    [`\x1b]7501;state=error\x1b\\`, { state: 'error' }], // ST as ESC \
    [R('state=clear'), null],
    [R('state=done:id=build/test'), undefined], // a child's record
    [R('state=clear:id=us-east'), undefined],
    [R('state=failed'), undefined],
    [R('?'), undefined], // a feature query
    [R('state=idle') + R('state=done'), { state: 'done' }], // the last wins
    [`a\x1b]7501;${'x'.repeat(5000)}`, undefined, `a\x1b]7501;${'x'.repeat(5000)}`], // too long: no report, text
  ]
  for (const [input, status, text = ''] of cases) {
    const r = programStatus()(input, true)
    expect([input.slice(0, 40), r.status, r.text] as unknown[]).toEqual([input.slice(0, 40), status, text])
  }
})
