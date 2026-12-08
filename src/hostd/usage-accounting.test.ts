// Usage accounting: what each agent's turn reports (its adapter's mapping, its scanned transcript) and its price.
import { expect, test } from 'bun:test'

import { mapClaudeMessage } from '../adapters/claude-events.ts'
import { codexTurnTokens } from '../adapters/codex-events.ts'
import codexModels from '../adapters/fixtures/codex-models.json'
import { mapOpencodeEvent, newState } from '../adapters/opencode-events.ts'
import { addRequest, claudeAcc } from '../adapters/turn-usage.ts'
import type { TurnUsage } from '../protocol.ts'
import { priceOf } from './prices.ts'
import { enc, gen, ocBill, ocUser, stepAt } from './usage-fixtures.ts'
import { parseAgy, parseOpencode, pb } from './usage-scan.ts'

// A live turn: the adapter's turn_complete usage.
const msg = (id: string, model: string, i: number, o: number, r = 0, w = 0) => ({
  type: 'assistant',
  message: {
    id,
    model,
    content: [],
    usage: { input_tokens: i, output_tokens: o, cache_read_input_tokens: r, cache_creation_input_tokens: w },
  },
})

test('one message repeated per content block counts once; models apart; take resets', () => {
  const a = claudeAcc()
  a.add(msg('m1', 'claude-opus-5-5', 2, 10, 100, 50))
  a.add(msg('m1', 'claude-opus-5-5', 2, 30, 100, 50)) // same message, later block: final usage
  a.add(msg('m2', 'claude-haiku-5-5', 5, 5))
  a.add(msg('m3', '<synthetic>', 9, 9))
  expect(a.take()).toEqual([
    { model: 'claude-opus-5-5', tokens: { in: 2, out: 30, cacheRead: 100, cacheWrite: 50 } },
    { model: 'claude-haiku-5-5', tokens: { in: 5, out: 5, cacheRead: 0, cacheWrite: 0 } },
  ])
  expect(a.take()).toEqual([])
})

test('claude: 1-hour cache writes and web searches reach the usage', () => {
  const a = claudeAcc()
  const m = msg('m1', 'claude-opus-5-5', 1, 1, 0, 50)
  a.add({
    ...m,
    message: {
      ...m.message,
      usage: {
        ...m.message.usage,
        cache_creation: { ephemeral_1h_input_tokens: 40 },
        server_tool_use: { web_search_requests: 2 },
      },
    },
  })
  expect(a.take()).toEqual([
    { model: 'claude-opus-5-5', tokens: { in: 1, out: 1, cacheRead: 0, cacheWrite: 50 }, cache1h: 40, webSearches: 2 },
  ])
})

test("claude's turn_complete carries the turn's usage, subagent messages included", () => {
  const cost: any = { total: 0, inTurn: true }
  mapClaudeMessage({ ...msg('m1', 'claude-opus-5-5', 1, 2), parent_tool_use_id: null } as any, cost)
  mapClaudeMessage({ ...msg('s1', 'claude-haiku-5-5', 3, 4), parent_tool_use_id: 'toolu_1' } as any, cost)
  const out = mapClaudeMessage(
    { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.1, modelUsage: {}, result: '' } as any,
    cost,
  )
  const end = out.find((e) => e.type === 'turn_complete') as any
  expect(end.usage.map((u: any) => u.model).sort()).toEqual(['claude-haiku-5-5', 'claude-opus-5-5'])
})

const b = (input: number, cached: number, out: number) => ({
  totalTokens: input + out,
  inputTokens: input,
  cachedInputTokens: cached,
  cacheWriteInputTokens: 0,
  outputTokens: out,
  reasoningOutputTokens: 0,
})

test("codex: a turn's tokens are the cumulative total's growth; unknown start from the first update's last", () => {
  // known start
  expect(codexTurnTokens(b(100, 0, 10), b(300, 150, 40))).toEqual({ in: 50, out: 30, cacheRead: 150, cacheWrite: 0 })
  // resumed thread: before = first.total - first.last
  const first = { total: b(1000, 600, 100), last: b(200, 100, 20) }
  expect(
    codexTurnTokens(
      { ...first.total, inputTokens: 800, cachedInputTokens: 500, outputTokens: 80, totalTokens: 880 },
      b(1000, 600, 100),
    ),
  ).toEqual({ in: 100, out: 20, cacheRead: 100, cacheWrite: 0 })
})

test("opencode: turn_complete sums the turn's steps and resets", () => {
  const st = newState('s1')
  const ev = (type: string, data: object = {}) => mapOpencodeEvent({ type, data: { sessionID: 's1', ...data } }, st)
  const step = (input: number, output: number, reasoning: number, read: number, write: number) =>
    ev('session.step.ended', {
      assistantMessageID: 'a',
      cost: 0.5,
      tokens: { input, output, reasoning, cache: { read, write } },
    })
  ev('session.execution.started')
  ev('session.step.started', { model: { providerID: 'p', id: 'm' } })
  step(1, 2, 1, 1, 0)
  step(2, 3, 1, 1, 1)
  const end = ev('session.execution.succeeded').find((e) => e.type === 'turn_complete') as any
  expect(end.usage).toEqual([{ model: 'p/m', tokens: { in: 3, out: 7, cacheRead: 2, cacheWrite: 1 }, costUsd: 1 }])
  ev('session.execution.started')
  expect((ev('session.execution.succeeded').find((e) => e.type === 'turn_complete') as any).usage).toBeUndefined()
})

test("opencode: a compaction's usage is its own model's, apart from the turn's steps", () => {
  const st = newState('s1')
  st.model = 'p/old' // a previous turn's: a configured model is not known until a step starts
  const ev = (type: string, data: object = {}) => mapOpencodeEvent({ type, data: { sessionID: 's1', ...data } }, st)
  const tokens = { input: 10, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }
  ev('session.execution.started')
  ev('session.step.started', { model: { providerID: 'p', id: 'a' } })
  ev('session.step.ended', { cost: 0.5, tokens })
  ev('session.compaction.ended', { cost: 0.25, tokens, model: { providerID: 'p', id: 'b' } })
  const end = ev('session.execution.succeeded').find((e) => e.type === 'turn_complete') as any
  expect(end).toMatchObject({ model: 'p/b', costUsd: 0.75 })
  expect(end.usage).toEqual([
    { model: 'p/a', tokens: { in: 10, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.5 },
    { model: 'p/b', tokens: { in: 10, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.25 },
  ])
  ev('session.execution.started')
  ev('session.compaction.ended', { cost: 0, tokens, model: { providerID: 'p', id: 'c' } })
  expect(
    (ev('session.execution.succeeded').find((e) => e.type === 'turn_complete') as any).usage.map((u: any) => u.model),
  ).toEqual(['p/c'])
})

test("opencode: a cost-only failed step keeps its model's cost in the usage", () => {
  const st = newState('s1')
  const ev = (type: string, data: object = {}) => mapOpencodeEvent({ type, data: { sessionID: 's1', ...data } }, st)
  ev('session.execution.started')
  ev('session.step.started', { model: { providerID: 'p', id: 'a' } })
  ev('session.step.failed', { cost: 0.5 })
  ev('session.compaction.ended', {
    cost: 0.25,
    tokens: { input: 10, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
    model: { providerID: 'p', id: 'b' },
  })
  const end = ev('session.execution.succeeded').find((e) => e.type === 'turn_complete') as any
  expect(end.costUsd).toBe(0.75)
  expect(end.usage.reduce((n: number, u: any) => n + u.costUsd, 0)).toBe(0.75)
  expect(end.usage.map((u: any) => u.model)).toEqual(['p/a', 'p/b'])
})

// A scanned transcript (usage-scan): turns and their usage.
const oc = (m: { type: string; data: object }) => ({ type: m.type, data: JSON.stringify(m.data) })

test("opencode: a turn per user message, billed per provider/model with opencode's cost; synthetic and compaction rows are not turns; subagents join their turn", () => {
  const sonnet = { id: 'sonnet', providerID: 'anthropic' }
  const p = parseOpencode(
    { id: 'ses_1', directory: '/r/duck' },
    [
      oc(ocUser(1000)),
      oc(ocBill(1001, 10, 0.1)),
      oc(ocBill(1002, 5, 0.2)),
      oc(ocBill(1003, 1, 0.3, sonnet)),
      { type: 'compaction', data: JSON.stringify({ status: 'completed', summary: '…' }) },
      { type: 'synthetic', data: JSON.stringify({ text: 'Continue', time: { created: 1004 } }) },
      oc(ocUser(2000)),
      oc(ocBill(2001, 7, 0)),
      { type: 'assistant', data: '{bad' },
    ],
    [[oc(ocBill(1500, 100, 1, sonnet))]],
  )
  expect([p.agentSession, p.cwd, p.turns.map((t) => [t.turn, t.ts])]).toEqual([
    'ses_1',
    '/r/duck',
    [
      [1, 1000],
      [2, 2000],
    ],
  ])
  expect(p.turns[0]!.usage).toEqual([
    { model: 'openrouter/x', costUsd: 0.30000000000000004, tokens: { in: 15, out: 4, cacheRead: 0, cacheWrite: 0 } },
    { model: 'anthropic/sonnet', costUsd: 1.3, tokens: { in: 101, out: 4, cacheRead: 0, cacheWrite: 0 } },
  ])
  expect(p.turns[1]!.usage).toEqual([
    { model: 'openrouter/x', costUsd: 0, tokens: { in: 7, out: 2, cacheRead: 0, cacheWrite: 0 } },
  ])
})

test('pb: varints past 32 bits, nested messages, fixed fields skipped', () => {
  const m = pb(
    new Uint8Array([
      ...enc([
        [1, 2 ** 40],
        [2, enc([[1, 'x']])],
      ]),
      0x1d,
      1,
      2,
      3,
      4,
      0x21,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
      ...enc([[5, 9]]),
    ]),
  )
  expect([
    m.get(1),
    new TextDecoder().decode(pb(m.get(2)![0] as Uint8Array).get(1)![0] as Uint8Array),
    m.get(5),
    m.has(3),
    m.has(4),
  ]).toEqual([[2 ** 40], 'x', [9], false, false])
})

test('agy: a turn per user_input step at its time, each generation to the turn of the step it followed, cwd from the trajectory', () => {
  const traj = enc([[1, enc([[1, 'file:///r/my%20duck']])]])
  const p = parseAgy('conv', {
    trajectory: traj,
    steps: [
      { idx: 0, step_type: 14, metadata: stepAt(1_793_000_000_123) },
      { idx: 1, step_type: 15, metadata: stepAt(1_793_000_001_000) },
      { idx: 2, step_type: 14, metadata: stepAt(1_793_000_009_000) },
      { idx: 3, step_type: 15, metadata: null },
    ],
    gens: [
      gen(0, 'claude-sonnet-5-5-low', 100, 10, 50),
      gen(1, 'claude-sonnet-5-5-low', 20, 2, 5),
      gen(2, 'gemini-4-argon', 7, 1, 0),
      gen(3, 'gemini-4-argon', 0, 0, 0),
    ],
  })
  expect([p.agentSession, p.cwd, p.turns.map((t) => [t.turn, t.ts])]).toEqual([
    'conv',
    '/r/my duck',
    [
      [1, 1_793_000_000_123],
      [2, 1_793_000_009_000],
    ],
  ])
  expect(p.turns.map((t) => t.usage)).toEqual([
    [{ model: 'claude-sonnet-5-5-low', tokens: { in: 120, out: 12, cacheRead: 55, cacheWrite: 0 } }],
    [{ model: 'gemini-4-argon', tokens: { in: 7, out: 1, cacheRead: 0, cacheWrite: 0 } }],
  ])
})

// The price of a turn's usage.
const t = (i: number, o: number, r = 0, w = 0) => ({ in: i, out: o, cacheRead: r, cacheWrite: w })

// The rate card where a turn's price reaches the human: one row a rate, dollars for the tokens given.
const long1h = () => {
  const by = new Map<string, TurnUsage>()
  addRequest(by, 'claude-haiku-5-5', t(0, 0, 0, 200_000), { cache1h: 200_000 }) // over 100K: the long tier
  const u = by.get('claude-haiku-5-5')!
  expect(u.long1h).toBe(200_000)
  return priceOf('claude-haiku-5-5', u.tokens, u.long, u)
}
test.each<[string, () => number | null, number]>([
  ['Sonnet 5.5 input, per million', () => priceOf('claude-sonnet-5-5', t(1_000_000, 0)), 2],
  ['Sonnet 5.5 cache reads 0.05× input', () => priceOf('claude-sonnet-5-5', t(0, 0, 2_000_000, 0)), 0.2],
  ['Sonnet 5.5 5-minute cache writes $2.50', () => priceOf('claude-sonnet-5-5', t(0, 0, 0, 2_000_000)), 5],
  ['gpt-6.1 cache read and write', () => priceOf('gpt-6.1-sol', t(0, 0, 1_000_000, 1_000_000)), 0.1 + 2.5],
  ['Opus 5.5 5-minute writes $5 (1.25× input)', () => priceOf('claude-opus-5-5', t(0, 0, 0, 1_000_000)), 5],
  [
    'Opus 5.5 1-hour writes $8 (2× input)',
    () => priceOf('claude-opus-5-5', t(0, 0, 0, 1_000_000), undefined, { cache1h: 1_000_000 }),
    8,
  ],
  ['a claude web search adds $0.01', () => priceOf('claude-opus-5-5', t(0, 0), undefined, { webSearches: 3 }), 0.03],
  ["a long request's 1-hour writes pay the long tier's 2× input ($0.50)", long1h, 0.2],
])('price: %s', (_, price, usd) => expect(price()!).toBeCloseTo(usd, 10))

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
