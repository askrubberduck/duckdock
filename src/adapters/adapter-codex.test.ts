// The codex adapter: the app-server's notifications as duckdock's events, its turns, approvals, questions, diffs and todos.
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { stepOf } from '../client/chat/steps.ts'
import { cleanup, temp } from '../hostd/hostd-harness.ts'
import { decide } from '../lib/rules.ts'
import type { AdapterEvent, AdapterStart, SessionEvent } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { approvalOf, decisionReply, neverKey } from './codex-approvals.ts'
import { mapCodexNotification } from './codex-events.ts'
import { codexTitle } from './codex-title.ts'
import {
  codex,
  codexInput,
  codexReview,
  codexPolicy,
  codexUsage,
  fork as codexFork,
  listCommands as listCodexCommands,
  listModels as listCodexModels,
  listUsage as codexListUsage,
  nextTurn,
} from './codex.ts'
import { schemaQuestions } from './questions.ts'
import { lines } from './recorded-edits.ts'

afterEach(cleanup)

const fixture = (name: string) => Bun.file(join(import.meta.dir, 'fixtures', name)).json()

// Runs the fake CLI in place of any Bun.spawn while f runs.
async function withFake<T>(script: string, f: () => Promise<T>) {
  const spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) =>
    spawn(argv[0] === 'sh' ? argv : [process.execPath, join(import.meta.dir, 'fixtures', script)], o)) as any) // sh: runFile
  try {
    return await f()
  } finally {
    fake.mockRestore()
  }
}

// codex() against fixtures/fake-codex.ts; env reaches the fake (FAKE_CODEX_*).
async function fakeCodex(o: Partial<AdapterStart>, env: Record<string, string> = {}) {
  const spawn = Bun.spawn
  const spy = spyOn(Bun, 'spawn').mockImplementation(((_: string[], x: any) =>
    spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-codex.ts')], x)) as any)
  const log: AdapterEvent[] = []
  const { promise: done, resolve } = Promise.withResolvers<void>()
  try {
    const a = await codex({
      cwd: tmpdir(),
      permission: 'bypass',
      env,
      emit: (e) => (log.push(e), e.type === 'turn_complete' && resolve()),
      beforeTool: async () => {},
      ...o,
    })
    return { a, log, done }
  } finally {
    spy.mockRestore()
  }
}

const rows = (es: AdapterEvent[]) => {
  const calls = es.filter((e) => e.type === 'tool_call') as Extract<SessionEvent, { type: 'tool_call' }>[]
  return calls.map((c) => {
    const r = es.find((e) => e.type === 'tool_result' && e.id === c.id) as
      | Extract<SessionEvent, { type: 'tool_result' }>
      | undefined
    const s = stepOf(c, r)
    return [s.kind, s.title, s.preview, s.change ? `+${s.change.add} -${s.change.del}` : '']
  })
}

const fixturePath = (n: string) => join(import.meta.dir, 'fixtures', n)

const jsonl = async (f: string): Promise<any[]> =>
  (await Bun.file(f).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

// The foreign form elicitation of codex-question.jsonl (constructed: no MCP server at hand asked one).
const form = (await jsonl(fixturePath('codex-question.jsonl'))).find((m) => m.id === 'q2').params

// codex() against fixtures/fake-codex.ts replaying codex-question.jsonl: the requestUserInput codex 0.166 sent in plan
// mode, recorded live (ids renamed), then a foreign form elicitation. The fake replays it all at once.
async function codexAsks(o: Partial<AdapterStart>) {
  const log = join(await temp(), 'log')
  const spawn = Bun.spawn
  const spy = spyOn(Bun, 'spawn').mockImplementation(((_: string[], x: any) =>
    spawn([process.execPath, fixturePath('fake-codex.ts')], x)) as any)
  const events: AdapterEvent[] = []
  try {
    const a = await codex({
      cwd: tmpdir(),
      permission: 'bypass',
      env: { FAKE_CODEX_TURN: 'codex-question.jsonl', FAKE_CODEX_LOG: log },
      emit: (e) => events.push(e),
      beforeTool: async () => {},
      ...o,
    })
    void a.send('hi')
    const qs = await until(() => {
      const q = events.filter((e) => e.type === 'question')
      return q.length === 2 && q
    })
    const replies = async () => (await jsonl(log)).filter((m) => m.id === 'q1' || m.id === 'q2')
    return { a, qs: qs as Extract<AdapterEvent, { type: 'question' }>[], replies }
  } finally {
    spy.mockRestore()
  }
}

test('codex notifications -> events', async () => {
  const started = new Set<string>()
  const events = (await lines('codex-turn.jsonl'))
    .filter((m) => m.id === undefined)
    .flatMap((m) => mapCodexNotification(m.method, m.params, started))
  expect(events).toEqual([
    { type: 'tool_call', id: 'call_1', name: 'Bash', input: { command: "/bin/zsh -lc 'touch a.txt'" }, kind: 'shell' },
    { type: 'tool_result', id: 'call_1', output: '', isError: false },
    { type: 'tool_call', id: 'call_2', name: 'Bash', input: { command: 'false' }, kind: 'shell' },
    { type: 'tool_result', id: 'call_2', output: 'Exit code 1\nnope\n', isError: true }, // a failed command says its exit code first
    {
      type: 'tool_call',
      id: 'call_3',
      name: 'Edit',
      input: { changes: [{ path: '/tmp/x/b.txt', kind: { type: 'add' } }] },
      kind: 'edit',
      locations: [{ path: '/tmp/x/b.txt' }],
    },
    {
      type: 'tool_result',
      id: 'call_3',
      output: '/tmp/x/b.txt',
      diff: [{ path: '/tmp/x/b.txt', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['++hello'] }] }],
      isError: false,
    }, // an added file's content as its hunk
    { type: 'assistant_text', text: 'done' },
    { type: 'turn_complete' },
    { type: 'usage_limit', message: 'codex: rate limited', resetAt: null },
    { type: 'turn_complete' },
  ])
})

test("codex context: the last response's tokens against model_context_window", () => {
  const b = (totalTokens: number) => ({
    totalTokens,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 1_500,
  })
  const n = (w: number | null) => ({
    threadId: 'th-1',
    turnId: 'tu-1',
    tokenUsage: { total: b(900_000), last: b(41_500), modelContextWindow: w },
  })
  expect(mapCodexNotification('thread/tokenUsage/updated', n(258_400))).toEqual([
    { type: 'context', used: 40_000, window: 258_400 },
  ])
  expect(mapCodexNotification('thread/tokenUsage/updated', n(null))).toEqual([])
})

test('codex takes the start checkpoint before the turn, so it precedes every tool', async () => {
  const spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-codex.ts')], o)) as any)
  const log: string[] = []
  const { promise: done, resolve } = Promise.withResolvers<void>()
  try {
    const a = await codex({
      cwd: tmpdir(),
      permission: 'bypass',
      emit: (e: AdapterEvent) => (log.push(e.type), e.type === 'turn_complete' && resolve()),
      beforeTool: async () => (await Bun.sleep(50), void log.push('checkpoint')),
    })
    void a.send('hi')
    await done
    await a.stop()
  } finally {
    fake.mockRestore()
  }
  expect(log.filter((t) => t !== 'turn_started').slice(0, 3)).toEqual(['checkpoint', 'tool_call', 'tool_result'])
})

test("codex: a running command's output delta is its call's output", () => {
  const delta = (x: string) =>
    mapCodexNotification('item/commandExecution/outputDelta', { threadId: 'th-1', turnId: 'u', itemId: 'c1', delta: x })
  expect(delta('PASS a.test\n')).toEqual([{ type: 'output', id: 'c1', chunk: 'PASS a.test\n' }])
  expect(delta('')).toEqual([])
})

// Shapes from `codex app-server generate-json-schema` (0.171.0).
test("codex: a compaction is a notice as it starts; sleep and a dynamic tool are calls; an MCP call's progress is its output; a terminal's poll makes no row", () => {
  const started = new Set<string>()
  const note = (method: string, params: object) =>
    mapCodexNotification(method, { threadId: 'th-1', ...params }, started)
  const compaction = { item: { type: 'contextCompaction', id: 'k1' } }
  expect(note('item/started', compaction)).toEqual([{ type: 'notice', kind: 'compact', text: '' }])
  expect(note('item/completed', compaction)).toEqual([]) // said once
  expect(note('item/completed', { item: { type: 'sleep', id: 's1', durationMs: 30000 } })).toEqual([
    { type: 'tool_call', id: 's1', name: 'Sleep', input: { durationMs: 30000 }, kind: 'tool' },
    { type: 'tool_result', id: 's1', output: '', isError: false },
  ])
  const dyn = { type: 'dynamicToolCall', id: 'd1', namespace: 'app', tool: 'lookup', arguments: { q: 'x' } }
  expect(note('item/started', { item: { ...dyn, status: 'inProgress', contentItems: null, success: null } })).toEqual([
    { type: 'tool_call', id: 'd1', name: 'app.lookup', input: { q: 'x' }, kind: 'tool' },
  ])
  const content = [
    { type: 'inputText', text: 'found' },
    { type: 'inputImage', imageUrl: 'data:' },
  ]
  expect(
    note('item/completed', { item: { ...dyn, status: 'completed', contentItems: content, success: false } }),
  ).toEqual([{ type: 'tool_result', id: 'd1', output: 'found', isError: true }])
  expect(note('item/mcpToolCall/progress', { turnId: 'u', itemId: 'm1', message: 'indexing 3/9' })).toEqual([
    { type: 'output', id: 'm1', chunk: 'indexing 3/9\n' },
  ])
  // the break: the row of duckdock's own tool finds no line of its text, so no site to open
  const own = { type: 'mcpToolCall', id: 'm2', server: 'duckdock', tool: 'box_run', arguments: {}, status: 'completed' }
  const result = { content: [{ type: 'text', text: 'Exit code 0\nout' }], structuredContent: null }
  expect(note('item/completed', { item: { ...own, result } }).at(-1)).toMatchObject({ output: 'Exit code 0\nout' })
  const poll = { type: 'commandExecution', id: 'p1', command: '', commandActions: [], cwd: '/x', status: 'completed' }
  expect(note('item/completed', { item: { ...poll, processId: '7', source: 'unifiedExecInteraction' } })).toEqual([])
})

test('codex: a terminal it polls, or its turn leaves running, is a background task till it exits, its result then', async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: 'codex-bg.jsonl' })
  void a.send('hi')
  await done
  await until(() => log.filter((e) => e.type === 'tool_result').length === 2)
  await a.stop()
  const dev = "/bin/zsh -lc 'bun dev'",
    tail = "/bin/zsh -lc 'tail -f log'"
  expect(log).toEqual([
    { type: 'turn_started' },
    { type: 'tool_call', id: 'call_d', name: 'Bash', input: { command: dev }, kind: 'shell' },
    { type: 'output', id: 'call_d', chunk: 'listening on :3000\n' },
    expect.objectContaining({ type: 'task', task: expect.objectContaining({ id: 'call_d', status: 'running' }) }), // its poll
    { type: 'tool_call', id: 'call_e', name: 'Bash', input: { command: tail }, kind: 'shell' },
    { type: 'assistant_text', text: 'the server runs' },
    expect.objectContaining({ type: 'task', task: expect.objectContaining({ id: 'call_e', status: 'running' }) }), // its turn's end
    { type: 'turn_complete', native: { resume: 'th-1', at: 'tu-1' } },
    { type: 'output', id: 'call_d', chunk: 'GET / 200\n' },
    expect.objectContaining({ type: 'task', task: expect.objectContaining({ id: 'call_d', status: 'completed' }) }),
    { type: 'tool_result', id: 'call_d', output: 'listening on :3000\nGET / 200\n', isError: false }, // no second call
    expect.objectContaining({ type: 'task', task: expect.objectContaining({ id: 'call_e', status: 'failed' }) }),
    { type: 'tool_result', id: 'call_e', output: 'Exit code 143\n', isError: true },
  ])
  expect(log[3]).toMatchObject({
    task: { kind: 'bash', description: 'bun dev', command: dev, tool: 'call_d', startedAt: expect.any(Number) },
  }) // its description the line its shell runs, its command whole
})

// codex 0.172 resolves a request itself (serverRequest/resolved: a non-blocking question, an ask its turn dropped): its
// ask closes and gets no reply. One codex resolves at once (a3) gets none either, whether duckdock asked it yet or not.
// One duckdock answers is replied to as ever.
test('codex: a request codex resolved closes its ask, unanswered', async () => {
  const file = join(await temp(), 'log')
  const { a, log, done } = await fakeCodex(
    { permission: 'ask' },
    { FAKE_CODEX_TURN: 'codex-withdrawn.jsonl', FAKE_CODEX_LOG: file },
  )
  void a.send('hi')
  await done
  const c = log.filter((e) => 'id' in e && e.id === 'call_c').map((e) => e.type) // read before codex resolved it or not
  expect(c.length ? c : ['approval_request', 'ask_closed']).toEqual(['approval_request', 'ask_closed'])
  expect(
    log
      .filter((e) => e.type !== 'turn_started' && e.type !== 'turn_complete' && !('id' in e && e.id === 'call_c'))
      .map((e) => [e.type, 'id' in e && e.id]),
  ).toEqual([
    ['approval_request', 'call_a'],
    ['question', 'call_q'],
    ['approval_request', 'call_b'],
    ['ask_closed', 'call_q'],
    ['ask_closed', 'call_a'],
  ])
  a.approve('call_b', 'allow')
  await until(async () => (await jsonl(file)).some((m) => m.id === 'a2'))
  expect((await jsonl(file)).filter((m) => ['a1', 'q1', 'a2', 'a3'].includes(m.id))).toEqual([
    { id: 'a2', result: { decision: 'accept' } },
  ])
  await a.stop()
})

// codex 0.171 kills no terminal on an interrupt (unified exec outlives the turn): the interrupted turn leaves it a task,
// and thread/backgroundTerminals/terminate stops it, its item/completed then ending the task as stopped.
test('codex: stopTask kills a background terminal; its end reads stopped', async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: 'codex-bg-run.jsonl' })
  void a.send('hi')
  await done
  expect(log).toContainEqual(
    expect.objectContaining({ type: 'task', task: expect.objectContaining({ id: 'call_s', status: 'running' }) }),
  )
  await a.stopTask!('call_s')
  await until(() => log.some((e) => e.type === 'tool_result'))
  await expect(a.stopTask!('call_s')).rejects.toThrow('no running task')
  await a.stop()
  expect(log.slice(-2)).toEqual([
    expect.objectContaining({ type: 'task', task: expect.objectContaining({ id: 'call_s', status: 'stopped' }) }),
    { type: 'tool_result', id: 'call_s', output: 'Exit code 143\n', isError: true },
  ])
})

// The main thread's close takes its terminals with it, and codex says nothing more of them: their tasks end there.
test("codex: the thread's close ends its background terminals' tasks", async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: 'codex-bg-close.jsonl' })
  void a.send('hi')
  await done
  await until(() => log.at(-1)?.type === 'task')
  await a.stop()
  expect(log.at(-1)).toMatchObject({
    type: 'task',
    task: { id: 'call_s', status: 'stopped', endedAt: expect.any(Number) },
  })
})

test('codex: a retry, a warning and a moved turn are notices; a final error waits for its turn', () => {
  const err = (willRetry: boolean, message: string) =>
    mapCodexNotification('error', {
      threadId: 'th-1',
      turnId: 'tu-1',
      willRetry,
      error: { message, additionalDetails: 'stream disconnected before completion' },
    })
  expect(err(true, 'Reconnecting... 3/5')).toEqual([
    { type: 'notice', kind: 'retry', text: 'stream disconnected before completion', n: 3, of: 5 },
  ])
  expect(err(true, 'Reconnecting... waiting for network')).toEqual([
    { type: 'notice', kind: 'retry', text: 'stream disconnected before completion' },
  ])
  expect(err(false, 'boom')).toEqual([]) // turn/completed brings it
  expect(mapCodexNotification('error', { willRetry: true, error: { message: 'Reconnecting... 2/5' } })).toEqual([
    { type: 'notice', kind: 'retry', text: '', n: 2, of: 5 },
  ]) // the count alone: not said twice
  expect(mapCodexNotification('configWarning', { summary: 'old key', details: 'use x', path: 'config.toml' })).toEqual([
    { type: 'notice', kind: 'warning', text: 'config.toml: old key (use x)' },
  ])
  expect(mapCodexNotification('deprecationNotice', { summary: 'old flag' })).toEqual([
    { type: 'notice', kind: 'warning', text: 'old flag' },
  ])
  // GuardianWarningNotification (codex 0.171 schema)
  expect(mapCodexNotification('guardianWarning', { threadId: 't', message: 'risky' })).toEqual([
    { type: 'notice', kind: 'warning', text: 'risky' },
  ])
  expect(mapCodexNotification('warning', { message: 'slow' })).toEqual([
    { type: 'notice', kind: 'warning', text: 'slow' },
  ])
  expect(
    mapCodexNotification('model/rerouted', {
      threadId: 'th-1',
      turnId: 'tu-1',
      fromModel: 'gpt-6.1-sol',
      toModel: 'gpt-6-luna',
      reason: 'highRiskCyberActivity',
    }),
  ).toEqual([{ type: 'notice', kind: 'reroute', model: 'gpt-6-luna', text: 'highRiskCyberActivity' }])
})

test("codex: the agent's text, plan and reasoning as they come are deltas; a reasoning summary's next part starts a paragraph; a summarised item's raw text stays out", () => {
  const started = new Set<string>()
  const d = (method: string, params: object) =>
    mapCodexNotification(method, { threadId: 'th-1', turnId: 'tu-1', ...params }, started)
  expect(d('item/agentMessage/delta', { itemId: 'm1', delta: 'Hel' })).toEqual([
    { type: 'delta', kind: 'text', id: 'm1', chunk: 'Hel' },
  ])
  expect(d('item/plan/delta', { itemId: 'p1', delta: '1. Read' })).toEqual([
    { type: 'delta', kind: 'text', id: 'p1', chunk: '1. Read' },
  ])
  expect(d('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: 'Look', summaryIndex: 0 })).toEqual([
    { type: 'delta', kind: 'thinking', id: 'r1:s', chunk: 'Look' },
  ])
  expect(
    [1, 1].map((i) => d('item/reasoning/summaryTextDelta', { itemId: 'r1', delta: 'Then', summaryIndex: i })[0]),
  ).toMatchObject([{ chunk: '\n\nThen' }, { chunk: 'Then' }])
  expect(d('item/reasoning/textDelta', { itemId: 'r1', delta: 'raw', contentIndex: 0 })).toEqual([]) // r1 has a summary
  expect(d('item/reasoning/textDelta', { itemId: 'r2', delta: 'raw', contentIndex: 0 })).toEqual([
    { type: 'delta', kind: 'thinking', id: 'r2:c', chunk: 'raw' },
  ])
  expect(d('item/reasoning/summaryTextDelta', { itemId: 'r3', delta: '', summaryIndex: 1 })).toEqual([]) // empty: nothing
  expect(d('item/reasoning/summaryTextDelta', { itemId: 'r3', delta: 'x', summaryIndex: 1 })[0]).toMatchObject({
    chunk: '\n\nx',
  })
})

test("codex: a thread name (thread/name/set by a client) is the session's title", () => {
  expect(mapCodexNotification('thread/name/updated', { threadId: 'th-1', threadName: 'Fix the tests' })).toEqual([
    { type: 'title', title: 'Fix the tests' },
  ])
  expect(mapCodexNotification('thread/name/updated', { threadId: 'th-1' })).toEqual([])
})

test('codex approvals', async () => {
  const req = (await lines('codex-turn.jsonl')).find((m) => m.id !== undefined && m.method)
  expect(approvalOf(req.method, req.params)).toEqual({
    id: 'call_1',
    tool: 'Bash',
    input: { command: "/bin/zsh -lc 'touch a.txt'", cwd: '/tmp/x', reason: undefined },
    always: "this exact command for the rest of this chat's agent session",
  })
  expect(approvalOf('item/tool/call', {})).toBeNull()
  expect(decisionReply('always')).toEqual({ decision: 'acceptForSession' })
  expect(decisionReply('deny')).toEqual({ decision: 'decline' })
  // "Deny and stop": cancel, which ends codex's turn; an elicitation's own cancel; a request codex takes no cancel for
  // (availableDecisions) declines, and hostd interrupts the turn
  expect(decisionReply('deny', {}, true)).toEqual({ decision: 'cancel' })
  expect(decisionReply('deny', { mcp: true }, true)).toEqual({ action: 'cancel', content: null, _meta: null })
  expect(decisionReply('deny', { noCancel: true }, true)).toEqual({ decision: 'decline' })
  expect(decisionReply('allow', {}, true)).toEqual({ decision: 'accept' })
  // availableDecisions (experimental API) without acceptForSession: no always, so no "Always" and no "Never" offered
  const only = { ...req.params, availableDecisions: ['accept', 'decline'] }
  expect(approvalOf(req.method, only)).toEqual({
    id: 'call_1',
    tool: 'Bash',
    input: { command: "/bin/zsh -lc 'touch a.txt'", cwd: '/tmp/x', reason: undefined },
    noCancel: true,
  })
  expect(
    approvalOf(req.method, {
      ...req.params,
      availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel', { acceptWithExecpolicyAmendment: {} }],
    }),
  ).toHaveProperty('always')
})

test('codex model/list is paged to the end and mapped', async () => {
  const { models: ms } = await withFake('fake-codex.ts', () => listCodexModels({ cwd: tmpdir() }))
  expect(ms.map((m) => m.id)).toEqual([
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
  ])
  expect(ms[0]).toEqual({
    id: 'gpt-6.1-sol',
    name: 'Sol 6.1',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultEffort: 'medium',
    isDefault: true,
    fast: 'priority',
  })
  expect(ms.map((m) => m.name)).toEqual(['Sol 6.1', 'Astra 6', 'Sol 6', 'Luna 6', 'Sol 5.6', 'Terra 5.6', 'Luna 5.6'])
  expect(ms[1]).toMatchObject({ defaultEffort: 'low' })
  expect(ms.filter((m) => m.isDefault)).toHaveLength(1)
})

test('codex configure overrides the next turn/start; a default comes from the catalog', async () => {
  const run = (c: { model?: string; effort?: string }) =>
    withFake('fake-codex.ts', async () => {
      const { promise, resolve } = Promise.withResolvers<AdapterEvent>()
      const a = await codex({
        cwd: tmpdir(),
        permission: 'bypass',
        emit: (e) => e.type === 'turn_complete' && resolve(e),
        beforeTool: async () => {},
      })
      await a.configure!(c)
      void a.send('hi')
      const e = await promise
      await a.stop()
      return e
    })
  const native = { resume: 'th-1', at: 'tu-1' } // the thread and its turn
  expect(await run({ model: 'gpt-6-luna', effort: 'low' })).toEqual({
    type: 'turn_complete',
    model: 'gpt-6-luna',
    native,
  })
  expect(await run({})).toEqual({ type: 'turn_complete', model: 'gpt-6.1-sol', native })
})

test("codex nextTurn: catalog defaults; fast off sends the model's default tier, not a leftover", async () => {
  const ms = ((await fixture('codex-models.json')) as { data: any[] }[]).flatMap((p) => p.data)
  expect(nextTurn(ms, {})).toEqual({ model: 'gpt-6.1-sol', effort: 'medium', serviceTier: null })
  expect(nextTurn(ms, { model: 'gpt-6-luna', effort: 'low', fast: true })).toEqual({
    model: 'gpt-6-luna',
    effort: 'low',
    serviceTier: 'priority',
  })
  const tiered = ms.map((m) => ({
    ...m,
    defaultServiceTier: 'flex',
    serviceTiers: [{ id: 'flex' }, { id: 'priority' }],
  }))
  expect(nextTurn(tiered, { model: 'gpt-6-luna' }).serviceTier).toBe('flex')
  expect(nextTurn(tiered, { model: 'gpt-6-luna', fast: true }).serviceTier).toBe('priority')
  expect(nextTurn(ms, { model: 'unlisted', fast: true }).serviceTier).toBeNull()
})

// config/read's answer as codex 0.172 gives it (app-server generate-ts ConfigReadResponse: config, origins, layers),
// each forced_login_method and forced_chatgpt_workspace_id: the sign-in ways the agents page offers.
test('codex login policy: config/read forced_login_method and workspace ids', () => {
  const answer = (c: object) => ({
    config: { model: 'gpt-5.5', approval_policy: 'on-request', sandbox_mode: 'workspace-write', mcp_servers: {}, ...c },
    origins: { model: { name: { type: 'user', file: '/home/me/.codex/config.toml' }, version: 'sha256:1' } },
    layers: null,
  })
  const none = { forced_login_method: null, forced_chatgpt_workspace_id: null }
  expect(
    [
      none,
      { ...none, forced_login_method: 'chatgpt' },
      { ...none, forced_login_method: 'api' },
      { forced_login_method: 'chatgpt', forced_chatgpt_workspace_id: 'ws-1' },
      { forced_login_method: null, forced_chatgpt_workspace_id: ['ws-1', 'ws-2'] },
      { forced_login_method: 'api', forced_chatgpt_workspace_id: 'ws-1' },
      {},
    ].map((c) => codexPolicy(answer(c))),
  ).toEqual([
    null,
    { only: 'login' },
    { only: 'key' },
    { only: 'login', workspaces: ['ws-1'] },
    { workspaces: ['ws-1', 'ws-2'] },
    { only: 'key' },
    null,
  ])
  expect(() => codexPolicy(answer({ forced_login_method: 'sso' }))).toThrow(
    'codex config/read.config.forced_login_method must be',
  )
})

test('codex usage: account/read then account/rateLimits/read; sparse live updates', async () => {
  const u = await withFake('fake-codex.ts', () => codexListUsage({ cwd: tmpdir() }))
  expect(u).toEqual({
    account: { kind: 'subscription', plan: 'team', email: 'me@example.com' },
    windows: [
      { label: '5h', usedPercent: 100, resetsAt: 1791999147000 },
      { label: 'week', usedPercent: 56, resetsAt: 1792479072000 },
    ],
    credits: { balance: '0', unlimited: false, source: 'codex' },
  })
  expect(codexUsage({ account: { type: 'apiKey' } }, null)).toEqual({ account: { kind: 'apiKey' }, windows: [] })
  expect(codexUsage({ account: null }, null)).toEqual({ windows: [], error: 'not signed in' })
  const sparse = {
    limitId: 'codex',
    limitName: null,
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 10 },
    secondary: null,
    credits: null,
  }
  expect(mapCodexNotification('account/rateLimits/updated', { rateLimits: sparse })).toEqual([
    { type: 'usage', windows: [{ label: '5h', usedPercent: 12, resetsAt: 10000 }] },
  ])
  expect(mapCodexNotification('account/rateLimits/updated', { rateLimits: { ...sparse, primary: null } })).toEqual([])
})

// A gateway's account (not chatgpt) reads its spend control: a cap is the month's window, no cap the credits' text.
test("codex usage: a gateway's month spend against its cap, without one, and at it", async () => {
  const fx = await fixture('codex-rate-limits.json')
  const limits = (individualLimit: object, spendControlReached = false) => ({
    ...fx,
    rateLimits: {
      ...fx.rateLimits,
      primary: null,
      secondary: null,
      credits: null,
      individualLimit,
      spendControlReached,
    },
  })
  const read = (l: object) =>
    withFake('fake-codex.ts', () =>
      codexListUsage({
        cwd: tmpdir(),
        env: { FAKE_CODEX_ACCOUNT: JSON.stringify({ account: { type: 'gcp' } }), FAKE_CODEX_LIMITS: JSON.stringify(l) },
      }),
    )
  const month = { unit: 'usd', limit: '200', used: '50', remainingPercent: 75, resetsAt: 1794000000 }
  expect(await read(limits(month))).toEqual({
    account: { kind: 'other' },
    windows: [{ label: 'month', usedPercent: 25, resetsAt: 1794000000000 }],
  })
  expect(await read(limits({ ...month, used: '200' }, true))).toMatchObject({
    windows: [{ label: 'month', usedPercent: 100, status: 'rejected' }],
  })
  expect(await read(limits({ ...month, limit: 'unlimited', remainingPercent: 100 }))).toEqual({
    account: { kind: 'other' },
    windows: [],
    credits: { used: 50, limit: null, currency: 'USD', source: 'codex' },
  })
})

test("codex: a rerouted turn bills each model its own requests; the thread's model stays", async () => {
  const { a, log, done } = await fakeCodex(
    {},
    { FAKE_CODEX_TURN: 'codex-reroute.jsonl', FAKE_CODEX_MODEL: 'gpt-6.1-sol' },
  )
  try {
    void a.send('hi')
    await done
    expect(log.find((e) => e.type === 'turn_complete')).toMatchObject({
      model: 'gpt-6.1-sol',
      usage: [
        { model: 'gpt-6.1-sol', tokens: { in: 20, out: 10, cacheRead: 0, cacheWrite: 0 } },
        { model: 'gpt-6-luna', tokens: { in: 5, out: 5, cacheRead: 0, cacheWrite: 0 } },
      ],
    })
  } finally {
    await a.stop()
  }
})

test('codex slash commands: /review, then the enabled skills; an untrusted project lists none of its own', async () => {
  const names = async (untrusted?: boolean) =>
    (await withFake('fake-codex.ts', () => listCodexCommands({ cwd: tmpdir(), untrusted }))).map((c) => c.name)
  expect(await names()).toEqual(['review', 'fix-it', 'deploy'])
  expect(await names(true)).toEqual(['review', 'fix-it'])
})

// The next-message suggestion: a thread/sample after a completed turn, its tokens on the next turn's usage.
test('codex suggests the next message after a completed turn; the next turn bills its tokens', async () => {
  const file = join(await temp(), 'log')
  const { a, log } = await fakeCodex(
    { suggest: () => true },
    { FAKE_CODEX_TURN: 'codex-plan.jsonl', FAKE_CODEX_MODEL: 'gpt-6.1-sol', FAKE_CODEX_LOG: file },
  )
  try {
    await a.send('hi')
    expect(await until(() => log.find((e) => e.type === 'suggestion'))).toEqual({
      type: 'suggestion',
      text: 'Run the tests',
    })
    expect((await jsonl(file)).find((m) => m.method === 'thread/sample').params).toEqual({
      threadId: 'th-1',
      expectedTurnId: 'tu-1',
      prompt: expect.stringContaining('most likely next message'),
      stream: false,
      effort: 'low',
    })
    await a.send('hang')
    await until(() => log.filter((e) => e.type === 'turn_started').length === 2)
    await a.interrupt()
    await until(() => log.filter((e) => e.type === 'turn_complete').length === 2)
    expect(log.filter((e) => e.type === 'turn_complete')[1]).toMatchObject({
      usage: [{ model: 'gpt-6.1-sol', tokens: { in: 20, out: 5, cacheRead: 80, cacheWrite: 0 } }],
    })
  } finally {
    await a.stop()
  }
})

test('codex: a send cancels a running sample; the switch off or plan mode makes none', async () => {
  const file = join(await temp(), 'log')
  const { a, log } = await fakeCodex(
    { suggest: () => true },
    { FAKE_CODEX_TURN: 'codex-plan.jsonl', FAKE_CODEX_LOG: file, FAKE_CODEX_SAMPLE_MS: '5000' },
  )
  try {
    await a.send('hi')
    await until(async () => (await jsonl(file)).some((m) => m.method === 'thread/sample'))
    await a.send('hang')
    await until(async () => (await jsonl(file)).some((m) => m.method === 'thread/sample/cancel'))
    await a.interrupt()
    await until(() => log.filter((e) => e.type === 'turn_complete').length === 2)
    expect(log.some((e) => e.type === 'suggestion')).toBe(false)
  } finally {
    await a.stop()
  }
  for (const o of [{ suggest: () => false }, { suggest: () => true, plan: true }]) {
    const f = join(await temp(), 'log')
    const { a, done } = await fakeCodex(o, { FAKE_CODEX_TURN: 'codex-plan.jsonl', FAKE_CODEX_LOG: f })
    try {
      await a.send('hi')
      await done
      await Bun.sleep(100)
      expect((await jsonl(f)).map((m) => m.method)).not.toContain('thread/sample')
    } finally {
      await a.stop()
    }
  }
})

// The switch to default for the work turn: conformance.test.ts, the plan row.
test('codex offers the main thread’s completed plan, not a sub-agent’s', async () => {
  const { a, log, done } = await fakeCodex({ plan: true }, { FAKE_CODEX_TURN: 'codex-plan.jsonl' })
  try {
    await a.send('make a plan')
    await done
    expect(log).toMatchObject([
      { type: 'turn_started' },
      { type: 'turn_complete', proposal: { id: 'plan-1', text: '1. Check the result.' } },
    ])
  } finally {
    await a.stop()
  }
})

test('codex shows the interrupted plan as text without offering approval', async () => {
  const { a, log, done } = await fakeCodex({ plan: true }, { FAKE_CODEX_TURN: 'codex-plan-interrupted.jsonl' })
  try {
    await a.send('make a plan')
    await done
    expect(log).toEqual([
      { type: 'turn_started' },
      { type: 'assistant_text', text: '1. Check the result.' },
      { type: 'turn_complete', native: { resume: 'th-1', at: 'tu-1' } },
    ])
  } finally {
    await a.stop()
  }
})

test("codex subagent check: the thread starts with its spawn_agent hook, trusted by codex's own hash; without the check, no hook", async () => {
  const dir = await temp()
  const hook = "/bin/duckdock hook '/h/c 1.json'"
  const run = async (o: Partial<AdapterStart>, log: string) => {
    const { a, log: evs } = await fakeCodex(o, { FAKE_CODEX_LOG: log })
    await a.stop()
    return { evs, starts: (await jsonl(log)).filter((m) => m.method === 'thread/start').map((m) => m.params) }
  }
  const on = await run({ subagent: { hook, check: async () => ({}) } }, join(dir, 'on'))
  const hooks = {
    PreToolUse: [{ matcher: '^(collaboration)?spawn_agent$', hooks: [{ type: 'command', command: hook }] }],
  }
  // first an ephemeral thread, the human's MCP servers off, whose hooks/list gives the hash
  expect(on.starts.map((p) => [p.ephemeral ?? false, p.config.hooks])).toEqual([
    [true, hooks],
    [false, { ...hooks, state: { '/<session-flags>/config.toml:pre_tool_use:0:0': { trusted_hash: 'sha256:fake' } } }],
  ])
  expect(on.starts[0].config['mcp_servers.external.enabled']).toBe(false)
  expect(on.evs.filter((e) => e.type === 'error')).toEqual([])
  const off = await run({}, join(dir, 'off'))
  expect(off.starts.map((p) => p.config?.hooks)).toEqual([undefined])
  // the human's deny rules: each call goes to the hook, in bypass too
  const all = await run({ denied: { hook, check: () => undefined, lines: [] } }, join(dir, 'all'))
  expect(all.starts[1].config.hooks.PreToolUse[0].matcher).toBe('.*')
  expect(all.evs.filter((e) => e.type === 'notice')).toEqual([])
  // in a sandbox no chat without it
  const bare = fakeCodex(
    { denied: { hook, check: () => undefined, lines: [] }, noShell: true },
    { FAKE_CODEX_NO_HOOKS: '1' },
  )
  expect(await bare.then(String, (e: Error) => e.message)).toContain('A chat in a sandbox needs it')
})

test('codex: two steers that the turn ends before both reach codex in order, in the turn the first starts', async () => {
  const file = join(await temp(), 'log')
  const { a } = await fakeCodex({}, { FAKE_CODEX_LOG: file, FAKE_CODEX_STEER_LATE: '2' })
  try {
    void a.send('hang')
    await Promise.all([a.send('A'), a.send('B')])
    const sent = (await jsonl(file)).filter((m) => m.method === 'turn/start' || m.method === 'turn/steer')
    expect(sent.map((m) => m.params.input[0].text)).toEqual(['hang', 'A', 'B', 'A', 'B'])
    expect(sent.slice(0, 4).map((m) => m.method)).toEqual(['turn/start', 'turn/steer', 'turn/steer', 'turn/start'])
  } finally {
    await a.stop()
  }
})

test('codex: /review starts a review; /skill sends the skill with the text', async () => {
  const dir = await temp()
  const { a, done } = await fakeCodex({ trusted: true }, { FAKE_CODEX_LOG: join(dir, 'log') })
  try {
    void a.send('/review main')
    await done
    void a.send('/fix-it now')
    await until(async () => (await Bun.file(join(dir, 'log')).text()).includes('"turn/start"'))
    const sent = await jsonl(join(dir, 'log'))
    expect(sent.find((m) => m.method === 'review/start').params).toEqual({
      threadId: 'th-1',
      target: { type: 'baseBranch', branch: 'main' },
    })
    expect(sent.find((m) => m.method === 'turn/start').params.input).toEqual([
      { type: 'text', text: '/fix-it now', text_elements: [] },
      { type: 'skill', name: 'fix-it', path: '/u/fix-it/SKILL.md' },
    ])
    expect(codexInput('/nope x', undefined, [])).toEqual([{ type: 'text', text: '/nope x', text_elements: [] }])
    // only /review itself, its argument after a space, starts one
    for (const t of ['/reviewer', 'please /review']) expect(codexReview(t, () => false)).toBeNull()
  } finally {
    await a.stop()
  }
})

test('codex: a request not of its shape is answered with an error, and is one in the chat', async () => {
  const dir = await temp()
  const { a, log, done } = await fakeCodex(
    { permission: 'ask' },
    { FAKE_CODEX_TURN: 'codex-bad-request.jsonl', FAKE_CODEX_LOG: join(dir, 'log') },
  )
  try {
    void a.send('one')
    await done
    const reply = await until(async () => (await jsonl(join(dir, 'log'))).find((r) => r.id === 'b1'))
    expect(reply).toEqual({
      id: 'b1',
      error: {
        code: -32602,
        message: 'duckdock: item/commandExecution/requestApproval.params.itemId must be a string',
      },
    })
    await until(() => log.find((e) => e.type === 'error'))
    expect(log.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', message: 'codex: item/commandExecution/requestApproval.params.itemId must be a string' },
    ])
  } finally {
    await a.stop()
  }
})

test('codex never: declined, and the same command asked again later is declined unasked', async () => {
  const dir = await temp()
  const { a, log } = await fakeCodex(
    { permission: 'ask' },
    { FAKE_CODEX_TURN: 'codex-never.jsonl', FAKE_CODEX_LOG: join(dir, 'log') },
  )
  const replies = async () => (await jsonl(join(dir, 'log'))).filter((r) => r.id === 'n1')
  try {
    void a.send('one')
    const ask = await until(() => log.find((e) => e.type === 'approval_request'))
    a.approve(ask.id, 'never')
    await until(async () => (await replies()).length === 1)
    void a.send('two') // the fixture asks for the same command again
    const got = await until(async () => {
      const r = await replies()
      return r.length === 2 && r
    })
    expect((got as { result: unknown }[]).map((r) => r.result)).toEqual([
      { decision: 'decline' },
      { decision: 'decline' },
    ])
    expect(log.filter((e) => e.type === 'approval_request')).toHaveLength(1)
  } finally {
    await a.stop()
  }
  expect(neverKey({ tool: 'Edit', input: { itemId: 'c' } })).toBeUndefined() // no files to match: asked again
  expect(neverKey({ tool: 'Edit', input: { changes: [{ path: 'b' }, { path: 'a' }] } })).toBe(
    neverKey({ tool: 'Edit', input: { changes: [{ path: 'a' }, { path: 'b' }] } }),
  )
  expect([decisionReply('never'), decisionReply('never', { mcp: true })]).toEqual([
    { decision: 'decline' },
    { action: 'decline', content: null, _meta: null },
  ])
})

test("codex: another server's form elicitation is a question, also in bypass; a url one is refused", async () => {
  const dir = await temp()
  const { a, log, done } = await fakeCodex(
    { permission: 'bypass' },
    { FAKE_CODEX_TURN: 'codex-elicit.jsonl', FAKE_CODEX_LOG: join(dir, 'log') },
  )
  void a.send('hi')
  await done
  const q = await until(() => log.find((e) => e.type === 'question'))
  expect(q).toEqual({
    type: 'question',
    id: expect.any(String),
    questions: schemaQuestions({}, 'Allow the user-owned MCP server to run tool "wipe"?'),
  })
  a.answer!(q.id, null)
  const replies = async () => (await jsonl(join(dir, 'log'))).filter((r) => r.id === 'e1' || r.id === 'e2')
  const got = await until(async () => {
    const r = await replies()
    return r.length === 2 && r
  })
  await a.stop()
  expect(got).toEqual([
    { id: 'e2', error: { code: -32601, message: 'duckdock: unsupported request mcpServer/elicitation/request' } },
    { id: 'e1', result: { action: 'decline', content: null, _meta: null } },
  ])
  expect(log.some((e) => e.type === 'approval_request')).toBe(false)
})

test("codex thread/resume keeps the chat's approval policy and sandbox", async () => {
  const dir = await temp()
  const { a } = await fakeCodex({ permission: 'ask', resume: 'th-1' }, { FAKE_CODEX_LOG: join(dir, 'log') })
  await a.stop()
  const reqs = await jsonl(join(dir, 'log'))
  expect(reqs.find((r) => r.method === 'thread/resume').params).toMatchObject({
    threadId: 'th-1',
    approvalPolicy: 'untrusted',
    approvalsReviewer: 'user',
    sandbox: 'workspace-write',
  })
})

test("codex: another thread's notifications are not ours, a bad line is an error, a tool shows when it starts", async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: 'codex-subagent.jsonl' })
  void a.send('hi')
  await done
  await Bun.sleep(100)
  await a.stop()
  expect(log.map((e) => e.type)).toEqual(['turn_started', 'tool_call', 'error', 'tool_result', 'turn_complete'])
})

test('codex: a spawned sub-agent is an Agent call with its steps under it, a background task while a turn of its runs, and stays so through more work', async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: 'codex-spawn.jsonl' })
  void a.send('hi')
  await done
  await a.stop()
  const tasks = log.filter((e) => e.type === 'task').map((e) => e.type === 'task' && e.task)
  expect(log.filter((e) => e.type !== 'task')).toEqual([
    { type: 'turn_started' },
    {
      type: 'tool_call',
      id: 'call_s',
      name: 'Agent',
      input: { description: 'Audit handlers\nin detail' },
      kind: 'agent',
    },
    { type: 'tool_call', id: 'call_g', name: 'Bash', input: { command: 'rg fetch' }, kind: 'shell', parent: 'call_s' },
    { type: 'tool_result', id: 'call_g', output: 'src/server.ts:2', isError: false, parent: 'call_s' },
    { type: 'delta', kind: 'text', id: 's1', chunk: 'two handlers', parent: 'call_s' }, // its answer as it is written
    { type: 'assistant_text', text: 'two handlers fetch', parent: 'call_s' },
    { type: 'progress', text: '', tokens: 1200, parent: 'call_s' }, // its thread's tokens, on its call
    { type: 'tool_result', id: 'call_s', output: 'two handlers fetch', isError: false },
    { type: 'tool_call', id: 'call_w', name: 'wait', input: { agents: ['th-sub'] }, kind: 'agent' },
    { type: 'tool_result', id: 'call_w', output: 'two handlers fetch', isError: false },
    { type: 'tool_call', id: 'call_f', name: 'sendInput', input: { agents: ['th-sub'] }, kind: 'agent' },
    { type: 'tool_result', id: 'call_f', output: 'running', isError: false },
    { type: 'assistant_text', text: 'tests pass', parent: 'call_s' }, // the follow-up, under the same call; its result came already
    { type: 'turn_complete', native: { resume: 'th-1', at: 'tu-1' } }, // nothing from it once its thread closed
  ])
  expect(tasks).toMatchObject([
    { id: 'th-sub', kind: 'agent', description: 'Audit handlers', tool: 'call_s', status: 'running' },
    { id: 'th-sub', name: 'Euclid', status: 'running' }, // its thread/started names it
    { id: 'th-sub', name: 'Euclid', status: 'completed', endedAt: expect.any(Number) },
    { id: 'th-sub', status: 'running' },
    { id: 'th-sub', status: 'completed' },
  ])
})

// codex 0.173 recorded: its spawn_agent sends subAgentActivity, which left the sub-agent out of the chat
test('codex: a sub-agent spawned as subAgentActivity is an Agent call with its steps, result and task', async () => {
  const { a, log, done } = await fakeCodex({}, { FAKE_CODEX_TURN: 'codex-spawn-activity.jsonl' })
  void a.send('hi')
  await done
  await a.stop()
  expect(log.filter((e) => e.type !== 'task')).toEqual([
    { type: 'turn_started' },
    {
      type: 'tool_call',
      id: 'call_s',
      name: 'Agent',
      input: { description: 'pwd', model: 'gpt-6.1-sol' },
      kind: 'agent',
    },
    { type: 'tool_call', id: 'call_w', name: 'wait', input: { agents: [] }, kind: 'agent' },
    {
      type: 'tool_call',
      id: 'call_g',
      name: 'Bash',
      input: { command: '/bin/zsh -lc pwd' },
      kind: 'shell',
      parent: 'call_s',
    },
    { type: 'tool_result', id: 'call_g', output: '/tmp/x\n', isError: false, parent: 'call_s' },
    { type: 'assistant_text', text: '/tmp/x', parent: 'call_s' },
    { type: 'tool_result', id: 'call_s', output: '/tmp/x', isError: false },
    { type: 'tool_result', id: 'call_w', output: '', isError: false },
    { type: 'assistant_text', text: 'The sub-agent ran `pwd` and returned `/tmp/x`.' },
    { type: 'turn_complete', native: { resume: 'th-1', at: 'tu-1' } },
  ])
  expect(log.filter((e) => e.type === 'task').map((e) => e.type === 'task' && e.task)).toMatchObject([
    { id: 'th-sub', kind: 'agent', description: 'pwd', tool: 'call_s', status: 'running' },
    { id: 'th-sub', status: 'completed', endedAt: expect.any(Number) },
  ])
})

test("codex approvals carry what they approve: a file change's diff, a write root, a network host; ids are the items'", () => {
  const items = new Map([
    [
      'call_3',
      {
        type: 'fileChange',
        id: 'call_3',
        status: 'inProgress',
        changes: [{ path: '/x/b.txt', kind: { type: 'add' }, diff: '+hello\n' }],
      },
    ],
  ])
  expect(
    approvalOf(
      'item/fileChange/requestApproval',
      { threadId: 'th-1', turnId: 'tu-1', itemId: 'call_3', startedAtMs: 1, grantRoot: '/x' },
      items as any,
    ),
  ).toEqual({
    id: 'call_3',
    tool: 'Edit',
    input: {
      itemId: 'call_3',
      reason: undefined,
      grantRoot: '/x',
      changes: [{ path: '/x/b.txt', kind: { type: 'add' }, diff: '+hello\n' }],
    },
    always: "writes under /x for the rest of this chat's agent session",
  })
  expect(
    approvalOf('item/commandExecution/requestApproval', {
      itemId: 'c1',
      approvalId: 'u1',
      command: 'curl x',
      networkApprovalContext: { host: 'example.com', protocol: 'https' },
    }),
  ).toMatchObject({
    id: 'c1:u1',
    input: { network: { host: 'example.com', protocol: 'https' } },
    always: "network access to example.com for the rest of this chat's agent session",
  })
  const permissions = { fileSystem: { write: ['/x/out'] }, network: { enabled: true } }
  const p = approvalOf('item/permissions/requestApproval', { itemId: 'p1', cwd: '/x', reason: 'save', permissions })!
  expect(p).toMatchObject({ id: 'p1', tool: 'Permissions', input: { permissions, cwd: '/x', reason: 'save' } })
  expect((['allow', 'always', 'deny'] as const).map((d) => decisionReply(d, p))).toEqual([
    { permissions, scope: 'turn' },
    { permissions, scope: 'session' },
    { permissions: {}, scope: 'turn' },
  ])
  expect(neverKey(p)).toBe(neverKey({ ...p, input: {} }))
})

test('codex stdin ask: a "never" holds for its terminal alone; a command-less ask has no never key', () => {
  const stdin = (itemId: string) =>
    approvalOf('item/commandExecution/requestApproval', {
      itemId,
      kind: 'writeStdin',
      command: 'python3',
      cwd: '/x',
      reason: 'answer the prompt',
    })!
  const a = stdin('c1')
  expect(a).toEqual({
    id: 'c1',
    tool: 'Bash',
    input: { stdin: true, itemId: 'c1', terminal: 'python3', cwd: '/x', reason: 'answer the prompt' },
    always: "input to this terminal for the rest of this chat's agent session",
  })
  const cmd = approvalOf('item/commandExecution/requestApproval', { itemId: 'c3', command: 'ls' })!
  expect(neverKey(a)).toBe(neverKey(stdin('c1')))
  expect(neverKey(a)).not.toBe(neverKey(stdin('c2')))
  expect(neverKey(a)).not.toBe(neverKey(cmd))
  expect(neverKey(approvalOf('item/commandExecution/requestApproval', { itemId: 'c4' })!)).toBeUndefined()
  expect(decide([{ prefix: [['python3']], decision: 'allow' }], a.tool, a.input)).toBeUndefined()
})

test("codex shared: chats of one env share one app-server, each its own thread's events; the last stop ends it", async () => {
  const dir = await temp()
  const out = join(dir, 'log'),
    env = { FAKE_CODEX_LOG: out },
    binary = join(dir, 'codex')
  await Bun.write(binary, '')
  let pid = 0
  const a = await fakeCodex({ shared: true, binary, spawned: (p) => ((pid = p), () => {}) }, env)
  const b = await fakeCodex({ shared: true, binary }, env)
  try {
    expect(b.a.agentSessionId).toBe('th-2')
    void a.a.send('hi')
    await a.done
    expect(b.log).toEqual([]) // th-1's turn is a's alone
    await a.a.stop()
    await b.a.rename!('still here') // the process outlives a
    const sent = (await jsonl(out)).map((m) => m.method)
    expect(sent.filter((m) => m === 'initialize')).toHaveLength(1)
    expect(sent).toContain('thread/unsubscribe')
    // DD-257: too old for b's model: b keeps the process, the next chat starts the binary anew, updated or not
    void b.a.send('old')
    await b.done
    expect(b.log.filter((e) => e.type === 'error')).toEqual([
      expect.objectContaining({ outdated: { agent: 'codex', model: 'gpt-9' } }),
    ])
    const c = await fakeCodex({ shared: true, binary }, env)
    await Bun.write(binary, 'updated') // c's process is of the old binary
    await (await fakeCodex({ shared: true, binary }, env)).a.stop()
    await c.a.stop()
    expect((await jsonl(out)).filter((m) => m.method === 'initialize')).toHaveLength(3)
  } finally {
    await b.a.stop()
  }
  await until(
    () => {
      try {
        process.kill(pid, 0)
        return null
      } catch {
        return true
      }
    },
    5000,
    'the shared app-server to end',
  )
})

test("codex shared: a sub-agent's thread is its parent chat's, its ask too; a stop answers the ask and interrupts the sub-agent's turn", async () => {
  const out = join(await temp(), 'log'),
    env = { FAKE_CODEX_TURN: 'codex-shared.jsonl', FAKE_CODEX_LOG: out }
  const a = await fakeCodex({ shared: true, permission: 'ask' }, env)
  const b = await fakeCodex({ shared: true, permission: 'ask' }, env)
  try {
    void a.a.send('hi')
    await until(() => a.log.some((e) => e.type === 'approval_request') || null, 5000, "the sub-agent's ask").catch(
      (e) => {
        throw new Error(`${e.message}: ${JSON.stringify(a.log)}`)
      },
    )
    expect(a.log.find((e) => e.type === 'approval_request')).toMatchObject({ type: 'approval_request' })
    expect(b.log).toEqual([])
    await a.a.stop()
    const sent = await jsonl(out)
    expect(sent.find((m) => m.id === 'k1')).toMatchObject({ result: { decision: 'decline' } })
    expect(sent.filter((m) => m.method === 'turn/interrupt').map((m) => m.params.threadId)).toContain('th-9')
  } finally {
    await a.a.stop()
    await b.a.stop()
  }
})

describe('diffs', () => {
  test("codex: a fileChange's update, add and delete, each its own file", async () => {
    const started = new Set<string>()
    const es = (await lines('codex-edit.jsonl')).flatMap((m) => mapCodexNotification(m.method, m.params, started))
    expect(es.find((e) => e.type === 'tool_call')).toMatchObject({
      kind: 'edit',
      locations: [{ path: '/tmp/proj/a.txt' }, { path: '/tmp/proj/b.txt' }, { path: '/tmp/proj/c.txt' }],
    })
    expect(es.find((e) => e.type === 'tool_result')).toMatchObject({
      diff: [
        {
          path: '/tmp/proj/a.txt',
          hunks: [{ oldStart: 2, newStart: 2, lines: [' two', '-three', '+THREE', ' four'] }],
        },
        { path: '/tmp/proj/b.txt', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+hello', '+world'] }] },
        { path: '/tmp/proj/c.txt', hunks: [{ oldStart: 1, newStart: 0, lines: ['-gone'] }] },
      ],
    })
    expect(rows(es)).toEqual([['edit', 'Update', '/tmp/proj/a.txt:3, /tmp/proj/b.txt:1, /tmp/proj/c.txt:1', '+3 -2']])
    // two updates in one change: each keeps its own hunks and line
    const two = mapCodexNotification('item/completed', {
      item: {
        type: 'fileChange',
        id: 'f',
        status: 'completed',
        changes: [
          { path: '/p/a.ts', kind: { type: 'update', move_path: null }, diff: '@@ -2,2 +2,2 @@\n k\n-a\n+b\n' },
          { path: '/p/b.ts', kind: { type: 'update', move_path: null }, diff: '@@ -50 +50 @@\n-c\n+d\n' },
        ],
      },
    })
    expect(two.find((e) => e.type === 'tool_result')).toMatchObject({
      diff: [
        { path: '/p/a.ts', hunks: [{ oldStart: 2, newStart: 2, lines: [' k', '-a', '+b'] }] },
        { path: '/p/b.ts', hunks: [{ oldStart: 50, newStart: 50, lines: ['-c', '+d'] }] },
      ],
    })
    expect(rows(two)).toEqual([['edit', 'Update', '/p/a.ts:3, /p/b.ts:50', '+2 -2']])
  })

  test('codex: a web search has its query as its result', () => {
    const started = new Set<string>()
    const ws = (query: string) => ({ item: { type: 'webSearch', id: 'w', query } })
    const es = [
      ...mapCodexNotification('item/started', ws(''), started),
      ...mapCodexNotification('item/completed', ws('bun docs'), started),
    ]
    expect(es.find((e) => e.type === 'tool_result')).toMatchObject({ id: 'w', output: 'bun docs' })
  })
})

describe('questions', () => {
  test("codex: requestUserInput and a foreign form elicitation are questions, also in bypass; answers go back in codex's shapes", async () => {
    const { a, qs, replies } = await codexAsks({})
    expect(qs).toEqual([
      {
        type: 'question',
        id: 'call_122bcf2218f540ae827add1361d24baa',
        questions: [
          {
            header: 'Color',
            text: 'Which color do you prefer?',
            options: [
              { label: 'Red', description: 'Choose Red.' },
              { label: 'Blue', description: 'Choose Blue.' },
            ],
            custom: true,
          },
        ],
      },
      { type: 'question', id: expect.any(String), questions: schemaQuestions(form.requestedSchema, form.message) },
    ])
    a.answer!(qs[0]!.id, [['Blue']])
    a.answer!(qs[1]!.id, [['Staging'], [], ['1'], []])
    const got = await until(async () => {
      const r = await replies()
      return r.length === 2 && r
    })
    expect(got).toEqual([
      { id: 'q1', result: { answers: { color: { answers: ['Blue'] } } } },
      { id: 'q2', result: { action: 'accept', content: { env: 'staging', replicas: 1 }, _meta: null } },
    ])
    await a.stop()
  })

  test('codex: an interrupt declines the pending questions', async () => {
    const { a, replies } = await codexAsks({ permission: 'ask' })
    await a.interrupt()
    const got = await until(async () => {
      const r = await replies()
      return r.length === 2 && r
    })
    expect(got).toEqual([
      { id: 'q1', result: { answers: {} } }, // codex 0.166 took this as no answer ("declined"), recorded live
      { id: 'q2', result: { action: 'decline', content: null, _meta: null } },
    ])
    await a.stop()
  })
})

describe('todos', () => {
  test('codex turn/plan/updated -> todos', async () => {
    const es = (await lines('codex-todos.jsonl')).flatMap((m) => mapCodexNotification(m.method, m.params))
    expect(es).toEqual([
      {
        type: 'todos',
        items: [
          { text: 'Read the adapter', status: 'done' },
          { text: 'Map turn/plan/updated', status: 'active' },
          { text: 'Write the test', status: 'pending' },
        ],
      },
    ])
  })
})

test("an aside's fork attaches to its source (thread/fork attachToSource); a plain fork does not", async () => {
  const dir = await temp(),
    log = join(dir, 'log')
  const forked = (aside?: boolean) =>
    withFake('fake-codex.ts', () =>
      codexFork({ resume: 'th-1', at: 'tu-1' }, { cwd: dir, env: { FAKE_CODEX_LOG: log }, ...(aside && { aside }) }),
    )
  expect(await forked(true)).toEqual({ resume: 'th-fork' })
  await forked()
  const sent = (await jsonl(log)).filter((m) => m.method === 'thread/fork')
  expect(sent.map((m) => m.params.attachToSource)).toEqual([true, undefined])
})

test('Codex title uses an isolated thread and waits for its successful turn before returning JSON', async () => {
  const out = join(await temp(), 'log')
  await withFake('fake-codex.ts', async () => {
    const result = await codexTitle({
      text: 'Исправь повторное перенаправление после входа на сайт в Safari\n' + 'я'.repeat(2000),
      env: { FAKE_CODEX_LOG: out, FAKE_CODEX_TURN: 'codex-title.jsonl', CODEX_API_KEY: 'fixture-key' },
      signal: AbortSignal.timeout(10_000),
    })
    expect(result).toEqual({
      title: 'Исправление повторного перенаправления Safari',
      branch: 'fix-safari-login-redirect',
    })
  })
  const [init, read, thread, turn] = await jsonl(out)
  expect([init.method, read.method, thread.method, turn.method]).toEqual([
    'initialize',
    'config/read',
    'thread/start',
    'turn/start',
  ])
  expect(thread.params).toMatchObject({
    cwd: expect.stringContaining('duckdock-title-'),
    ephemeral: true,
    environments: [],
    permissions: ':read-only',
    approvalPolicy: 'never',
    config: {
      'mcp_servers.duckdock.enabled': false,
      'mcp_servers.external.enabled': false,
      'features.hooks': false,
      'features.shell_tool': false,
      model_provider: 'duckdock',
    },
  })
  expect(thread.params.model).toBeUndefined()
  expect(turn.params.threadId).toBe('th-1')
  expect(turn.params.input[0].text).toHaveLength(2000)
  expect(turn.params.outputSchema.required).toEqual(['title', 'branch'])
  expect(await Bun.file(out).text()).not.toContain('fixture-key')
})

test('Codex title rejects an unexpected profile, a failed turn and a timed-out turn, then stops the process', async () => {
  const out = join(await temp(), 'log')
  const spawn = Bun.spawn
  const env = { FAKE_CODEX_LOG: out, FAKE_CODEX_TURN: 'codex-title.jsonl' }
  const opts = { text: 'Fix a login redirect in Safari', signal: AbortSignal.timeout(10_000) }
  const children: Pick<ReturnType<typeof Bun.spawn>, 'exitCode' | 'signalCode'>[] = []
  const spy = spyOn(Bun, 'spawn').mockImplementation(((
    _argv: string[],
    options: Bun.SpawnOptions.OptionsObject<'pipe', 'pipe', 'ignore'>,
  ) => {
    const p = spawn([process.execPath, fixturePath('fake-codex.ts')], options)
    children.push(p)
    return p
  }) as typeof Bun.spawn)
  try {
    await expect(codexTitle({ ...opts, env: { ...env, FAKE_CODEX_PROFILE: ':workspace' } })).rejects.toThrow(
      'activePermissionProfile.id',
    )
    expect((await jsonl(out)).map((m) => m.method)).not.toContain('turn/start')
    await expect(codexTitle({ ...opts, env: { ...env, FAKE_CODEX_TITLE_END: 'failed' } })).rejects.toThrow(
      'model unavailable',
    )
    await Bun.write(out, '')
    const controller = new AbortController()
    const title = codexTitle({ ...opts, signal: controller.signal, env: { ...env, FAKE_CODEX_TITLE_END: 'wait' } })
    void title.catch(() => {})
    await until(async () => (await Bun.file(out).text()).includes('turn/start'))
    const timer = AbortSignal.timeout(20)
    timer.addEventListener('abort', () => controller.abort(timer.reason), { once: true })
    await expect(title).rejects.toThrow('timed out')
    expect(children).toHaveLength(3)
    for (const p of children) expect(p.exitCode ?? p.signalCode).not.toBeNull()
  } finally {
    spy.mockRestore()
  }
})
