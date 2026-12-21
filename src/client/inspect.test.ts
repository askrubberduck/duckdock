import { expect, test } from 'bun:test'

import { type FactoryReview } from '../protocol.ts'
import { inspectOf, type InspectData } from './inspect.ts'
import { item, log } from './lane-fixture.ts'

const now = Date.UTC(2026, 10, 3, 14, 0)
const data = (o: Partial<InspectData> = {}): InspectData => ({ items: [], log: [], decisions: [], now, ...o })

test('a reviewed item: its failed criterion and its open finding', () => {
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
  const i = item()
  const s = inspectOf(i, data({ log, reviews: [r] }))
  const rows = (id: string) => s.find((x) => x.id === id)!.rows
  expect(rows('reviews')).toMatchObject([{ text: expect.stringContaining('1 open'), tone: 'err' }])
  expect(rows('criteria').filter((c) => c.tone === 'err')).toMatchObject([
    { text: 'A regression test reproduces the leak' },
  ])
})
