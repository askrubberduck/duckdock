import { expect, test } from 'bun:test'

import { inspectOf } from '../../client/inspect.ts'
import { factoryItem, logRow } from '../../client/lane-fixture.ts'
import { asProjectId } from '../../ids.ts'
import { because, type FactoryDecision } from '../../protocol.ts'
import { C } from '../views.tsx'
import { inspectLines } from './factory-inspect.ts'
import { cutCells, decisionBar, segW } from './factory-term.ts'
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

// cutCells: the cell that does not fit ends in …, the rest go; wide graphemes never leave two ….
test('cutCells: cut once, one …', () => {
  const text = (l: Cell[]) => l.map((c) => (c === 'spin' ? '' : c[0])).join('')
  expect(
    text(
      cutCells(
        [
          ['abc', C.text],
          ['def', C.dim],
        ],
        4,
      ),
    ),
  ).toBe('abc…')
  expect(
    text(
      cutCells(
        [
          ['ab', C.text],
          ['界界界', C.dim],
          ['x', C.dim],
        ],
        5,
      ),
    ),
  ).toBe('ab界…')
  expect(
    cutCells(
      [
        ['ab', C.text],
        ['cd', C.dim],
      ],
      4,
    ),
  ).toEqual([
    ['ab', C.text],
    ['cd', C.dim],
  ])
})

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

// DD-125: the inspector's merge scale wraps to the side panel's width (termPanel at 172 columns): M1–M9 all shown.
test("the inspector's merge scale fits the side panel, all nine facts", () => {
  const i = factoryItem(asProjectId('p1'), 'DD-1', 'pr', 0, { mergeWhy: because('M6', { sha: 'abc' }) })
  const w = 62,
    ls = inspectLines(inspectOf(i, { items: [i], log: [], decisions: [], now: 0 }), w)
  expect(Math.max(...ls.map(segW))).toBeLessThanOrEqual(w)
  const text = ls.map((l) => l.map((c) => (c === 'spin' ? '' : c[0])).join('')).join('\n')
  expect(text).toContain('✋ M6')
  expect(text).toContain('· M9')
})

// DD-142: a decision's bar: 0.5–1 in five cells of eighth blocks, ┃ the 0.9 threshold between the fourth and the
// fifth; ok at .9 and up, else warn; a shadow answer a ghost (▓ ░, ┆), faint.
test('decisionBar: 0.5–1, the 0.9 threshold ┃, eighth blocks; a shadow a ghost', () => {
  expect(txt(decisionBar(0.96, true, 0.9))).toBe('████┃▋')
  expect(decisionBar(0.96, true, 0.9)[0]).toEqual(['████', C.ok])
  expect(txt(decisionBar(0.75, true, 0.9))).toBe('██▌·┃·')
  expect(decisionBar(0.75, true, 0.9)[0]).toEqual(['██▌', C.warn])
  expect(txt(decisionBar(0.8, false, 0.9))).toBe('▓▓▓·┆·')
  expect(decisionBar(0.8, false, 0.9)[0]).toEqual(['▓▓▓', C.faint])
  expect(txt(decisionBar(0.4, true, 0.9))).toBe('····┃·')
  // the mark and the colour at the configured pass: .8 ┃ after the third cell, .85 ok there
  expect(txt(decisionBar(0.85, true, 0.8))).toBe('███┃▌·')
  expect(decisionBar(0.85, true, 0.8)[0]).toEqual(['███', C.ok])
  // it fills from then, the cells past the mark after the ones before it (the fifth too)
  expect(decisionBar(0.96, true, 0.9, 500)).toEqual([
    ['████', C.ok, 'fill', 500],
    ['┃', C.dim],
    ['▋', C.ok, 'fill', 692],
  ])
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
  expect(ls).toContainEqual(expect.stringMatching(/^ {11}agent · \d\d:\d\d$/))
  expect(ls).toContain('reviewer   → inspector codex (read-only)')
  expect(ls).toContainEqual(expect.stringMatching(/^criteria   ✓ one {2}✕ two {2}· three$/))
  expect(ls).toContain('           ◆ gate · go  «fix it»')
  expect(ls).toContain('           2 product «go» small')
  expect(ls).toContain('           4 you …')
  expect(ls.at(-1)).toBe(' !   needs you: confirm')
})
