import { expect, test } from 'bun:test'

import { mapClaudeMessage } from './claude.ts'
import { codexTurnTokens } from './codex.ts'
import { mapOpencodeEvent, newState } from './opencode.ts'
import { claudeAcc } from './turn-usage.ts'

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
