import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { because, type FactoryDecision, type FactoryItem, type ProviderOut } from '../protocol.ts'
import { factoryItem, lineProject } from './lane-fixture.ts'
import { ageOf, litOf, noteMotion } from './motion.ts'

const p = asProjectId('p1')
type L = Parameters<typeof noteMotion>[2]
const list = (items: FactoryItem[], o: Partial<L> = {}): L => ({
  items,
  projects: {},
  decisions: [],
  providers: [],
  ...o,
})
const verdict: FactoryItem['verdict'] = { run: 1, round: 1, sha: 'abc', pass: true, criteria: [], notes: '', ts: 0 }

test('a change of state moves its row, a still one or the first read nothing (DD-130)', () => {
  const at = 1_000_000
  const a = factoryItem(p, 'M-1', 'working', 0),
    b = factoryItem(p, 'M-2', 'working', 0)
  noteMotion('h', undefined, list([a, b]), at)
  expect(ageOf('step', 'h/p1/M-1', at)).toBe(Infinity)
  // M-1 goes to review with a verdict; M-2 stays as it was
  noteMotion('h', list([a, b]), list([{ ...a, state: 'reviewing', verdict }, b]), at)
  expect(ageOf('step', 'h/p1/M-1', at + 100)).toBe(100)
  expect(ageOf('flash', 'h/p1/M-1', at + 100)).toBe(100)
  for (const m of ['step', 'flash', 'doing', 'beam'] as const) expect(ageOf(m, 'h/p1/M-2', at)).toBe(Infinity)
})

test('a row flashes on a question, an acceptance or a stop; a project as its line stops', () => {
  const at = 2_000_000,
    a = factoryItem(p, 'F-1', 'working', 0),
    b = factoryItem(p, 'F-2', 'pr', 0),
    c = factoryItem(p, 'F-3', 'working', 0)
  const asking = { to: 'human', question: 'which?', ts: 0 }
  noteMotion(
    'h',
    list([a, b, c]),
    list(
      [
        factoryItem(p, 'F-1', 'working', 0, { asking }),
        { ...b, acceptedBy: 'human' },
        factoryItem(p, 'F-3', 'waiting-human', 0),
      ],
      {
        projects: { [p]: lineProject({ halted: { at: 0, by: 'the human' } }) },
      },
    ),
    at,
  )
  for (const k of ['h/p1/F-1', 'h/p1/F-2', 'h/p1/F-3', 'h/p1']) expect(ageOf('flash', k, at)).toBe(0)
})

test('a station beams on its scale, lit the glyphs that changed; arrivals, drops, joins, decisions, probes, tags (DD-133)', () => {
  const at = 3_000_000,
    pr = factoryItem(p, 'B-1', 'pr', 0, { mergeWhy: because('M2', { head: 'h', sha: 's' }) }),
    gone = factoryItem(p, 'B-2', 'queued', 0),
    run = factoryItem(p, 'B-3', 'merged', 0)
  const d: FactoryDecision = {
    id: 7,
    project: p,
    key: 'B-3',
    run: 1,
    subject: 'gate',
    matter: 'm',
    verdict: null,
    reason: null,
    text: null,
    by: 'decide',
    watch: null,
    outcome: 'applied',
    pending: false,
    watchUsd: 0,
    ts: 0,
    updatedAt: 0,
    revises: null,
  }
  const tags = { tag: 'v1.0.1', sha: 's', n: 1 }
  const prov = (waits: number): ProviderOut[] => [
    { key: 'claude:a', agent: 'claude', account: 'a', until: 0, reason: 'out', waits },
  ]
  const rel = (t: (typeof tags)[]): L['projects'] => ({
    [p]: lineProject({ releases: { next: null, sha: null, tags: t } }),
  })
  noteMotion(
    'h',
    list([pr, gone, run], { providers: prov(2), projects: rel([]) }),
    list(
      [
        factoryItem(p, 'B-1', 'pr', 0, { mergeWhy: because('M4', { n: 1 }) }),
        { ...gone, state: 'dropped' },
        factoryItem(p, 'B-3', 'merged', 0, { releaseWhy: because('R2', { list: 'X escaped', key: 'X' }) }),
        factoryItem(p, 'B-4', 'proposed', 0),
      ],
      { decisions: [d], providers: prov(3), projects: rel([tags]) },
    ),
    at,
  )
  expect(litOf('h/p1/B-1', at)).toEqual([1, 2, 3])
  expect(ageOf('drop', 'h/p1/B-2', at)).toBe(0)
  expect(ageOf('join', 'h/p1/B-3', at)).toBe(0)
  expect(ageOf('decide', 'h/p1/B-3', at)).toBe(0)
  expect(ageOf('arrive', 'h/p1/B-4', at)).toBe(0)
  expect(ageOf('probe', 'h/claude:a', at)).toBe(0)
  expect(ageOf('tag', 'h/p1/v1.0.1', at)).toBe(0)
})
