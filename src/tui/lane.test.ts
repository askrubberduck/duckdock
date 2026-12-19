import { expect, test } from 'bun:test'

import { item, log, view, stand } from '../client/lane-fixture.ts'
import { because, type FactoryWrite } from '../protocol.ts'
import { laneLines, roundsFor, writesDoc, type LaneData, type Line } from './lane.ts'

const text = (l: Line) => l.map(([s]) => s).join('')
const data = (o: Partial<LaneData> = {}): LaneData => ({
  v: view,
  c: { key: 'DD-29', workspaces: [], prs: [] },
  i: item(),
  log,
  kids: () => undefined,
  cost: 3.4,
  ...o,
})

test('the needs-you bar only while the item needs the human', () => {
  const bar = laneLines(data(), 140).find((l) => text(l).startsWith('▌'))!
  expect(text(bar)).toStartWith('▌needs you  The builder asks you: Fork the harness')
  expect(text(bar)).toContain('a Answer')
  expect(laneLines(data({ i: item({ asking: null }) }), 140).some((l) => text(l).startsWith('▌'))).toBe(false)
})

test("the bar's keys of a gate, a decision and a merge, /factory's; a write batch goes on only there", () => {
  const bar = (o: Parameters<typeof item>[0], d: Partial<LaneData> = {}) =>
    text(
      laneLines(data({ i: item({ asking: null, verdict: undefined, ...o }), ...d }), 300).find((l) =>
        text(l).startsWith('▌'),
      )!,
    )
  const gate = { ...stand('proposed'), why: null }
  expect(bar(gate)).toEndWith('g Go · k Kill · d Defer · c Clarify · r Research first')
  expect(bar({ ...gate, writes: [{ op: 'comment', args: { key: 'DD-1', text: 'x' }, why: 'y' }] })).not.toContain(
    'g Go',
  )
  const ruling = {
    id: 9,
    pending: true,
    outcome: 'confirm',
    verdict: 'drop',
    by: 'product:pm',
    matter: 'm?',
    reason: 'old',
  }
  expect(bar({ decision: ruling as never }, { ruling: ruling as never })).toBe(
    '▌needs you  A decision waits for your confirm: pm suggests drop: confirm? · m? · old   y Confirm · n No',
  )
  expect(bar({ ...stand('pr'), sha: 'abc', merges: true, mergeWhy: because('M6', { sha: 'abc' }) })).toEndWith(
    '   a Accept abc',
  )
})

// The human's decision (2026-12-19): the answer that a product suggests stands under the question, with y and n.
test('a suggested answer under the question, with its keys', () => {
  const ruling = {
    id: 9,
    pending: true,
    outcome: 'confirm',
    subject: 'question',
    verdict: 'answer',
    by: 'product:pm',
    text: `keep them ${'and the old rows '.repeat(12)}to the end`,
    reason: 'v1 reads',
  }
  const ls = laneLines(data({ i: item({ decision: ruling as never }), ruling: ruling as never }), 140).map(text)
  const at = ls.findIndex((l) => l.startsWith('▌'))
  expect(ls[at]).toEndWith('a Answer')
  expect(ls[at + 1]).toBe('  pm suggests answer: confirm?   y Confirm · n No')
  // the answer whole: what y confirms is never cut
  const whole = ls.slice(at + 2).map((l) => l.trim())
  expect(whole.join(' ')).toContain(ruling.text)
  expect(whole).toContain('v1 reads')
  // a verdict taken back, or another matter's decision, is no answer to this question
  for (const o of [{ revises: 3 }, { subject: 'dispute' }]) {
    const d = { ...ruling, ...o } as never
    const other = laneLines(data({ i: item({ decision: d }), ruling: d }), 140).map(text)
    expect(other.join()).not.toContain('y Confirm')
  }
})

test("the builder's options under the needs-you bar, numbered with their descriptions", () => {
  const asking = {
    to: 'human',
    question: 'Keep the v1 columns?',
    options: [{ label: 'Keep them', description: 'v1 readers go on' }, { label: 'Drop legacy_id' }],
    ts: 1,
  }
  const ls = laneLines(data({ i: item({ asking }) }), 140).map(text)
  expect(ls.slice(ls.findIndex((l) => l.startsWith('▌')) + 1, ls.findIndex((l) => l.startsWith('▌')) + 3)).toEqual([
    '  1. Keep them — v1 readers go on',
    '  2. Drop legacy_id',
  ])
})

test("a write batch's popup text: each row's box, op, ticket and why; an edit's diff, other text fenced", () => {
  const ws: FactoryWrite[] = [
    {
      op: 'edit',
      args: { key: 'DD-74', body: 'Kind: code\n\nWhen' },
      was: { at: 't', title: 'T', body: 'When' },
      parts: ['kind'],
      why: 'no rule covers edit of kind on DD-74',
    },
    { op: 'comment', args: { key: 'DD-70', text: 'Moved on.' }, why: 'no [[factory.writes]] rule' },
    { op: 'move', args: { key: 'DD-70', state: 'done' }, why: 'a move is never auto', changed: true },
  ]
  expect(writesDoc(ws, [1]).split('\n\n')).toEqual([
    '[x] 1 edit     DD-74 · kind\nno rule covers edit of kind on DD-74\n```\n+ Kind: code\n+ \n  When\n```',
    '[ ] 2 comment  DD-70\nno [[factory.writes]] rule\n```\nMoved on.\n```',
    '[-] 3 move     DD-70\nIts ticket changed in the tracker since the proposal: confirmed again, it applies to the ticket as it is now.\n```\n→ done\n```',
  ])
})

test("DD-68: the run's review rounds on the rail, each with its sha, its findings at file:line and the reviewer chat; the release's version", () => {
  const at = log.at(-1)!.ts,
    pr = {
      ...log[0]!,
      run: 2,
      ts: at + 60_000,
      from: 'review' as const,
      to: 'pr' as const,
      reason: 'https://github.com/me/x/pull/7',
    }
  const reviews = [
    {
      round: 1,
      reviewer: 'codex-reviewer',
      sha: '9c41d02aa1b2c3d4e5f60718293a4b5c6d7e8f90',
      verdict: 'changes' as const,
      ts: at + 120_000,
      changed: null,
      url: 'https://github.com/me/x/pull/7#pullrequestreview-1',
      findings: [
        { path: 'src/export.test.ts', line: 12, text: 'no test covers 10k rows', status: 'open' as const, url: null },
        { path: 'src/export.ts', line: 41, text: 'done', status: 'fixed' as const, url: null },
      ],
    },
  ]
  const ls = laneLines(data({ i: item({ ...stand('pr'), asking: null }), log: [...log, pr], reviews }), 99).map(text)
  expect(ls.find((l) => l.includes('Review r1'))).toContain('CHANGES · codex-reviewer · 9c41d02 · 1 fixed · 1 open')
  expect(ls).toContain('   └ open src/export.test.ts:12 no test covers 10k rows')
  expect(ls).toContain('   └ fixed src/export.ts:41 done')
  expect(ls).toContain('   reviewer chat https://github.com/me/x/pull/7#pullrequestreview-1')
  const rel = laneLines(
    data({
      i: item({ ...stand('window'), asking: null, release: 'v0.2.95' }),
      log: [...log, pr, { ...pr, ts: at + 180_000, from: 'pr', to: 'window', reason: 'a'.repeat(40) }],
    }),
    99,
  ).map(text)
  expect(rel.find((l) => l.startsWith('◐ Release'))).toContain('v0.2.95') // held at release (D4)
  expect(rel.some((l) => l.startsWith('◌ Release'))).toBe(false)
})

test("DD-68: the page's rounds read again with each list: new ones show, a new run without a PR has none of the last run's", async () => {
  const pr = {
    ...log[0]!,
    run: 2,
    ts: log.at(-1)!.ts + 60_000,
    from: 'review' as const,
    to: 'pr' as const,
    reason: 'https://github.com/me/x/pull/7',
  }
  let served = 1
  const asked: string[] = []
  const get = async (h: string, p: { project: string; key: string }) => (
    asked.push(`${h}/${p.project}/${p.key}`),
    Array.from({ length: served }, (_, n) => ({ round: n + 1 }) as never)
  )
  const lists = (i = item({ ...stand('pr'), asking: null }), l = [...log, pr]) => [
    { h: 'local', r: { items: [i], log: l } },
  ]
  expect((await roundsFor(lists(), 'DD-29', get)).length).toBe(1)
  served = 2 // a new round on GitHub: the next poll's read has it
  expect((await roundsFor(lists(), 'DD-29', get)).length).toBe(2)
  expect(asked).toEqual(['local/p1/DD-29', 'local/p1/DD-29'])
  // run 3 started, no PR yet: none, and no read
  expect(
    await roundsFor(
      lists(item({ run: 3, asking: null }), [...log, pr, { ...pr, run: 3, from: null, to: 'queued', reason: null }]),
      'DD-29',
      get,
    ),
  ).toEqual([])
  expect(asked.length).toBe(2)
  expect(await roundsFor(lists(), 'DD-29', async () => Promise.reject(new Error('gh down')))).toEqual([])
})

test("a parked item's needs-you bar has actsFor's answers: done already, no drop during a dispute", () => {
  const bar = (o: Parameters<typeof item>[0]) =>
    text(
      laneLines(data({ i: item({ asking: null, ...stand('hold'), ...o }) }), 200).find((l) => text(l).startsWith('▌'))!,
    )
  expect(bar({ why: { code: 'already', args: {} } })).toEndWith('a Done already · q Queue again · d Drop')
  const dispute = { criterion: 'c1', text: 'x', why: 'y', evidence: '', product: true, ts: 1 }
  expect(bar({ dispute })).not.toContain('d Drop')
})
