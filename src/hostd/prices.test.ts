import { expect, test } from 'bun:test'

import codexModels from '../adapters/fixtures/codex-models.json'
import { addRequest } from '../adapters/turn-usage.ts'
import type { TurnUsage } from '../protocol.ts'
import { priceOf } from './prices.ts'

const t = (i: number, o: number, r = 0, w = 0) => ({ in: i, out: o, cacheRead: r, cacheWrite: w })

test('a cache read and a cache write turn cost their own rates', () => {
  expect(priceOf('claude-sonnet-5-5', t(1_000_000, 0))).toBeCloseTo(2) // input, per million
  // Sonnet 5.5: cache reads 0.05× input ($0.10), 5-minute writes $2.50.
  expect(priceOf('claude-sonnet-5-5', t(0, 0, 2_000_000, 0))).toBeCloseTo(0.2)
  expect(priceOf('claude-sonnet-5-5', t(0, 0, 0, 2_000_000))).toBeCloseTo(5)
  expect(priceOf('gpt-6.1-sol', t(0, 0, 1_000_000, 1_000_000))).toBeCloseTo(0.1 + 2.5)
})

test('a request over the long-context threshold pays the long tier, whole; a turn sums its requests', () => {
  const by = new Map<string, TurnUsage>()
  addRequest(by, 'claude-haiku-5-5', t(10_000, 1_000, 80_000, 10_000)) // a 100K prompt: short
  addRequest(by, 'claude-haiku-5-5', t(10_000, 1_000, 80_000, 10_001)) // over 100K: long
  const u = by.get('claude-haiku-5-5')!
  expect(u.long).toEqual(t(10_000, 1_000, 80_000, 10_001))
  const short = (10_000 * 0.1 + 1_000 * 0.5 + 80_000 * 0.01 + 10_000 * 0.125) / 1e6
  const long = (10_000 * 0.5 + 1_000 * 2.5 + 80_000 * 0.05 + 10_001 * 0.625) / 1e6
  expect(priceOf('claude-haiku-5-5', u.tokens, u.long)).toBeCloseTo(short + long, 10)
  // OpenAI over 272K input: input and cache twice, output 1.5×.
  const g = new Map<string, TurnUsage>()
  addRequest(g, 'gpt-6.1-sol', t(73_000, 1_000_000, 200_000))
  expect(priceOf('gpt-6.1-sol', g.get('gpt-6.1-sol')!.tokens, g.get('gpt-6.1-sol')!.long)).toBeCloseTo(
    (73_000 * 4 + 1_000_000 * 15 + 200_000 * 0.2) / 1e6,
  )
  // A model without a tier ignores its size.
  const o = new Map<string, TurnUsage>()
  addRequest(o, 'claude-opus-5-5', t(900_000, 0))
  expect(o.get('claude-opus-5-5')!.long).toBeUndefined()
})

test("a dated or suffixed id takes its family's price; an unknown model has none", () => {
  expect(priceOf('claude-haiku-5-5-20261001', t(1000, 1000))).toBe(priceOf('claude-haiku-5-5', t(1000, 1000)))
  expect(priceOf('claude-opus-5-5[1m]', t(1000, 0))).toBe(priceOf('claude-opus-5-5', t(1000, 0)))
  expect(priceOf('totally-new-model', t(1000, 0))).toBeNull()
})

test('every Claude model and every codex fixture model has a price', () => {
  const claude = [
    'fable-5-2',
    'mythos-5-2',
    'fable-5-1',
    'mythos-5-1',
    'fable-5',
    'mythos-5',
    'mythos-preview',
    'opus-5-5',
    'opus-5',
    'opus-4-8',
    'opus-4-7',
    'opus-4-6',
    'opus-4-5',
    'sonnet-5-5',
    'sonnet-5',
    'sonnet-4-6',
    'sonnet-4-5',
    'haiku-5-5',
    'haiku-4-5',
  ].map((m) => `claude-${m}`)
  const codex = (codexModels as { data: { id: string }[] }[]).flatMap((p) => p.data.map((m) => m.id))
  expect(codex.length).toBeGreaterThan(0)
  for (const id of [...claude, ...codex]) expect(typeof priceOf(id, t(1000, 1000))).toBe('number')
})

test('a 1-hour cache write costs more than a 5-minute one; a claude web search adds $0.01', () => {
  // Opus 5.5: 5-minute writes $5 per million (1.25× input), 1-hour ones $8 (2×).
  expect(priceOf('claude-opus-5-5', t(0, 0, 0, 1_000_000), undefined, { cache1h: 1_000_000 })).toBeCloseTo(8)
  expect(priceOf('claude-opus-5-5', t(0, 0), undefined, { webSearches: 3 })).toBeCloseTo(0.03)
})

test("a long request's 1-hour cache writes pay the long tier's 2× input", () => {
  // Haiku 5.5 over 100K: input $0.50, so 1-hour writes $1 per million (the base tier's would be $0.20).
  const by = new Map<string, TurnUsage>()
  addRequest(by, 'claude-haiku-5-5', t(0, 0, 0, 200_000), { cache1h: 200_000 })
  const u = by.get('claude-haiku-5-5')!
  expect(u.long1h).toBe(200_000)
  expect(priceOf('claude-haiku-5-5', u.tokens, u.long, u)).toBeCloseTo(0.2, 10)
})
