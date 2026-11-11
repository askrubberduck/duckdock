import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryDecision, FactoryFact, FactoryItem, FactoryReview } from '../protocol.ts'
import { inspectOf, type InspectData } from './inspect.ts'
import { factoryItem, item, log } from './lane-fixture.ts'

const p = asProjectId('p1'),
  now = Date.UTC(2026, 10, 3, 14, 0)
const data = (o: Partial<InspectData> = {}): InspectData => ({ items: [], log: [], decisions: [], now, ...o })
const ids = (i: FactoryItem, o?: Partial<InspectData>) => inspectOf(i, data(o)).map((s) => s.id)
const sec = (i: FactoryItem, id: string, o?: Partial<InspectData>) => inspectOf(i, data(o)).find((s) => s.id === id)
const fact = (id: FactoryFact['id'], ok: boolean, detail = ''): FactoryFact => ({ id, ok, detail })

test('a gate item: why, kind, class, criteria, its path at the gate and its matter; no agent, reviews, merge', () => {
  const i = factoryItem(p, 'FP-1', 'proposed', 0, { prompt: 'FP-1: fix it\n\n## Acceptance criteria\n- [ ] one' })
  const d: FactoryDecision = {
    id: 1,
    project: p,
    key: 'FP-1',
    run: 1,
    subject: 'gate',
    matter: '',
    verdict: 'yes',
    reason: null,
    text: null,
    by: 'decide:typesafe',
    watch: null,
    outcome: 'applied',
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
    question: 'clear',
    p: 0.9,
  }
  expect(ids(i, { decisions: [d] })).toEqual(['why', 'kind', 'class', 'criteria', 'path'])
  const path = sec(i, 'path', { decisions: [d] })!
  expect(path.rows.at(-1)).toMatchObject({ text: 'Gate', mark: '◉', tone: 'ok' })
  expect(path.stages?.s.fast.map((x) => x.question)).toEqual(['clear'])
  expect(sec(i, 'class')!.rows[0]).toMatchObject({ text: 'not set yet', tone: 'dim' })
})

test('a pr item: M1–M5 met, M6 the human’s ✋, the rest ahead; the facts but E6 and E8', () => {
  const i = factoryItem(p, 'DD-1', 'pr', 0, { mergeWait: 'waits for M6 (your accept)', agent: 'claude', turns: 3 })
  const facts = [fact('tracker', true, 'jira'), fact('factory', true), fact('line', false, 'pr'), fact('kind', true)]
  const s = inspectOf(i, data({ facts }))
  expect(s.map((x) => x.id)).toEqual(['why', 'kind', 'class', 'agent', 'ready', 'merge']) // no journal: no path
  const m = s.find((x) => x.id === 'merge')!
  expect(m.inline).toBe(true)
  expect(m.note).toBe('merge waits for M6 (your accept)')
  expect(m.rows.map((r) => `${r.label}${r.mark}`).join(' ')).toBe('M1✓ M2✓ M3✓ M4✓ M5✓ M6✋ M7· M8· M9·')
  expect(m.rows[5]!.tone).toBe('accent')
  const ready = s.find((x) => x.id === 'ready')!.rows
  expect(ready.map((r) => r.mark)).toEqual(['✓', '✓']) // tracker and kind: line (E6) and factory (E8) dropped
  expect(s.find((x) => x.id === 'agent')!.rows[0]).toMatchObject({ agent: 'claude' })
})

test('a merged item: its release facts from its wait; once released, the tag alone', () => {
  const i = factoryItem(p, 'DD-2', 'merged', 0, { releaseWait: 'waits for R5 (sign-off)' })
  const r = sec(i, 'release')!
  expect(r.rows.map((x) => x.mark).join('')).toBe('✓✓✓✓✋')
  const done = sec({ ...i, state: 'kept', releaseWait: null, release: 'v0.2.1' }, 'release')!
  expect(done).toMatchObject({ note: 'released in v0.2.1', rows: [] })
  expect(ids(factoryItem(p, 'DD-3', 'merged', 0))).not.toContain('release')
})

test('a blocked queued item: its blockers open, standing in red', () => {
  const i = factoryItem(p, 'DD-4', 'queued', 0, { blockedBy: ['DD-1'], blocked: true })
  const s = inspectOf(i, data({ items: [i] }))
  expect(s.find((x) => x.id === 'blockers')!.rows).toEqual([{ label: 'DD-1', text: 'open', mark: '⧗', tone: 'err' }])
  expect(s.find((x) => x.id === 'why')!.rows[1]!.tone).toBe('err')
})

test('a reviewed item: its criteria by the verdict, its review rounds, its path from the journal', () => {
  const r: FactoryReview = {
    round: 1,
    reviewer: 'codex-reviewer',
    sha: 'a1b2c3d4e5',
    verdict: 'changes',
    ts: now,
    changed: null,
    url: null,
    findings: [{ path: 'a.ts', line: 1, text: 'x', status: 'open', url: null }],
  }
  const i = item({ reviewerAgent: 'codex', fallback: 'claude' })
  const s = inspectOf(i, data({ log, reviews: [r] }))
  expect(s.map((x) => x.id)).toEqual([
    'why',
    'kind',
    'class',
    'agent',
    'reviewer',
    'blockers',
    'criteria',
    'reviews',
    'path',
  ])
  expect(s.find((x) => x.id === 'reviews')!.rows).toEqual([
    { label: 'r1', text: 'codex-reviewer · a1b2c3d · 1 open', tone: 'err' },
  ])
  const crits = s.find((x) => x.id === 'criteria')!.rows
  expect(crits.map((c) => c.mark).join('')).toBe('✓✓✗○✓')
  expect(s.find((x) => x.id === 'reviewer')!.rows[0]).toMatchObject({ agent: 'codex', tone: 'warn' })
  const path = s.find((x) => x.id === 'path')!.rows
  expect(path.find((r) => r.mark === '!')).toMatchObject({ text: '↺ Run 2 · ? you', tone: 'accent' }) // its builder asks the human
})
