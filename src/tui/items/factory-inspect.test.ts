import { expect, test } from 'bun:test'

import { inspectOf } from '../../client/inspect.ts'
import { factoryItem, logRow } from '../../client/lane-fixture.ts'
import { asProjectId } from '../../ids.ts'
import { type FactoryDecision } from '../../protocol.ts'
import { inspectLines } from './factory-inspect.ts'
import type { Cell } from './pop.ts'

// The factory's cells (factory-term.ts) and the inspector's lines (factory-inspect.ts): the card's details.
const txt = (l: Cell[]) => l.map((x) => (x === 'spin' ? '⠋' : x[0])).join('')
const p1 = asProjectId('p1')
// DD-7 under review: in, the gate's go by decide at .96 (its class), its run by claude and check passed; its three
// criteria, one failed, codex reviewing.
const reviewed = {
  items: [
    factoryItem(p1, 'DD-7', 'reviewing', 0, {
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
    { ...logRow(1, 2, 'proposed', 'queued', null, 'DD-7'), by: 'decide:claude', p: 0.96 },
    logRow(1, 3, 'queued', 'working', null, 'DD-7'),
    logRow(1, 4, 'working', 'claimed', null, 'DD-7'),
    logRow(1, 5, 'claimed', 'reviewing', null, 'DD-7'),
  ],
}

// DD-141: the views' builds and the attempts, off the rows from 100 columns, in the inspector.
test("the inspector: its views' builds and its attempts", () => {
  const i = factoryItem(p1, 'DD-1', 'working', 0, {
    agent: 'claude',
    turns: 3,
    costUsd: 1.2,
    views: [
      { name: 'floorplan', state: 'ready', stage: 'gate' },
      { name: 'graphify', state: 'failed', stage: 'gate' },
    ],
  })
  const text = inspectLines(inspectOf(i, { items: [i], log: [], decisions: [], now: 0 }), 100).map(txt)
  expect(text).toContainEqual(expect.stringMatching(/^views +◆ floorplan$/))
  expect(text).toContainEqual(expect.stringMatching(/^ +✕ graphify$/))
  // its attempts; its $ and turns are the card's Limits, not here
  expect(text).toContainEqual(expect.stringMatching(/^agent +.*0 attempts/))
  expect(text.join('\n')).not.toContain('$1.2')
})

// DD-142: the inspector as the design: the goal, project · host, when it came in; its builder → its inspector
// (read-only); the criteria inline; ◆ the matter's subject · verdict «text», its rungs numbered; ` ! doing` at its foot.
test("the inspector's panel: goal, where, came in, inspector read-only, criteria inline, the matter, the footer", () => {
  const [i] = reviewed.items
  const decision: FactoryDecision = {
    id: 1,
    project: p1,
    key: 'DD-7',
    run: 1,
    subject: 'gate',
    matter: 'fix it',
    verdict: 'go',
    reason: 'small',
    text: null,
    by: 'product:pm',
    watch: null,
    outcome: 'confirm',
    pending: true,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
  }
  const ls = inspectLines(
    inspectOf(i!, { items: reviewed.items, log: reviewed.log, decisions: [decision], now: 0 }),
    110,
    { goal: 'ship v2', where: 'duckdock · mini-1', came: Date.now(), doing: 'needs you: confirm', needs: true },
  ).map(txt)
  expect(ls).toContain('           goal: ship v2')
  expect(ls).toContain('kind       duckdock · mini-1')
  expect(ls).toContainEqual(expect.stringMatching(/^ {11}agent · \d{1,2}:\d\d\s[AP]M$/))
  expect(ls).toContain('reviewer   → inspector Codex (read-only)')
  expect(ls).toContainEqual(expect.stringMatching(/^criteria   ✓ one {2}✕ two {2}· three$/))
  expect(ls).toContain('           ◆ gate · go  «fix it»')
  expect(ls).toContain('           2 product «go» small')
  expect(ls).toContain('           4 you …')
  expect(ls.at(-1)).toBe(' !   needs you: confirm')
})
