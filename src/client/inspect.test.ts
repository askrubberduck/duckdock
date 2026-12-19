import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import { because, type FactoryDecision, type FactoryFact, type FactoryItem, type FactoryReview } from '../protocol.ts'
import { inspectHead, inspectOf, type InspectData } from './inspect.ts'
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
  expect(path.rows.at(-1)).toMatchObject({ text: 'Gate', mark: '!', tone: 'accent' }) // the current, waiting for your go: PIP_ROLE w
  expect(path.stages?.s.fast.map((x) => x.question)).toEqual(['clear'])
  expect(sec(i, 'class')!.rows[0]).toMatchObject({ text: 'not set yet', tone: 'muted' })
})

test('a pr item: M1–M5 met, M6 the human’s ✋, the rest ahead; the facts but E6 and E8', () => {
  const i = factoryItem(p, 'DD-1', 'pr', 0, { mergeWhy: because('M6', { sha: 'abc' }), agent: 'claude', turns: 3 })
  const facts = [fact('tracker', true, 'jira'), fact('factory', true), fact('line', false, 'pr'), fact('kind', true)]
  const s = inspectOf(i, data({ facts }))
  expect(s.map((x) => x.id)).toEqual(['why', 'kind', 'class', 'agent', 'ready', 'merge']) // no journal: no path
  const m = s.find((x) => x.id === 'merge')!
  expect(m.inline).toBe(true)
  expect(m.note).toBe('merge M6: your accept on abc')
  expect(m.rows.map((r) => `${r.label}${r.mark}`).join(' ')).toBe('M1✓ M2✓ M3✓ M4✓ M5✓ M6✋ M7· M8· M9·')
  expect(m.rows[5]!.tone).toBe('accent')
  const ready = s.find((x) => x.id === 'ready')!.rows
  expect(ready.map((r) => r.mark)).toEqual(['✓', '✓']) // tracker and kind: line (E6) and factory (E8) dropped
  expect(s.find((x) => x.id === 'agent')!.rows[0]).toMatchObject({ agent: 'claude' })
})

test('a merged item: its release facts from its wait; once released, the tag alone', () => {
  const i = factoryItem(p, 'DD-2', 'window', 0, { releaseWhy: because('R5', { sha: 'abc' }) })
  const r = sec(i, 'release')!
  expect(r.rows.map((x) => x.mark).join('')).toBe('✓✓✓✓✋')
  const done = sec(factoryItem(p, 'DD-2', 'kept', 0, { release: 'v0.2.1' }), 'release')!
  expect(done).toMatchObject({ note: 'released in v0.2.1', rows: [] })
  expect(ids(factoryItem(p, 'DD-3', 'window', 0))).not.toContain('release')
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
  expect(crits.map((c) => c.mark).join('')).toBe('✓✓✕○✓')
  expect(s.find((x) => x.id === 'reviewer')!.rows[0]).toMatchObject({ agent: 'codex', tone: 'warn' })
  const path = s.find((x) => x.id === 'path')!.rows
  expect(path.find((r) => r.mark === '!')).toMatchObject({ text: '↺ Run 2 · ? you', tone: 'accent' }) // its builder asks the human
})

test('the head: key · kind → state · pips, why it exists; its facts a row each, those with no data left out', () => {
  const i = factoryItem(p, 'ENG-1', 'pr', now, {
    agent: 'claude',
    reviewerAgent: 'codex',
    parent: 'ENG-9',
    parentTitle: 'Logins',
    why: because('pr', { url: 'https://github.com/o/r/pull/41', n: '41' }),
    sha: 'a81f3c9e5d2b7046',
    blockedBy: ['ENG-2'],
    blocked: true,
  })
  const h = inspectHead(i, {
    ...data({ config: { tasks: { review: [{ agent: 'codex' }, { agent: 'claude', model: 'opus', off: true }] } } }),
    where: 'demo · local',
    goal: 'Fast logins',
    model: 'sonnet',
  })
  expect(h.line).toMatch(/^ENG-1 · code → draft PR · \S+$/)
  expect(h.why).toBe('why it exists: ENG-9 Logins · goal: Fast logins')
  const K = {
    now: t('factory.insp.now'),
    class: t('factory.insp.class'),
    agent: t('factory.insp.agent'),
    inspector: t('factory.insp.inspector'),
    reviewer: t('factory.insp.reviewer'),
    host: t('factory.insp.host'),
    spent: t('factory.insp.spent'),
    came: t('factory.insp.came'),
    blockedBy: t('factory.insp.blockedBy'),
    acceptor: t('factory.insp.acceptor'),
  }
  expect(h.kv.map((r) => r.label)).toEqual(Object.values(K))
  const v = (k: keyof typeof K) => h.kv.find((r) => r.label === K[k])!
  expect([v('agent').text, v('agent').agent, v('inspector').agent]).toEqual(['sonnet', 'claude', 'codex'])
  expect(v('reviewer').text).toBe(t('factory.insp.pool', { pool: 'Codex' })) // the off one left out
  expect(v('blockedBy')).toMatchObject({ text: `ENG-2 ${t('factory.insp.isOpen')}`, tone: 'err' })
  expect(v('acceptor').text).toBe(`${t('factory.human')} · https://github.com/o/r/pull/41 · a81f3c9e5d2b`)
  // a bare one: no builder, inspector, pool, blockers or release
  const b = inspectHead(factoryItem(p, 'ENG-2', 'queued', now), { ...data(), where: 'demo · local' })
  expect(b.kv.map((r) => r.label)).toEqual([K.now, K.class, K.host, K.spent, K.came, K.acceptor])
  expect(b.why).toBe(`why it exists: ${t('factory.noInitiative')}`)
})
