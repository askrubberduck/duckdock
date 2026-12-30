import { expect, test } from 'bun:test'

import { inspectOf } from '../../client/factory/inspect.ts'
import { factoryItem, logRow } from '../../client/factory/lane-fixture.ts'
import { asProjectId } from '../../protocol/ids.ts'
import { inspectLines } from './factory-inspect.ts'
import type { Cell } from './pop.ts'

// The factory's cells (factory-term.ts) and the inspector's lines (factory-inspect.ts): the card's details.
const txt = (l: Cell[]) => l.map((x) => (x === 'spin' ? '⠋' : x[0])).join('')
const p1 = asProjectId('p1')
// DD-7 under review: in, the gate's go, its run by claude and check passed; its three
// criteria, one failed, codex reviewing.
const reviewed = {
  items: [
    factoryItem(p1, 'DD-7', 'review', 0, {
      source: 'agent',
      agent: 'claude',
      reviewerAgent: 'codex',
      class: 'standard',
      prompt: 'DD-7: fix it\n\n## Acceptance criteria\n- [ ] one\n- [ ] two\n- [ ] three',
      verdict: {
        run: 1,
        round: 1,
        sha: 'a1b2c3d',
        pass: false,
        ts: 5,
        notes: '',
        criteria: [
          { id: 'c1', text: 'one', pass: true, evidence: '' },
          { id: 'c2', text: 'two', pass: false, evidence: '' },
        ],
      },
    }),
  ],
  log: [
    logRow(1, 1, null, 'proposed', null, 'DD-7'),
    logRow(1, 2, 'proposed', 'queued', null, 'DD-7'),
    logRow(1, 3, 'queued', 'build', null, 'DD-7'),
    logRow(1, 4, 'build', 'check', null, 'DD-7'),
    logRow(1, 5, 'check', 'review', null, 'DD-7'),
  ],
}

// DD-142: the criteria inline.
test("the inspector's panel: the criteria with their results", () => {
  const [i] = reviewed.items
  const ls = inspectLines(inspectOf(i!, { items: reviewed.items, log: reviewed.log, now: 0 }), 110, {
    goal: 'ship v2',
    where: 'duckdock · mini-1',
  }).map(txt)
  expect(ls.some((l) => /✓ one\s+✕ two\s+· three/.test(l))).toBe(true)
})
