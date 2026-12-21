import { expect, test } from 'bun:test'

import { factoryItem, type LineItem } from '../client/lane-fixture.ts'
import { asProjectId } from '../ids.ts'
import {
  ACTS,
  type ActId,
  type FactoryAct,
  type FactoryItem,
  type Place,
  PLACES,
  refusalOf,
  waitIdOf,
} from '../protocol.ts'

// What each act needs beside its name.
const act = (id: ActId) => ({ do: id, outcome: 'accept', text: 'x', class: 'deep', before: null }) as FactoryAct
const p = asProjectId('p1'),
  on = (state: Place, o: Partial<LineItem> = {}) => factoryItem(p, 'DD-1', state, 0, o),
  IDS = Object.keys(ACTS) as ActId[]
const ask = { to: 'human', question: 'q?', ts: 5 },
  dispute = { criterion: 'c1', text: 't', why: 'w', evidence: '', ts: 6 }
const ANY: ActId[] = ['settle', 'escape'], // an older run of the key may take them: hostd finds it
  HOLD: ActId[] = ['rework', 'already', 'reviewAgain', 'requeue', 'toPr', 'drop'],
  GATE: ActId[] = ['go', 'kill', 'defer', 'clarify', 'research']

// Every place bare, then each fact that opens or shuts a wait: the acts that hostd takes with the wait shown.
const bare: Partial<Record<Place, ActId[]>> = {
  proposed: [...GATE, 'class'],
  deferred: [...GATE, 'class'],
  queued: ['class', 'rank'],
  plan: ['stop', 'class'],
  build: ['stop', 'class'],
  check: ['stop', 'class'],
  review: ['stop', 'class'],
  hold: [...HOLD, 'class'],
  pr: ['drop', 'class'],
  merge: ['drop', 'class'],
  accept: ['choose', 'class'],
}
type Row = [name: string, item: FactoryItem, taken: ActId[]]
const rows: Row[] = [
  ...PLACES.map((s): Row => [s, on(s), bare[s] ?? []]),
  ['a question', on('build', { asking: ask }), ['answer', 'stop', 'class']],
  ['one the product has', on('build', { asking: { ...ask, product: true } }), ['answer', 'stop', 'class']],
  ["a role's", on('build', { asking: { ...ask, to: 'architect' } }), ['stop', 'class']],
  ['one answered', on('build', { asking: { ...ask, answered: true } }), ['stop', 'class']],
  ['a dispute', on('build', { dispute }), ['keep', 'dropCriterion', 'stop', 'class']],
  [
    'one the product has',
    on('build', { dispute: { ...dispute, product: true } }),
    ['keep', 'dropCriterion', 'stop', 'class'],
  ],
  ['one ruled', on('build', { dispute: { ...dispute, verdict: 'keep' } }), ['stop', 'class']],
  ['a report', on('accepted', { report: true }), ['seen']],
  ['a late defect', on('kept', { defect: { fix: 'abc', subject: 'fix: x', lines: 3 } }), ['defect', 'notDefect']],
  ['a PR to sign', on('merge', { sha: 'abc', merges: true }), ['sign', 'drop', 'class']],
  ['one signed', on('merge', { sha: 'abc', signed: 'abc', merges: true }), ['drop', 'class']],
  ['a To PR under way', on('hold', { busy: true }), ['class']],
  ['a blocked one', on('queued', { blocked: true, blockedBy: ['DD-2'] }), ['class']],
]
test('the acts by place and wait: hostd takes each with the id of the wait shown, and no other', () => {
  for (const [name, i, want] of rows) {
    const taken = IDS.filter((id) => !refusalOf(i, act(id), waitIdOf(i, id)))
    expect([name, taken.filter((id) => !ANY.includes(id)).toSorted()]).toEqual([name, want.toSorted()])
    // another wait's id, or none: refused as stale, the wait being open
    for (const id of taken)
      if (waitIdOf(i, id) !== undefined)
        for (const wait of ['another', undefined])
          expect([name, id, refusalOf(i, act(id), wait)?.kind]).toEqual([name, id, 'stale'])
  }
  // an outcome that the step does not name
  const i = on('accept')
  expect(refusalOf(i, { do: 'choose', outcome: 'maybe' }, waitIdOf(i, 'choose'))).toEqual({
    kind: 'refused',
    text: 'outcome must be one of accept, reject',
  })
})
