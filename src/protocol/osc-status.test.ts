import { expect, test } from 'bun:test'

import { PROGRAM_REPLY, programAsks, programSaid, programStatus, readSaid, saidText } from './osc-status.ts'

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
    [
      `\x1bPtmux;\x1b\x1b]7501;state=blocked:kind=auth\x1b\x1b\\\x1b\\`,
      { state: 'blocked', kind: 'auth' },
      '\x1bPtmux;\x1b\x1b\\',
    ],
    [R('state=idle') + R('state=done'), { state: 'done' }], // the last wins
    [`a\x1b]7501;${'x'.repeat(5000)}`, undefined, `a\x1b]7501;${'x'.repeat(5000)}`], // too long: no report, text
  ]
  for (const [input, status, text = ''] of cases) {
    const r = programStatus()(input, true)
    expect([input.slice(0, 40), r.status, r.text] as unknown[]).toEqual([input.slice(0, 40), status, text])
  }
  // what gets the reply: a query, not the reply itself, which a tty may echo
  const asked: [chunks: string[], asks: boolean][] = [
    [[R('?')], true],
    [['\x1b]75', '01;?\x1b', '\\'], true],
    [['\x1bPtmux;\x1b\x1b]7501;?\x1b\x1b\\\x1b\\'], true],
    [[PROGRAM_REPLY], false],
    [[R('state=idle')], false],
  ]
  for (const [chunks, yes] of asked) {
    const asks = programAsks()
    expect([chunks, chunks.map(asks).some(Boolean)] as unknown[]).toEqual([chunks, yes])
  }
})

test("what calls the human from a terminal: a new blocked, done or error, or a notification; hostd's word for it reads back", () => {
  const says = programSaid({})
  const steps: [chunk: string, at: number, said: unknown][] = [
    [R('state=working'), 1e4, { status: { state: 'working' } }],
    ['\x1b]9;4;1;50\x07', 2e4, undefined], // ConEmu's progress
    ['\x1b]9;your tu', 3e4, undefined],
    ['rn\x07', 3e4, { status: { state: 'working' }, call: { at: 3e4, note: true } }],
    ['\x1b]777;notify;a;b\x1b\\', 31_000, undefined], // a loop's
    [R('state=blocked:kind=auth'), 34_000, { status: { state: 'blocked', kind: 'auth' }, call: { at: 34_000 } }],
    [R('state=blocked:kind=auth') + '\x1b]9;x\x07', 4e4, undefined], // the same ask
    [R('state=working'), 5e4, { status: { state: 'working' } }],
    [`${R('state=done')}\x1bPtmux;\x1b\x1b]9;x\x07\x1b\\`, 6e4, { status: { state: 'done' }, call: { at: 6e4 } }],
    ['\x1b]777;notify;a;b\x07', 7e4, { status: { state: 'done' }, call: { at: 7e4, note: true } }],
    [R('state=clear'), 8e4, { call: { at: 7e4, note: true } }],
    ['\x1b]9;x\x07', 9e4, { call: { at: 9e4, note: true } }],
    [R('state=done'), 90_100, { status: { state: 'done' }, call: { at: 9e4 } }], // one event, told once
    [R('state=done'), 90_200, undefined],
    [R('state=done'), 1e5, { status: { state: 'done' }, call: { at: 1e5 } }], // the next command's
    [R('state=working') + R('state=done'), 100_100, { status: { state: 'done' }, call: { at: 100_100 } }],
  ]
  for (const [chunk, at, said] of steps) {
    const r = says(chunk, at)
    expect([chunk, r] as unknown[]).toEqual([chunk, said])
    if (r) expect(readSaid(saidText(r))).toEqual(r)
  }
})
