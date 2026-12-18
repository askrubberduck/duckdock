import { expect, test } from 'bun:test'

import { lineItem } from '../client/lane-fixture.ts'
import { asProjectId, asSessionId } from '../ids.ts'
import { because, needOf, needsHuman, WAITS, type FactoryState } from '../protocol.ts'
import { waitsOf, type WaitFacts } from './factory-waits.ts'

const SHA = '7c41d0e2a9b8',
  asking = { to: 'human', question: 'which?', ts: 5 },
  dispute = { criterion: 'c2', text: 't', why: 'w', evidence: 'e', ts: 6 },
  ask = { id: 'q1', questions: [], ts: 7 },
  decision = { id: 9, ts: 8, pending: true, outcome: 'applied' } as const,
  limit = { kind: 'session', resetAt: 50, resume: 'auto', session: asSessionId('s1'), agent: 'claude' } as never,
  merge = (code: 'M1' | 'M3none' | 'M6', sha = SHA) => ({ sha: SHA, mergeWhy: because(code, { sha }) as never })

// Each fact a wait comes of, who holds it and the human's part in it. yours: needsHuman (the board, its counts). asks:
// needOf (the pips, Session.owes), '' for none.
type Row = [name: string, state: FactoryState, facts: Partial<WaitFacts>, waits: string, yours: boolean, asks: string]
const rows: Row[] = [
  ['nothing', 'working', {}, '', false, ''],
  ['a To PR under way hides the rest', 'waiting-human', { busy: true, asking }, 'push line 3', false, ''],
  ['a question to the human', 'working', { asking }, 'question human 5', true, 'question'],
  ['an answered one', 'working', { asking: { ...asking, answered: true } }, 'question line 5', false, ''],
  ['one to a role', 'working', { asking: { ...asking, to: 'architect' } }, 'question role:architect 5', false, ''],
  ['one the product has', 'working', { asking: { ...asking, product: true } }, 'question product 5 product', false, ''],
  [
    'one the product answered',
    'working',
    { asking: { ...asking, product: true, answered: true } },
    'question line 5 product',
    false,
    '',
  ],
  ['a dispute', 'working', { dispute }, 'dispute human 6', true, 'dispute'],
  ['one the product has', 'working', { dispute: { ...dispute, product: true } }, 'dispute product 6', false, ''],
  [
    'one ruled, its builder not told yet',
    'working',
    { dispute: { ...dispute, verdict: 'keep' } },
    'dispute human 6',
    true,
    'dispute',
  ],
  ['a question and a dispute', 'working', { asking, dispute }, 'question human 5, dispute human 6', true, 'question'],
  ["its chat's question", 'working', { ask }, 'approval human q1', true, 'approval'],
  ['a decision to confirm', 'working', { decision }, 'ruling human 9', true, ''],
  ['a document', 'delivered', {}, 'step human 3', true, 'step'],
  ["a role's document", 'delivered', { acceptor: 'role:architect' }, 'step role:architect 3', false, ''],
  ["a role's report", 'accepted', { report: true }, 'report human 3', true, 'report'],
  ['a park', 'waiting-human', { why: because('stopped', {}) }, 'hold human 3', true, 'hold'],
  ['a park of a commit', 'waiting-human', { sha: SHA }, `hold human 3-${SHA}`, true, 'hold'],
  ['the gate', 'proposed', {}, 'go human 3', true, ''],
  [
    'the gate, the product asked',
    'proposed',
    { decision: { ...decision, pending: false, outcome: 'asked' } },
    'go product 3',
    false,
    '',
  ],
  [
    'the gate, the watch asked',
    'proposed',
    { decision: { ...decision, pending: false, outcome: 'watching' } },
    'go model 3',
    false,
    '',
  ],
  ['the gate, its decision pending', 'proposed', { decision }, 'ruling human 9', true, ''],
  ['deferred', 'deferred', { why: because('deferred', { by: 'the human' }) }, '', false, ''],
  ['not ready', 'proposed', { why: because('notReady', { fact: 'criteria', text: 'x' }) }, 'go ticket 3', false, ''],
  ["the watch's note", 'working', { watch: 'silent 15m' }, 'watch human 3', true, 'watch'],
  ['a usage limit', 'working', { limit }, 'outage provider 3', false, ''],
  ['a provider out', 'queued', { waitUntil: 60 }, 'outage provider 3', false, ''],
  [
    'an unread ticket',
    'queued',
    { why: because('unreadable', { text: 'x' }), waitUntil: 60 },
    'outage ticket 3',
    false,
    '',
  ],
  ['blockers', 'queued', { blocked: true, blockedBy: ['DD-2'] }, 'blockers items 3', false, ''],
  ["the merge's review", 'pr', merge('M1'), `merge line ${SHA}`, false, ''],
  ["the merge's CI", 'pr', merge('M3none'), `merge forge ${SHA}`, false, ''],
  ["the merge's accept", 'pr', merge('M6'), `merge human ${SHA}`, true, ''],
  ['the accept given', 'pr', { ...merge('M6'), signed: SHA }, `merge line ${SHA}`, false, ''],
  ['a wait of a merge done', 'merged', merge('M6'), '', false, ''],
  [
    "the release's items",
    'merged',
    { releaseWhy: because('R2', { list: 'x', key: 'DD-3' }) },
    'release items 3',
    false,
    '',
  ],
  [
    "the release's sign-off",
    'merged',
    { releaseWhy: because('R5', { sha: SHA }), signoff: SHA },
    `release human ${SHA}`,
    true,
    '',
  ],
  ['no candidate to sign', 'merged', { releaseWhy: because('R5', { sha: SHA }) }, 'release line 3', false, ''],
  [
    'two: the first in the order',
    'waiting-human',
    { asking, watch: 'x' },
    'question human 5, hold human 3, watch human 3',
    true,
    'question',
  ],
]
const facts = (state: FactoryState, o: Partial<WaitFacts>): WaitFacts => ({
  ...lineItem(asProjectId('p1'), 'DD-1', state, 0, { ver: 3 }),
  chats: [],
  ...o,
})

test('waitsOf: each fact, its wait, who holds it and its id; what counts as yours and what asks you', () => {
  const read = rows.map(([name, state, o]) => {
    const waits = waitsOf(facts(state, o))
    const said = waits
      .map((w) => `${w.kind} ${w.by}${w.who ? `:${w.who}` : ''} ${w.id}${'product' in w ? ' product' : ''}`)
      .join(', ')
    return [name, said, needsHuman({ waits }), needOf({ waits })?.kind ?? '']
  })
  expect(read as unknown[]).toEqual(rows.map(([name, , , waits, yours, asks]) => [name, waits, yours, asks]))
  // every kind has its row
  const seen = new Set(rows.flatMap((r) => r[3].split(', ').map((w) => w.split(' ')[0])).filter(Boolean))
  expect([...seen].toSorted()).toEqual(Object.keys(WAITS).toSorted())
})
