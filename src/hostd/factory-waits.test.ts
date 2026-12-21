import { expect, test } from 'bun:test'

import { lineItem } from '../client/lane-fixture.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import { because, needOf, needsHuman, WAITS, waitOf, type Place, LINE, type StepRow } from '../protocol.ts'
import { waitsOf, type WaitFacts, asksOf } from './factory-waits.ts'

const SHA = '7c41d0e2a9b8',
  asking = { to: 'human', question: 'which?', ts: 5 },
  dispute = { criterion: 'c2', text: 't', why: 'w', evidence: 'e', ts: 6 },
  LATE = { fix: SHA, subject: 'fix: x', lines: 4 },
  ask = { id: 'q1', questions: [], ts: 7 },
  decision = { id: 9, ts: 8, pending: true, outcome: 'confirm' } as const,
  escalated = { ...decision, outcome: 'escalated' } as const,
  limit = { kind: 'session', resetAt: 50, resume: 'auto', session: asSessionId('s1'), agent: 'claude' } as never,
  merge = (code: 'M1' | 'M3none' | 'M6', sha = SHA) => ({
    merges: true,
    sha: SHA,
    mergeWhy: because(code, { sha }) as never,
  })

// Each fact a wait comes of and who holds it. need: what every screen asks the human for (needOf), '' for nothing.
type Row = [name: string, state: Place, facts: Partial<WaitFacts>, waits: string, need: string]
const own: StepRow[] = [{ id: 'review/design', type: 'ask', outcomes: ['ok', 'redo'], ask: 'product' }]
const rows: Row[] = [
  // the order of the kinds
  ['a park and a decision', 'hold', { decision }, 'ruling human 9, hold human 3', 'ruling'],
  [
    'a provider out and a question of a role',
    'build',
    { waitUntil: 60, asking: { ...asking, to: 'architect' } },
    'outage provider 3, question role:architect 5',
    '',
  ],
  ['nothing', 'build', {}, '', ''],
  ['a To PR under way hides the rest', 'hold', { busy: true, asking }, 'push line 3', ''],
  ['a question to the human', 'build', { asking }, 'question human 5', 'question'],
  ['an answered one', 'build', { asking: { ...asking, answered: true } }, 'question line 5', ''],
  ['one to a role', 'build', { asking: { ...asking, to: 'architect' } }, 'question role:architect 5', ''],
  ['one the product has', 'build', { asking: { ...asking, product: true } }, 'question product 5 product', ''],
  [
    'one the product answered',
    'build',
    { asking: { ...asking, product: true, answered: true } },
    'question line 5 product',
    '',
  ],
  ['a dispute', 'build', { dispute }, 'dispute human 6', 'dispute'],
  ['one the product has', 'build', { dispute: { ...dispute, product: true } }, 'dispute product 6', ''],
  ['one ruled, its builder not told yet', 'build', { dispute: { ...dispute, verdict: 'keep' } }, 'dispute line 6', ''],
  ['a question and a dispute', 'build', { asking, dispute }, 'question human 5, dispute human 6', 'question'],
  ["its chat's question", 'build', { ask }, 'approval human q1', 'approval'],
  ['a decision to confirm', 'build', { decision }, 'ruling human 9', 'ruling'],
  ['a document', 'accept', { asks: asksOf({ step: 'accept', acceptor: 'human' }, LINE) }, 'step human 3', 'step'],
  [
    "a role's document",
    'accept',
    { asks: asksOf({ step: 'accept', acceptor: 'role:architect' }, LINE) },
    'step role:architect 3',
    '',
  ],
  [
    "the product's step",
    'review',
    { asks: asksOf({ step: 'review/design', acceptor: 'human' }, own, 'pm') },
    'step product:pm 3',
    '',
  ],
  [
    'one given to the human',
    'review',
    { asks: asksOf({ step: 'review/design', acceptor: 'human', asked: 'human' }, own, 'pm') },
    'step human 3',
    'step',
  ],
  ["a role's report", 'accepted', { report: true }, 'report human 3', 'report'],
  ['a park', 'hold', { why: because('stopped', {}) }, 'hold human 3', 'hold'],
  ['a park of a commit', 'hold', { sha: SHA }, `hold human 3-${SHA}`, 'hold'],
  ['the gate', 'proposed', {}, 'go human 3', 'go'],
  [
    'the gate, the product asked',
    'proposed',
    { decision: { ...decision, pending: false, outcome: 'asked' } },
    'go product 3',
    '',
  ],
  [
    'the gate, the watch asked',
    'proposed',
    { decision: { ...decision, pending: false, outcome: 'watching' } },
    'go model 3',
    '',
  ],
  ['the gate, its decision pending', 'proposed', { decision }, 'ruling human 9', 'ruling'],
  ['the gate, the product left it to you', 'proposed', { decision: escalated }, 'go human 3', 'go'],
  ['a question it left to you', 'build', { asking, decision: escalated }, 'question human 5', 'question'],
  ['a dispute it left to you', 'build', { dispute, decision: escalated }, 'dispute human 6', 'dispute'],
  ['deferred', 'deferred', { why: because('deferred', { by: 'the human' }) }, '', ''],
  ['not ready', 'proposed', { why: because('notReady', { fact: 'criteria', text: 'x' }) }, 'go ticket 3', ''],
  ["the watch's note", 'build', { watch: 'silent 15m' }, 'watch human 3', 'watch'],
  ['a usage limit', 'build', { limit }, 'outage provider 3', ''],
  ['a provider out', 'queued', { waitUntil: 60 }, 'outage provider 3', ''],
  ['an unread ticket', 'queued', { why: because('unreadable', { text: 'x' }), waitUntil: 60 }, 'outage ticket 3', ''],
  ['blockers', 'queued', { blocked: true, blockedBy: ['DD-2'] }, 'blockers items 3', ''],
  ["the merge's review", 'pr', merge('M1'), `merge line ${SHA}`, ''],
  ["the merge's CI", 'pr', merge('M3none'), `merge forge ${SHA}`, ''],
  ["the merge's accept", 'pr', merge('M6'), `merge human ${SHA}`, 'merge'],
  ['the accept given', 'pr', { ...merge('M6'), signed: SHA }, `merge line ${SHA}`, ''],
  ['an accept, its merge rule gone', 'pr', { ...merge('M6'), merges: false }, `merge line ${SHA}`, ''],
  ['a wait of a merge done', 'window', merge('M6'), '', ''],
  ['a later fix of landed work', 'kept', { defect: LATE }, `defect human ${SHA}`, 'defect'],
  ['one of work that escaped', 'escaped', { defect: LATE }, '', ''],
  ["the release's items", 'window', { releaseWhy: because('R2', { list: 'x', key: 'DD-3' }) }, 'release items 3', ''],
  [
    "the release's sign-off: its project's",
    'window',
    { releaseWhy: because('R5', { sha: SHA }) },
    'release line 3',
    '',
  ],
  [
    'two: the first in the order',
    'hold',
    { asking, watch: 'x' },
    'question human 5, hold human 3, watch human 3',
    'question',
  ],
]
const facts = (state: Place, o: Partial<WaitFacts>): WaitFacts => ({
  ...lineItem(asProjectId('p1'), 'DD-1', state, 0, { ver: 3 }),
  chats: [],
  asks: null,
  ...o,
})

test('waitsOf: each fact, its wait, who holds it and its id; the one the human owes', () => {
  const read = rows.map(([name, state, o]) => {
    const waits = waitsOf(facts(state, o))
    const said = waits
      .map((w) => `${w.kind} ${w.by}${w.who ? `:${w.who}` : ''} ${w.id}${'product' in w ? ' product' : ''}`)
      .join(', ')
    expect(needsHuman({ waits })).toBe(!!needOf({ waits }))
    return [name, said, needOf({ waits })?.kind ?? '']
  })
  expect(read as unknown[]).toEqual(rows.map(([name, , , waits, need]) => [name, waits, need]))
  // every kind has its row
  const seen = new Set(rows.flatMap((r) => r[3].split(', ').map((w) => w.split(' ')[0])).filter(Boolean))
  expect([...seen].toSorted()).toEqual([...WAITS].toSorted())
  // a planning item's outage is its planner's; none bound yet: no one's
  const agent = (chats: WaitFacts['chats']) =>
    waitOf({ waits: waitsOf(facts('plan', { waitUntil: 60, pick: 'claude', chats })) }, 'outage')?.agent
  expect(agent([{ role: 'planner', seat: 0, agent: 'codex' }])).toBe('codex')
  expect(agent([])).toBeNull()
})
