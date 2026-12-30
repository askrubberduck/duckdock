import { expect, test } from 'bun:test'

import { lineItem } from '../../client/factory/lane-fixture.ts'
import { because, needOf, needsHuman, WAITS, waitOf, type Place, LINE } from '../../protocol.ts'
import { asProjectId, asSessionId } from '../../protocol/ids.ts'
import { waitsOf, type WaitFacts, asksOf } from './waits.ts'

const SHA = '7c41d0e2a9b8',
  asking = { question: 'which?', ts: 5 },
  dispute = { criterion: 'c2', text: 't', why: 'w', evidence: 'e', ts: 6 },
  ask = { id: 'q1', questions: [], ts: 7 },
  limit = { kind: 'session', resetAt: 50, resume: 'auto', session: asSessionId('s1'), agent: 'claude' } as never,
  merge = (code: 'M1' | 'M3none' | 'M6', sha = SHA) => ({
    merges: true,
    sha: SHA,
    mergeWhy: because(code, { sha }) as never,
  })

// Each fact a wait comes of and who holds it. need: what every screen asks the human for (needOf), '' for nothing.
type Row = [name: string, state: Place, facts: Partial<WaitFacts>, waits: string, need: string]
const rows: Row[] = [
  // the order of the kinds
  [
    'a provider out and a question',
    'build',
    { waitUntil: 60, asking },
    'outage provider 3, question human 5',
    'question',
  ],
  ['nothing', 'build', {}, '', ''],
  ['a To PR under way hides the rest', 'hold', { busy: true, asking }, 'push line 3', ''],
  ['a question to the human', 'build', { asking }, 'question human 5', 'question'],
  ['an answered one', 'build', { asking: { ...asking, answered: true } }, 'question line 5', ''],
  ['a dispute', 'build', { dispute }, 'dispute human 6', 'dispute'],
  ['one ruled, its builder not told yet', 'build', { dispute: { ...dispute, ruled: true } }, 'dispute line 6', ''],
  ['a question and a dispute', 'build', { asking, dispute }, 'question human 5, dispute human 6', 'question'],
  ["its chat's question", 'build', { ask }, 'approval human q1', 'approval'],
  ['a document', 'accept', { asks: asksOf({ step: 'accept' }, LINE) }, 'step human 3', 'step'],
  ['a park', 'hold', { why: because('stopped', {}) }, 'hold human 3', 'hold'],
  ['a park that the foreman reads', 'hold', { led: true }, 'hold line 3', ''],
  ['a park of a commit', 'hold', { sha: SHA }, `hold human 3-${SHA}`, 'hold'],
  ['the gate', 'proposed', {}, 'go human 3', 'go'],
  ['deferred', 'deferred', { why: because('deferred', { by: 'the human' }) }, '', ''],
  ['not ready', 'proposed', { why: because('notReady', { fact: 'criteria', text: 'x' }) }, 'go ticket 3', ''],
  ["the watch's note", 'build', { watch: 'silent 15m' }, 'watch human 3', 'watch'],
  ['a usage limit', 'build', { limit }, 'outage provider 3', ''],
  ['a provider out', 'queued', { waitUntil: 60 }, 'outage provider 3', ''],
  ['an unread ticket', 'queued', { why: because('unreadable', { text: 'x' }), waitUntil: 60 }, 'outage ticket 3', ''],
  ['blockers', 'queued', { blocked: true, blockedBy: ['DD-2'] }, 'blockers items 3', ''],
  ["the merge's review", 'pr', merge('M1'), `merge human ${SHA}`, 'merge'],
  ["the merge's CI", 'pr', merge('M3none'), `merge forge ${SHA}`, ''],
  ["the merge's accept", 'pr', merge('M6'), `merge human ${SHA}`, 'merge'],
  ['the accept given', 'pr', { ...merge('M6'), signed: SHA }, `merge line ${SHA}`, ''],
  ['an accept, its merge rule gone', 'pr', { ...merge('M6'), merges: false }, `merge line ${SHA}`, ''],
  ['a wait of a merge done', 'window', merge('M6'), '', ''],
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
    const said = waits.map((w) => `${w.kind} ${w.by} ${w.id}`).join(', ')
    expect(needsHuman({ waits })).toBe(!!needOf({ waits }))
    return [name, said, needOf({ waits })?.kind ?? '']
  })
  expect(read as unknown[]).toEqual(rows.map(([name, , , waits, need]) => [name, waits, need]))
  // every kind has its row
  const seen = new Set(rows.flatMap((r) => r[3].split(', ').map((w) => w.split(' ')[0])).filter(Boolean))
  expect([...seen].toSorted()).toEqual([...WAITS].toSorted())
  // an outage of a building one is its builder's
  const agent = (at: Place, chats: WaitFacts['chats']) =>
    waitOf({ waits: waitsOf(facts(at, { waitUntil: 60, pick: 'claude', chats })) }, 'outage')?.agent
  expect(agent('build', [{ role: 'builder', seat: 0, agent: 'grok' }])).toBe('grok')
})
