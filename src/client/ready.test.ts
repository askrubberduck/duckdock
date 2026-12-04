import { expect, test } from 'bun:test'

import { FACTORY_JUDGMENTS, type FactoryReady, type FactoryReadyRow } from '../protocol.ts'
import { fixesOf, readyDoc } from './ready.ts'

const row = (
  key: string,
  o: Partial<
    Record<'tracker' | 'factory' | 'open' | 'criteria' | 'kind' | 'blockers' | 'line' | 'epic', [boolean, string]>
  > = {},
): FactoryReadyRow => {
  const facts = (['tracker', 'factory', 'open', 'criteria', 'kind', 'blockers', 'line', 'epic'] as const).map((id) => ({
    id,
    ok: o[id]?.[0] ?? true,
    detail:
      o[id]?.[1]
      ?? {
        tracker: 'linear',
        factory: '',
        open: 'Todo',
        criteria: '3',
        kind: 'code',
        blockers: '',
        line: '',
        epic: '0',
      }[id],
  }))
  return {
    key,
    title: `${key} title`,
    url: '',
    kind: 'code',
    brief: `${key}: brief`,
    facts,
    ready: facts.every((f) => f.ok || f.id === 'blockers'),
    blocks:
      key === 'ENG-1'
        ? [
            { id: 'lessons', text: 'duckdock factory: lessons\n- L1: x' },
            { id: 'instruction', text: 'duckdock factory: do the task' },
            { id: 'similar', text: 'duckdock factory: similar past tasks' },
          ]
        : [],
  }
}
const card = (epic: boolean, rows: FactoryReadyRow[], gate: string | null = null): FactoryReady => ({
  key: 'ENG-9',
  title: 'Epic',
  epic,
  rows,
  judgments: FACTORY_JUDGMENTS.map((id) => ({
    id,
    answer: id === 'duplicate' ? 'no' : null,
    reason: null,
    shadow: true,
  })),
  line: {
    agent: 'claude',
    model: null,
    route: false,
    reviewers: [{ agent: 'codex' }],
    maxTurns: 30,
    maxUsd: 10,
    wip: 1,
    queued: 1,
    gate,
    halted: false,
    protected: ['.github/**', '.duckdock/**'],
  },
})

test("fact rows: green with the detail, red with what to fix; the judgment the gate's; the line the factory's", () => {
  const d = readyDoc(card(false, [row('ENG-1')], 'product'), 'demo · local')
  expect(d).toContain('- ✓ Acceptance criteria listed — 3 in the description')
  expect(d).toContain('- ✓ Blockers closed — none')
  expect(d).toContain('- ? One task — the gate decides: product')
  expect(d).toContain('- ? Not a duplicate of other work — advice (shadow): no') // a model's answer, not admitted
  expect(d).toContain('- ✓ Ticket open — Todo')
  expect(d).toContain('- ✓ Ticket read from the tracker — linear')
  expect(d).toContain('- ✓ Line set up: trusted [factory], git repo')
  // the prompt in its order: the factory's blocks, labeled so, around the ticket's text
  expect(d).toContain(
    "_the factory's · lessons of this repo_\n\n````text\nduckdock factory: lessons\n- L1: x\n````\n\n_the factory's · the line's instruction_\n\n````text\nduckdock factory: do the task\n````\n\n"
      + "_from the tracker · read again at every run start_\n\n````text\nENG-1: brief\n````\n\n_the factory's · similar past tasks_",
  )
  expect(d).toContain(
    'demo · local · builder Claude Code · reviewers in turn from Codex · ≤ 30 turns · ≤ $10 · `protected .github/**, .duckdock/** → your accept`',
  )
  expect(d).toContain('_from [factory], not the ticket_ · position 2 · wip 1')
  expect(d).not.toContain('Fix in the ticket')
  const red = row('ENG-2', {
    criteria: [false, '0'],
    blockers: [false, 'ENG-7 In Progress'],
    line: [false, 'working'],
  })
  expect(red.ready).toBe(false)
  expect(row('ENG-3', { blockers: [false, 'ENG-7 In Progress'] }).ready).toBe(true) // it waits for them on the line
  expect(fixesOf(row('ENG-4', { open: [false, 'Done'], epic: [false, '2'] }))).toBe(
    'the ticket is Done: only an open ticket goes on the line',
  ) // closed: that alone
  expect(fixesOf(red)).toBe('add an “Acceptance criteria” list to the description; on the line: working') // blockers: waited for, nothing to fix
  const waits = readyDoc(card(false, [row('ENG-3', { blockers: [false, 'ENG-7 In Progress, ENG-8 Todo'] })]), 'x')
  expect(waits).toContain(
    '- ⧗ Blockers closed — waits for ENG-7, ENG-8: it goes on the line and starts once they close',
  )
  expect(waits).not.toContain('Fix in the ticket')
  // E1, E8: rows of the card, with hostd's why; nothing in the ticket fixes them
  const unread = row('ENG-6', {
    tracker: [false, "ENG-6 is no ticket of this repo's mapped tracker here"],
    factory: [false, 'project demo has no factory settings ([factory] in its settings)'],
  })
  expect(readyDoc(card(false, [unread]), 'x')).toContain(
    "- ✕ Ticket read from the tracker — ENG-6 is no ticket of this repo's mapped tracker here",
  )
  expect(fixesOf(unread)).toBe(
    "ENG-6 is no ticket of this repo's mapped tracker here; project demo has no factory settings ([factory] in its settings)",
  )
  expect(readyDoc(card(false, [unread]), 'x')).not.toContain('Fix in the ticket')
  expect(readyDoc(card(false, [red]), 'x')).toContain('**Fix in the ticket: add an “Acceptance criteria” list')
  const done = row('ENG-5', { open: [false, 'Done'], kind: [false, ''] })
  expect(readyDoc(card(false, [done]), 'x')).toContain('**the ticket is Done: only an open ticket goes on the line**')
  expect(readyDoc(card(false, [done]), 'x')).not.toContain('Fix in the ticket')
})

test('an epic: a section per open ticket with its facts and brief; none open says so', () => {
  const d = readyDoc(card(true, [row('ENG-1'), row('ENG-2', { kind: [false, 'chore'] })]), 'x')
  expect(d).toContain('Epic: its open tickets (2), each with its facts')
  expect(d).toContain('### ✓ ENG-1 ENG-1 title · code')
  expect(d).toContain('### ✕ ENG-2 ENG-2 title · code')
  expect(d).toContain("- ✕ Kind known — “chore” is no kind of this project: fix the ticket's “Kind:” line")
  expect(d).not.toContain('## The builder gets')
  expect(readyDoc(card(true, []), 'x')).toContain('No open tickets under it.')
})
