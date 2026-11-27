import { afterEach, expect, spyOn, test } from 'bun:test'
import { getEventListeners } from 'node:events'
import { chmodSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { oc as OC } from '../external-schema.ts'
import {
  type AdapterEvent,
  type AdapterStart,
  type ApprovalDecision,
  ASK_CAP,
  askNote,
  fitAsk,
  isV1,
  NEEDS_V2,
} from '../protocol.ts'
import { decide } from '../rules.ts'
import { parse } from '../settings-schema.ts'
import { until } from '../test-hostd.ts'
import {
  agyPrompt,
  agyUsage,
  antigravity,
  flushAgy,
  listModels as listAgyModels,
  listUsage as listAgyUsage,
  mapAgyUpdate,
  newAgyState,
} from './antigravity.ts'
import {
  agentChat,
  claude,
  claudeAgentOptions,
  neverRules,
  bashPrefix,
  claudeMcp,
  claudeCommands,
  claudeContent,
  claudeModels,
  claudeOptions,
  claudeUsage,
  mapClaudeMessage,
  planSoFar,
  rateLimitWindow,
} from './claude.ts'
import {
  approvalOf,
  codexMcp,
  codex,
  codexConfig,
  neverKey,
  codexInput,
  codexReview,
  listCommands as listCodexCommands,
  codexUsage,
  decisionReply,
  listModels as listCodexModels,
  listUsage as codexListUsage,
  mapCodexNotification,
  nextTurn,
} from './codex.ts'
import {
  commandLimits,
  COMPACTION_LOOP,
  listCommands as listOpencodeCommands,
  STILL_LOADING,
  granted,
  shellPrefix,
  opencodeMcp,
  wildcard,
  listModels as listOpencodeModels,
  listUsage as opencodeListUsage,
  openrouterUsage,
  mapOpencodeEvent,
  newState,
  opencode,
  opencodeAuthOf,
  opencodeProviders,
  opencodeCommands,
  opencodeFiles,
  opencodeLimits,
  opencodeEnv,
  opencodeModels,
  opencodeRules,
  replyOf,
} from './opencode.ts'

const homes: string[] = []
afterEach(async () => {
  for (const d of homes.splice(0)) await rm(d, { recursive: true, force: true })
})
const temp = async (prefix: string) => {
  const d = await mkdtemp(join(tmpdir(), prefix))
  homes.push(d)
  return d
}

const lines = async (name: string) =>
  (await Bun.file(join(import.meta.dir, 'fixtures', name)).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

test("claude: the main thread's text and thinking as they are written are deltas, a block by message and index; a subagent's stay out", () => {
  const cost = { total: 0 }
  const se = (event: object, parent: string | null = null) =>
    mapClaudeMessage(
      { type: 'stream_event', event, parent_tool_use_id: parent, uuid: 'u', session_id: 's' } as never,
      cost,
    )
  expect(se({ type: 'message_start', message: { id: 'msg_1' } })).toEqual([])
  expect(se({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Hmm' } })).toEqual([
    { type: 'delta', kind: 'thinking', id: 'msg_1:0', chunk: 'Hmm' },
  ])
  expect(se({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi' } })).toEqual([
    { type: 'delta', kind: 'text', id: 'msg_1:1', chunk: 'Hi' },
  ])
  expect(se({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'x' } })).toEqual([])
  expect(se({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'sub' } }, 'toolu_a')).toEqual(
    [],
  )
})

// Shapes from the SDK's SDKStatusMessage and SDKAPIRetryMessage.
test('claude: a compaction is a notice as it starts, once; a retried request is a retry notice', () => {
  const cost = { total: 0 }
  const sys = (m: object) => mapClaudeMessage({ type: 'system', uuid: 'u', session_id: 's', ...m } as never, cost)
  expect(sys({ subtype: 'status', status: 'compacting' })).toEqual([{ type: 'notice', kind: 'compact', text: '' }])
  expect(sys({ subtype: 'status', status: 'compacting', permissionMode: 'default' })).toEqual([])
  expect(sys({ subtype: 'status', status: null, compact_result: 'success' })).toEqual([])
  expect(sys({ subtype: 'status', status: 'compacting' })).toHaveLength(1) // the next compaction
  expect(
    sys({
      subtype: 'api_retry',
      attempt: 2,
      max_retries: 10,
      retry_delay_ms: 1200,
      error_status: 529,
      error: 'overloaded',
    }),
  ).toEqual([{ type: 'notice', kind: 'retry', text: 'overloaded', n: 2, of: 10 }])
  // SDKModelRefusalFallbackMessage, SDKInformationalMessage: a turn moved to another model, a warning line
  const fallback = {
    subtype: 'model_refusal_fallback',
    trigger: 'refusal',
    direction: 'retry',
    original_model: 'claude-opus-5-5',
    fallback_model: 'claude-sonnet-5',
    request_id: null,
    content: 'Switched to Sonnet for this response',
  }
  expect(sys(fallback)).toEqual([
    { type: 'notice', kind: 'reroute', model: 'claude-sonnet-5', text: 'Switched to Sonnet for this response' },
  ])
  expect(sys({ subtype: 'informational', content: 'Stop hook blocked', level: 'warning' })).toEqual([
    { type: 'notice', kind: 'warning', text: 'Stop hook blocked' },
  ])
  expect(sys({ subtype: 'informational', content: 'x', level: 'info' })).toEqual([])
})

// Recorded (claude-agent-sdk, includePartialMessages): a turn, /compact, a turn, then a later turn's prompt_suggestion.
// The compaction's summary and the suggestion are side calls: neither streams, so no delta goes out beside a turn's.
test('claude: a compaction and a prompt suggestion stream nothing; only the turns their text', async () => {
  const cost = { total: 0 }
  const ms = await lines('claude-compact-suggestion.jsonl')
  // the recording itself: a stream's start for each of the three turns alone
  expect(ms.filter((m) => m.type === 'stream_event' && m.event.type === 'message_start').length).toBe(3)
  const evs = ms.flatMap((m) => mapClaudeMessage(m, cost))
  const turns = evs
    .map((e) => (e.type === 'delta' ? 'delta' : e.type))
    .filter((t, i, a) => t !== a[i - 1] && t !== 'context')
    .join(' ')
    .split(' turn_complete')
  expect(turns).toEqual([
    'turn_started delta assistant_text',
    ' turn_started', // /compact
    ' turn_started delta assistant_text',
    ' delta turn_started assistant_text', // its first deltas come before its first message
    ' suggestion',
  ])
  const text = (t: 'delta' | 'assistant_text') =>
    evs
      .flatMap((e) =>
        e.type === 'delta' ? (t === e.type && e.kind === 'text' ? [e.chunk] : []) : e.type === t ? [e.text] : [],
      )
      .join('')
  expect(text('delta')).toBe(text('assistant_text'))
})

// Recorded (claude-agent-sdk, includePartialMessages, plan mode): the model Writes its plan file, then calls
// ExitPlanMode with an empty input the CLI fills from that file.
test("claude: plan mode's plan file Write grows as text by its call's id, its tool_call follows; another file's does not", async () => {
  const cost = { total: 0 }
  const evs = (await lines('claude-plan-stream.jsonl')).flatMap((m) => mapClaudeMessage(m, cost))
  const write = evs.find((e) => e.type === 'tool_call' && e.name === 'Write')
  if (write?.type !== 'tool_call') throw new Error('no Write')
  const plan = evs.filter((e) => e.type === 'delta' && e.id === write.id).map((e) => e.type === 'delta' && e.chunk)
  expect(plan.length).toBeGreaterThan(3)
  expect(plan.join('')).toBe((write.input as { content: string }).content)
  expect(evs.findIndex((e) => e === write)).toBeGreaterThan(
    evs.findLastIndex((e) => e.type === 'delta' && e.id === write.id),
  )
  expect(planSoFar('{"file_path": "/repo/README.md", "content": "# hi')).toBeNull() // not kept
  expect(planSoFar('{"file_path": "/h/.claude/plans/p.md", "content": "a\nb')).toBeUndefined() // a raw newline: no throw
  expect(planSoFar('{"file_path": "/h/.claude/plans/p.md", "content": "a\\nb\\u00')).toBe('a\nb') // a cut escape waits
  expect(planSoFar('{"file_path": "/h/.claude/plans/p.md", "content": "done"}')).toBe('done')
})

// Recorded (claude-agent-sdk, forwardSubagentText): a subagent's reply comes as its own assistant message under the
// Agent call, before the call's result.
test("claude: a subagent's text, forwarded, is an assistant_text under its Agent call, before that call's result", async () => {
  const cost = { total: 0 }
  const evs = (await lines('claude-subagent-text.jsonl'))
    .flatMap((m) => mapClaudeMessage(m, cost))
    .filter((e) => e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'assistant_text')
  const call = evs.find((e) => e.type === 'tool_call' && e.name === 'Agent')
  if (call?.type !== 'tool_call') throw new Error('no Agent call')
  expect(evs.map((e) => [e.type, e.parent === call.id])).toEqual([
    ['tool_call', false],
    ['assistant_text', true],
    ['tool_result', false],
    ['assistant_text', false],
  ])
})

test('claude and opencode distinguish a provider limit from other terminal errors', async () => {
  const messages = await lines('claude-turn.jsonl')
  const assistant = messages.find((m) => m.type === 'assistant')
  const result = messages.find((m) => m.type === 'result')
  const cost = { total: 0 }
  const resetsAt = Math.ceil(Date.now() / 1000) + 60
  mapClaudeMessage(
    {
      type: 'rate_limit_event',
      uuid: assistant.uuid,
      session_id: assistant.session_id,
      rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt },
    },
    cost,
  )
  const text = "You've hit your weekly limit"
  const shown = mapClaudeMessage(
    {
      ...assistant,
      error: 'rate_limit',
      message: {
        ...assistant.message,
        content: [{ type: 'text', text }],
      },
    },
    cost,
  )
  expect(shown.some((e) => e.type === 'assistant_text')).toBe(false)
  expect(mapClaudeMessage({ ...result, is_error: true, result: text }, cost)).toContainEqual({
    type: 'usage_limit',
    message: `claude: ${text}`,
    resetAt: resetsAt * 1000,
  })
  for (const [message, type] of [
    ['Too many requests', 'usage_limit'],
    ['Context window exceeded', 'error'],
    ['Invalid API key', 'error'],
  ] as const) {
    const st = newState('ses_2')
    st.busy = true
    expect(
      mapOpencodeEvent(
        {
          type: 'session.execution.failed',
          data: {
            sessionID: 'ses_2',
            error: { message, ...(type === 'usage_limit' && { statusCode: 429 }) },
          },
        },
        st,
      ).map((e) => e.type),
    ).toEqual([type, 'turn_complete'])
  }
})

// Recorded (opencode 2.3.2): a subagent call starts a background sub-agent session (session.tool.progress names it);
// the call's result comes at once, the chat's turn ends, then the sub-agent works and ends.
test("opencode: a subagent call's session goes under the call, its runs a background task of the chat", async () => {
  const st = newState('ses_2')
  st.busy = true // hostd's send
  const evs = (await lines('opencode-v2-subagent.jsonl')).flatMap((e) => mapOpencodeEvent(e, st))
  const call = evs.find((e) => e.type === 'tool_call')
  if (call?.type !== 'tool_call') throw new Error('no call')
  expect([call.name, call.kind]).toEqual(['subagent', 'agent'])
  const shown = evs
    .filter((e) => e.type !== 'delta' && e.type !== 'pending' && e.type !== 'context' && e.type !== 'thinking')
    .map((e) =>
      e.type === 'task'
        ? `task ${e.task.status} ${e.task.tool === call.id}`
        : `${e.type}${'parent' in e && e.parent === call.id ? ' sub' : ''}`,
    )
  expect(shown).toEqual([
    'title',
    'tool_call',
    'task running true', // its session named
    'tool_result',
    'assistant_text',
    'turn_complete',
    'tool_call sub',
    'assistant_text sub', // its text ends after its call starts
    'tool_result sub',
    'assistant_text sub',
    'task completed true',
    'turn_started', // its end wakes the chat's agent
  ])
  expect(evs.filter((e) => e.type === 'delta' && e.parent === call.id).length).toBeGreaterThan(0)
  const task = evs.find((e) => e.type === 'task')
  expect(task).toMatchObject({ task: { kind: 'agent', agentType: 'general' } })
  // another round of its work, stopped (stopTask interrupts its session)
  const run = (type: string) =>
    mapOpencodeEvent({ type, data: { sessionID: task?.type === 'task' && task.task.id } }, st)
  expect(run('session.execution.started')).toMatchObject([{ task: { status: 'running' } }])
  expect(run('session.execution.interrupted')).toMatchObject([
    { task: { status: 'stopped', endedAt: expect.any(Number) } },
  ])
})

// Recorded (opencode 2.3.2): a foreground shell, then one its call moves to the background (status running): a task
// with its output file till the shell exits, whose end wakes the agent in a turn hostd did not prompt.
test('opencode: a background shell is a task till it exits, and the turn its end starts opens', async () => {
  const st = newState('ses_ded34bef3ffeNA6RBMUxZEgO0V')
  st.busy = true // hostd's send
  const evs = (await lines('opencode-v2-bgshell.jsonl')).flatMap((e) => mapOpencodeEvent(e, st))
  const shown = evs.flatMap((e) =>
    e.type === 'task'
      ? [`task ${e.task.status}`]
      : e.type === 'turn_started' || e.type === 'turn_complete'
        ? [e.type]
        : [],
  )
  expect(shown).toEqual(['task running', 'turn_complete', 'task completed', 'turn_started', 'turn_complete'])
  const calls = evs.filter((e) => e.type === 'tool_call')
  expect(evs.find((e) => e.type === 'task')).toEqual({
    type: 'task',
    task: {
      id: 'sh_212cba151001LGMdRTD0aOyc1x',
      kind: 'bash',
      description: 'for i in 1 2 3; do echo bg$i; sleep 3; done',
      command: 'for i in 1 2 3; do echo bg$i; sleep 3; done',
      tool: calls[1]?.type === 'tool_call' ? calls[1].id : '',
      status: 'running',
      startedAt: expect.any(Number),
    },
    outputFile: '/home/u/.local/share/opencode/shell/global/sh_212cba151001LGMdRTD0aOyc1x.out',
  })
  expect(st.shells?.size).toBe(0) // both exited
  // a request sent again; a stopped shell (stopTask) ends its task as stopped
  expect(
    mapOpencodeEvent(
      { type: 'session.retry.scheduled', data: { sessionID: st.sid, attempt: 2, error: { message: 'overloaded' } } },
      st,
    ),
  ).toEqual([{ type: 'notice', kind: 'retry', text: 'overloaded', n: 2 }])
  // its end is its call's second result, as claude's notification: the chat shows it
  st.shells!.set('sh_x', {
    task: { id: 'sh_x', kind: 'bash', description: '', tool: 'c1', status: 'running', startedAt: 1 },
  })
  expect(mapOpencodeEvent({ type: 'shell.exited', data: { id: 'sh_x', status: 'killed' } }, st)).toMatchObject([
    { task: { status: 'stopped' } },
    { type: 'tool_result', id: 'c1', output: 'killed', isError: true },
  ])
  expect(mapOpencodeEvent({ type: 'shell.exited', data: { id: 'sh_other', status: 'killed' } }, st)).toEqual([])
})

test('claude SDK messages -> events', async () => {
  const cost = { total: 0 }
  expect((await lines('claude-turn.jsonl')).flatMap((m) => mapClaudeMessage(m, cost))).toEqual([
    { type: 'turn_started' },
    { type: 'assistant_text', text: 'Creating the file.' },
    { type: 'tool_call', id: 'toolu_1', name: 'Bash', input: { command: 'touch a.txt' }, kind: 'shell' },
    { type: 'tool_result', id: 'toolu_1', output: '', isError: false },
    { type: 'tool_result', id: 'toolu_2', output: 'boom', isError: true },
    { type: 'thinking', text: 'hm' },
    { type: 'assistant_text', text: 'done' },
    {
      type: 'turn_complete',
      costUsd: 0.25,
      model: 'claude-haiku',
      usage: [{ model: 'claude-haiku', tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 } }],
      native: { resume: 's-1', at: 'u4' }, // the turn's last answer, not its result (u5)
    },
    { type: 'turn_started' }, // a result with no answer before it still makes a turn
    { type: 'error', message: 'claude: error_during_execution aborted' },
    { type: 'turn_complete', costUsd: 0.125, model: 'claude-haiku' }, // total_cost_usd is cumulative per query()
    { type: 'turn_started' },
    { type: 'turn_complete', costUsd: 0.125, model: 'claude-haiku' }, // total dropped: reset by /clear
  ])
})

// The CLI (2.1.310) on /clear: conversation_reset, then an init with a new session id, then a result of no turns.
// context: answered later (getContextUsage), so left out of the order.
test('claude /clear: a cleared event, and the agent session id moves to the new session', async () => {
  const d = await temp('dd-clbin-')
  await writeFile(
    join(d, 'claude'),
    `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, 'fixtures/fake-claude.ts')} "$@"\n`,
  )
  chmodSync(join(d, 'claude'), 0o755)
  const log: AdapterEvent[] = []
  let done = () => {}
  const turn = () => new Promise<void>((r) => (done = r))
  const a = await claude({
    cwd: tmpdir(),
    binary: join(d, 'claude'),
    env: { FAKE_CLAUDE_TURN: 'claude-clear.jsonl' },
    permission: 'bypass',
    beforeTool: async () => {},
    emit: (e) => (log.push(e), e.type === 'turn_complete' && done()),
  })
  try {
    let t = turn()
    void a.send('hi')
    await t
    expect(a.agentSessionId).toBe('s-1')
    t = turn()
    void a.send('/clear')
    await t
    expect(log.map((e) => e.type).filter((x) => x !== 'context')).toEqual([
      'turn_started',
      'assistant_text',
      'turn_complete',
      'cleared',
      'turn_started',
      'turn_complete',
    ])
    expect(a.agentSessionId).toBe('s-2')
  } finally {
    await a.stop()
  }
})

// session.deliver resolves a message on send's promise: it settles as the SDK takes the text to the CLI, and one a stop
// left queued (or a send after it) rejects, so the message stays pending for hostd's next start.
test('claude send: resolves once the CLI took the text; a stop before that rejects', async () => {
  const d = await temp('dd-clbin-')
  await writeFile(
    join(d, 'claude'),
    `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, 'fixtures/fake-claude.ts')} "$@"\n`,
  )
  chmodSync(join(d, 'claude'), 0o755)
  const a = await claude({
    cwd: tmpdir(),
    binary: join(d, 'claude'),
    permission: 'bypass',
    beforeTool: async () => {},
    emit: () => {},
  })
  await a.send('hi')
  const queued = a.send('second') // the SDK has not pulled it yet when stop runs
  await a.stop()
  await expect(queued).rejects.toThrow('stopped before the CLI took the text')
  await expect(a.send('late')).rejects.toThrow('stopped before the CLI took the text')
})

test('claude resume: an agent the transcript saved is cleared before the first message unless the chat sets one', async () => {
  const d = await temp('dd-clagent-')
  await writeFile(
    join(d, 'claude'),
    `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, 'fixtures/fake-claude.ts')} "$@"\n`,
  )
  chmodSync(join(d, 'claude'), 0o755)
  const sent = async (options?: Record<string, string>) => {
    const log = join(d, `log-${options ? 'set' : 'unset'}`)
    let done = () => {}
    const ended = new Promise<void>((r) => (done = r))
    const a = await claude({
      cwd: tmpdir(),
      binary: join(d, 'claude'),
      env: { FAKE_CLAUDE_LOG: log },
      resume: 'fake-claude-session',
      ...(options && { options }),
      permission: 'bypass',
      beforeTool: async () => {},
      emit: (e) => e.type === 'turn_complete' && done(),
    })
    try {
      void a.send('hi')
      await ended
    } finally {
      await a.stop()
    }
    return (await Bun.file(log).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .flatMap((m) =>
        m.type === 'user'
          ? ['user']
          : m.request?.subtype === 'apply_flag_settings'
            ? [`flags ${JSON.stringify(m.request.settings)}`]
            : [],
      )
  }
  expect(await sent()).toEqual(['flags {"agent":null}', 'user'])
  expect(await sent({ agent: 'reviewer' })).toEqual(['user'])
})

// Started as 'plan', the CLI takes prePlanMode from the user's defaultMode (auto): an approved plan leaves a bypass
// chat in auto, and bypass is gone for its later plan entries. Entered from bypass, plan runs no auto classifier and
// every write tool asks: a bypass chat steps through default.
test('claude plan: a plan chat starts in its work mode and enters plan before the first message', async () => {
  const d = await temp('dd-clplan-')
  await writeFile(
    join(d, 'claude'),
    `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, 'fixtures/fake-claude.ts')} "$@"\n`,
  )
  chmodSync(join(d, 'claude'), 0o755)
  const o = { cwd: tmpdir(), permission: 'bypass' as const, emit: () => {}, beforeTool: async () => {} }
  expect(claudeOptions({ ...o, plan: true }, 'claude', new Map()).permissionMode).toBe('bypassPermissions')
  // refuse: the CLI refuses set_permission_mode; the chat exits and sends nothing
  const sent = async (plan: boolean, refuse = false) => {
    const log = join(d, `log-${plan}-${refuse}`)
    let done = (_: string) => {}
    const ended = new Promise<string>((r) => (done = r))
    const a = await claude({
      ...o,
      binary: join(d, 'claude'),
      env: { FAKE_CLAUDE_LOG: log, ...(refuse && { FAKE_CLAUDE_REFUSE: 'set_permission_mode' }) },
      plan,
      emit: (e) => (e.type === 'turn_complete' || e.type === 'exit') && done(e.type),
    })
    let end
    try {
      void a.send('hi') // refused: the exit rejects it
      end = await ended
    } finally {
      await a.stop()
    }
    const got = (await Bun.file(log).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .flatMap((m) =>
        m.type === 'user' ? ['user'] : m.request?.subtype === 'set_permission_mode' ? [m.request.mode] : [],
      )
    return [...got, end]
  }
  expect(await sent(true)).toEqual(['default', 'plan', 'user', 'turn_complete'])
  expect(await sent(false)).toEqual(['user', 'turn_complete'])
  expect(await sent(true, true)).toEqual(['default', 'exit'])
})

test("claude background_tasks_changed: a Monitor makes no task event, but counts; ambient ones don't", async () => {
  const cost = { total: 0 }
  const evs = (await lines('claude-monitor.jsonl')).flatMap((m) => mapClaudeMessage(m, cost))
  expect(evs.filter((e) => e.type === 'task' || e.type === 'background')).toEqual([{ type: 'background', live: 1 }])
  const changed = (tasks: object[]) =>
    mapClaudeMessage({ type: 'system', subtype: 'background_tasks_changed', tasks } as any, cost)
  expect(changed([{ task_id: 'w', task_type: 'monitor_mcp', description: 'watch', ambient: true }])).toEqual([
    { type: 'background', live: 0 },
  ])
})

test('claude prompt suggestion: the predicted next message, none for a blank one', () => {
  const cost = { total: 0 }
  const m = (suggestion: string) =>
    mapClaudeMessage({ type: 'prompt_suggestion', suggestion, uuid: 'u', session_id: 's' } as any, cost)
  expect(m(' run the tests \n')).toEqual([{ type: 'suggestion', text: 'run the tests' }])
  expect(m('  ')).toEqual([])
})

test("claude context: the main thread's last response usage against the model's window, compaction resets it", () => {
  const cost = { total: 0 }
  const usage = (input: number) => ({
    input_tokens: input,
    cache_read_input_tokens: 600_000,
    cache_creation_input_tokens: 2_000,
    output_tokens: 1_000,
  })
  const msgs = [
    {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { model: 'claude-opus-5-5', content: [], usage: usage(10) },
    },
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_9',
      message: { model: 'claude-haiku', content: [], usage: usage(5_000_000) },
    }, // a subagent's: ignored
    {
      type: 'assistant',
      parent_tool_use_id: null,
      message: { model: 'claude-opus-5-5', content: [], usage: usage(90_000) },
    },
    {
      type: 'result',
      subtype: 'success',
      total_cost_usd: 1,
      modelUsage: { 'claude-haiku': { contextWindow: 200_000 }, 'claude-opus-5-5': { contextWindow: 1_000_000 } },
    },
    {
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'manual', pre_tokens: 693_000, post_tokens: 31_000 },
    },
    {
      type: 'result',
      subtype: 'success',
      total_cost_usd: 1.5,
      modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 } },
    },
  ]
  expect(msgs.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type === 'context')).toEqual([
    { type: 'context', used: 693_000, window: 1_000_000 },
    { type: 'context', used: 31_000, window: 1_000_000 },
  ])
  expect(
    mapClaudeMessage({ type: 'result', subtype: 'success', total_cost_usd: 2, modelUsage: {} } as any, cost).map(
      (e) => e.type,
    ),
  ).toEqual(['turn_started', 'turn_complete']) // no window: nothing
})

test('claude: the turn an interrupt stopped ends without an error; the next one errs again', () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0, stopped: true }
  const ede = { type: 'result', subtype: 'error_during_execution', errors: ['aborted'], total_cost_usd: 0 } as any
  expect(mapClaudeMessage(ede, cost).map((e) => e.type)).toEqual(['turn_started', 'turn_complete'])
  expect(mapClaudeMessage(ede, cost).map((e) => e.type)).toEqual(['turn_started', 'error', 'turn_complete'])
})

test('claude context: within a compaction turn the compacted size stands; without post_tokens nothing is reported', () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 }
  const usage = { input_tokens: 500_000, output_tokens: 1_000 }
  const result = {
    type: 'result',
    subtype: 'success',
    total_cost_usd: 1,
    modelUsage: { 'claude-opus-5-5': { contextWindow: 1_000_000 } },
  }
  const run = (msgs: unknown[]) =>
    msgs.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type === 'context')
  const boundary = (post_tokens?: number) => ({
    type: 'system',
    subtype: 'compact_boundary',
    compact_metadata: { trigger: 'manual', pre_tokens: 693_000, post_tokens },
  })
  const assistant = {
    type: 'assistant',
    parent_tool_use_id: null,
    message: { model: 'claude-opus-5-5', content: [], usage },
  }
  expect(run([boundary(31_000), assistant, result])).toEqual([{ type: 'context', used: 31_000, window: 1_000_000 }])
  expect(run([boundary(), assistant, result])).toEqual([]) // the runner asks the CLI instead
  expect(cost).toMatchObject({ used: undefined, window: 1_000_000, compacted: false })
  const ctx = { type: 'context' as const, used: 501_000, window: 1_000_000 }
  expect(run([assistant, result])).toEqual([ctx, ctx]) // next turn counts again: mid-turn, then at its end
})

test('claude context: reported mid-turn once it moved 1% of the window', () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0, window: 1_000_000 }
  const said = (input_tokens: number) =>
    mapClaudeMessage(
      {
        type: 'assistant',
        parent_tool_use_id: null,
        message: { model: 'claude-opus-5-5', content: [], usage: { input_tokens, output_tokens: 0 } },
      } as any,
      cost,
    ).filter((e) => e.type === 'context')
  expect(said(100_000)).toEqual([{ type: 'context', used: 100_000, window: 1_000_000 }])
  expect(said(109_999)).toEqual([])
  expect(said(110_000)).toEqual([{ type: 'context', used: 110_000, window: 1_000_000 }])
})

test("claude task_progress: a subagent's latest step, once per change, unless its own tool calls show (a summary still does)", () => {
  const prog = (id: string, o: object = {}) =>
    ({
      type: 'system',
      subtype: 'task_progress',
      task_id: `t_${id}`,
      tool_use_id: id,
      description: 'd',
      usage: { total_tokens: 1, tool_uses: 3, duration_ms: 1 },
      last_tool_name: 'WebSearch',
      ...o,
    }) as any
  const cost = { total: 0 }
  expect(mapClaudeMessage(prog('toolu_a'), cost)).toEqual([
    { type: 'progress', text: 'WebSearch', tools: 3, parent: 'toolu_a' },
  ])
  expect(mapClaudeMessage(prog('toolu_a'), cost)).toEqual([]) // the same report again: nothing new to store or send
  expect(mapClaudeMessage(prog('toolu_a', { usage: { total_tokens: 2, tool_uses: 4, duration_ms: 2 } }), cost)).toEqual(
    [{ type: 'progress', text: 'WebSearch', tools: 4, parent: 'toolu_a' }],
  )
  mapClaudeMessage(
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_b',
      message: { content: [{ type: 'tool_use', id: 'x', name: 'Read', input: {} }], usage: {} },
    } as any,
    cost,
  )
  expect(mapClaudeMessage(prog('toolu_b'), cost)).toEqual([])
  expect(mapClaudeMessage(prog('toolu_b', { summary: 'Reading handlers' }), cost)).toEqual([
    { type: 'progress', text: 'Reading handlers', tools: 3, parent: 'toolu_b' },
  ])
})

test("claude subagent output carries its Agent call; a background agent's end is its second result", () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 }
  const msgs = [
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_a',
      message: {
        content: [
          { type: 'text', text: 'looking' },
          { type: 'tool_use', id: 'toolu_b', name: 'Grep', input: {} },
        ],
      },
    },
    {
      type: 'user',
      parent_tool_use_id: 'toolu_a',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_b', content: 'hit' }] },
    },
    {
      type: 'system',
      subtype: 'task_notification',
      tool_use_id: 'toolu_a',
      status: 'completed',
      summary: 'foreground: dropped',
    },
    { type: 'system', subtype: 'task_started', tool_use_id: 'toolu_c', is_backgrounded: true },
    {
      type: 'system',
      subtype: 'task_notification',
      tool_use_id: 'toolu_c',
      status: 'failed',
      summary: 'Agent "scan" failed',
    },
    {
      type: 'system',
      subtype: 'task_notification',
      tool_use_id: 'toolu_c',
      status: 'completed',
      summary: 'again: dropped',
    },
    { type: 'system', subtype: 'task_started', task_id: 't_d', tool_use_id: 'toolu_d' },
    { type: 'system', subtype: 'task_updated', task_id: 't_d', patch: { is_backgrounded: true } },
    {
      type: 'system',
      subtype: 'task_notification',
      tool_use_id: 'toolu_d',
      status: 'completed',
      summary: 'moved, then done',
    },
  ]
  expect(msgs.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type !== 'task')).toEqual([
    { type: 'assistant_text', text: 'looking', parent: 'toolu_a' },
    { type: 'tool_call', id: 'toolu_b', name: 'Grep', input: {}, kind: 'search', parent: 'toolu_a' },
    { type: 'tool_result', id: 'toolu_b', output: 'hit', isError: false, parent: 'toolu_a' },
    { type: 'tool_result', id: 'toolu_c', output: 'Agent "scan" failed', isError: true },
    { type: 'tool_result', id: 'toolu_d', output: 'moved, then done', isError: false },
  ])
})

// task_started names neither: the Agent call's input does. A teammate's task is never "backgrounded": it always is.
test("claude agent tasks carry the Agent call's name and subagent type; teammates are tasks too", () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 }
  const evs = [
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_a',
            name: 'Agent',
            input: {
              description: 'Fix app freeze',
              prompt: '…',
              subagent_type: 'oh-my-claudecode:executor',
              name: 'freeze',
              run_in_background: true,
            },
          },
        ],
      },
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'a1',
      tool_use_id: 'toolu_a',
      description: 'Fix app freeze',
      task_type: 'local_agent',
      subagent_type: 'oh-my-claudecode:executor',
      is_backgrounded: true,
    },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'toolu_e', name: 'Agent', input: { description: 'Look around', prompt: '…' } },
        ],
      },
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'a2',
      tool_use_id: 'toolu_e',
      description: 'Look around',
      task_type: 'local_agent',
      subagent_type: 'Explore',
      is_backgrounded: true,
    },
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_t',
            name: 'Agent',
            input: { description: 'Review the diff', prompt: '…', name: 'critic' },
          },
        ],
      },
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 't1',
      tool_use_id: 'toolu_t',
      description: 'Review the diff',
      task_type: 'in_process_teammate',
    },
  ]
    .flatMap((m) => mapClaudeMessage(m as any, cost))
    .flatMap((e) => (e.type === 'task' ? [e.task] : []))
  expect(evs).toMatchObject([
    { id: 'a1', kind: 'agent', name: 'freeze', agentType: 'oh-my-claudecode:executor', description: 'Fix app freeze' },
    { id: 'a2', kind: 'agent', agentType: 'Explore' },
    { id: 't1', kind: 'agent', name: 'critic', description: 'Review the diff', status: 'running' },
  ])
  expect(evs[1]!.name).toBeUndefined()
})

// The popup's output of a subagent task: its transcript as a chat, no JSON, no hook or meta lines.
test("claude: a subagent's transcript reads as a short chat", async () => {
  const chat = agentChat(await Bun.file(join(import.meta.dir, 'fixtures/claude-subagent.jsonl')).text())
  expect(chat).toBe(
    [
      '> Find why the app freezes on open',
      'Looking at the render loop.',
      '[Bash] grep -rn useEffect src/app',
      '[Read] src/app/main.tsx',
      'The effect at main.tsx:12 has no deps: it runs every render.',
    ].join('\n'),
  )
  // a line the tail cut in half is dropped, not shown as JSON
  expect(
    agentChat('ok","isSidechain":true}\n{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}'),
  ).toBe('hi')
})

test('claude background tasks: a task event per change once backgrounded, with the output file the CLI named', () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 }
  const now = Date.now
  Date.now = () => 5
  const tasks = [
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'fg',
      tool_use_id: 'toolu_f',
      description: 'ls',
      task_type: 'local_bash',
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'amb',
      description: 'watch',
      task_type: 'local_bash',
      is_backgrounded: true,
      ambient: true,
    },
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_b',
            name: 'Bash',
            input: { command: 'bun run dev --port 3000', run_in_background: true },
          },
        ],
      },
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'b1',
      tool_use_id: 'toolu_b',
      description: 'bun run dev',
      task_type: 'local_bash',
      is_backgrounded: true,
    },
    {
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_b',
            content:
              'Command running in background with ID: b1. Output is being written to: /tmp/b1.output. You will be notified when it completes. To check interim output, use Read on that file path.',
          },
        ],
      },
      tool_use_result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' },
    },
    // foreground output that merely looks like the placeholder names no file
    {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_f', content: 'Output is being written to: /etc/passwd' }],
      },
      tool_use_result: { stdout: '' },
    },
    {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'Async agent launched' }],
      },
      tool_use_result: { status: 'async_launched', outputFile: '/tmp/a1.output' },
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'a1',
      tool_use_id: 'toolu_a',
      description: 'Audit',
      task_type: 'local_agent',
      is_backgrounded: true,
    },
    { type: 'system', subtype: 'task_updated', task_id: 'fg', patch: { is_backgrounded: true } },
    { type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'killed', end_time: 9 } },
    {
      type: 'system',
      subtype: 'task_notification',
      task_id: 'a1',
      tool_use_id: 'toolu_a',
      status: 'completed',
      output_file: '/tmp/a1.final',
      summary: 'done',
    },
    // an MCP task's path is the server's to shape: never registered, never read
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_m', content: 'launched' }] },
      tool_use_result: { status: 'async_launched', outputFile: '/etc/passwd' },
    },
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'm1',
      tool_use_id: 'toolu_m',
      description: 'mcp',
      task_type: 'mcp_task',
      is_backgrounded: true,
    },
    {
      type: 'system',
      subtype: 'task_notification',
      task_id: 'm1',
      tool_use_id: 'toolu_m',
      status: 'completed',
      output_file: '/etc/shadow',
      summary: 'done',
    },
  ]
  const evs = tasks.flatMap((m) => mapClaudeMessage(m as any, cost)).filter((e) => e.type === 'task')
  Date.now = now
  const bash = { kind: 'bash', startedAt: 5, status: 'running' } as const,
    b1 = { id: 'b1', description: 'bun run dev', command: 'bun run dev --port 3000', tool: 'toolu_b' }
  expect(evs).toEqual([
    { type: 'task', task: { ...b1, ...bash } },
    { type: 'task', task: { ...b1, ...bash }, outputFile: '/tmp/b1.output' },
    {
      type: 'task',
      task: { id: 'a1', kind: 'agent', description: 'Audit', tool: 'toolu_a', status: 'running', startedAt: 5 },
      outputFile: '/tmp/a1.output',
    },
    { type: 'task', task: { id: 'fg', description: 'ls', tool: 'toolu_f', ...bash } },
    { type: 'task', task: { ...b1, ...bash, status: 'stopped', endedAt: 9 }, outputFile: '/tmp/b1.output' },
    {
      type: 'task',
      task: {
        id: 'a1',
        kind: 'agent',
        description: 'Audit',
        tool: 'toolu_a',
        status: 'completed',
        startedAt: 5,
        endedAt: 5,
      },
      outputFile: '/tmp/a1.final',
    },
  ])
})

test('adapters send tool output and thinking whole: hostd cuts them after redacting', () => {
  const [e] = mapClaudeMessage(
    {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(5000) }] },
    } as any,
    { total: 0 },
  )
  expect((e as any).output.length).toBe(5000)
  const st = newState('s')
  expect(
    mapOpencodeEvent(
      {
        type: 'session.reasoning.ended',
        data: { sessionID: 's', assistantMessageID: 'm', ordinal: 0, text: 'y'.repeat(5000) },
      },
      st,
    ),
  ).toEqual([{ type: 'thinking', text: 'y'.repeat(5000) }])
  expect(
    (
      mapCodexNotification('item/completed', {
        item: {
          type: 'commandExecution',
          id: 'c',
          command: 'x',
          status: 'completed',
          aggregatedOutput: 'z'.repeat(5000),
          exitCode: 0,
        },
      })[1] as any
    ).output.length,
  ).toBe(5000)
})

test('an agent event not of its shape throws naming the field; one duckdock does not read maps to nothing', () => {
  expect(() => mapCodexNotification('turn/completed', { turn: {} })).toThrow(
    'turn/completed.params.turn.status must be a string',
  )
  expect(mapCodexNotification('item/completed', { item: { type: 'imageGeneration', id: 'w' } })).toEqual([])
  expect(
    mapCodexNotification('item/completed', { item: { type: 'exitedReviewMode', id: 'r', review: 'LGTM' } }),
  ).toEqual([{ type: 'assistant_text', text: 'LGTM' }]) // review/start's findings
  expect(() => approvalOf('item/permissions/requestApproval', { itemId: 'p', permissions: 'all' })).toThrow(
    'item/permissions/requestApproval.params.permissions must be an object',
  )
  expect(() =>
    mapOpencodeEvent({ type: 'session.tool.input.started', data: { sessionID: 's', id: 't' } }, newState('s')),
  ).toThrow('opencode event.data.name must be a string')
  expect(mapOpencodeEvent({ type: 'session.idle', data: { sessionID: 's' } }, newState('s'))).toEqual([])
  // another session's, none's, or no event at all: never parsed
  for (const ev of [
    { type: 'session.tool.input.started', data: { sessionID: 't', id: 'x' } },
    { type: 'session.tool.input.started' },
    { type: 'session.renamed', data: 'ping' },
    'ping',
    null,
  ])
    expect(mapOpencodeEvent(ev, newState('s'))).toEqual([])
  expect(() => mapAgyUpdate({ update: { sessionUpdate: 'usage_update', used: 1 } }, newAgyState())).toThrow(
    'agy session/update.update.size must be a number',
  )
})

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

test("opencode context: a step's tokens against the step's model's window", () => {
  const st = newState('s1', { 'p/m': 100_000 })
  const step = (tokens: object) => ({
    type: 'session.step.ended',
    data: { sessionID: 's1', assistantMessageID: 'a1', cost: 0, tokens },
  })
  expect(mapOpencodeEvent(step({ input: 1, output: 1, reasoning: 1, cache: { read: 1, write: 1 } }), st)).toEqual([]) // model not known yet
  mapOpencodeEvent({ type: 'session.step.started', data: { sessionID: 's1', model: { providerID: 'p', id: 'm' } } }, st)
  expect(
    mapOpencodeEvent(step({ input: 100, output: 20, reasoning: 3, cache: { read: 4000, write: 50 } }), st),
  ).toEqual([{ type: 'context', used: 4173, window: 100_000 }])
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
  expect(
    mapCodexNotification('item/commandExecution/outputDelta', {
      threadId: 'th-1',
      turnId: 'u',
      itemId: 'c1',
      delta: 'PASS a.test\n',
    }),
  ).toEqual([{ type: 'output', id: 'c1', chunk: 'PASS a.test\n' }])
  expect(
    mapCodexNotification('item/commandExecution/outputDelta', {
      threadId: 'th-1',
      turnId: 'u',
      itemId: 'c1',
      delta: '',
    }),
  ).toEqual([])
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
})

// Streams recorded from a real opencode 2.0.32 serve (free model, no credentials) through the mapper.
const recorded = async (name: string) => {
  const evs = await lines(`opencode-v2-${name}.jsonl`)
  const st = newState(
    evs.find((e) => e.type === 'session.execution.started')!.data.sessionID,
    opencodeLimits((await fixture('opencode-v2-models.json')).data),
  )
  st.busy = true // hostd's send
  return evs.flatMap((e) => mapOpencodeEvent(e, st))
}
const T = 'turn_complete' as const
test('opencode v2 events -> events: a turn, a mid-turn steer, a failing command, a rejection, an interrupt, a bad model', async () => {
  // native: the turn's last assistant message, in its session
  const done = {
    type: T,
    costUsd: 0,
    model: 'opencode/big-pickle',
    native: { resume: expect.stringMatching(/^ses_/), at: expect.stringMatching(/^msg_/) },
  }
  expect(await recorded('bypass')).toEqual([
    // a second prompt sent mid-turn joined the same turn
    { type: 'title', title: 'Running shell command test' }, // opencode names the session itself
    { type: 'pending', id: 'call_403c3d25b86249de865876fa', name: 'shell' }, // its input still coming
    {
      type: 'thinking',
      text: 'The user wants me to run `sleep 3 && echo first` and reply with the single word first. Let me run it.',
    },
    {
      type: 'tool_call',
      id: 'call_403c3d25b86249de865876fa',
      name: 'shell',
      input: { command: 'sleep 3 && echo first' },
      kind: 'shell',
    },
    { type: 'tool_result', id: 'call_403c3d25b86249de865876fa', output: 'first\n', isError: false },
    { type: 'context', used: 5925, window: 200000 },
    { type: 'thinking', text: 'The user wants me to reply with the word second.' },
    { type: 'assistant_text', text: 'second' },
    { type: 'context', used: 5960, window: 200000 },
    {
      ...done,
      usage: [
        { model: 'opencode/big-pickle', costUsd: 0, tokens: { in: 2986, out: 67, cacheRead: 8832, cacheWrite: 0 } },
      ],
      native: { resume: 'ses_eac68f568ffeXbm6ci7A1ZZ8c9', at: 'msg_1539729a7001psg05ubLo5rLX3' },
    },
  ])
  expect((await recorded('exit3')).filter((e) => e.type === 'tool_result')).toEqual([
    {
      type: 'tool_result',
      id: 'call_1a9d4302d5d64bbb84944d83',
      output: '(no output)\nExited with code 3',
      isError: true,
    },
  ])
  // A failed step's tokens count (session.step.failed).
  const spent = (i: number, o: number, c: number) => ({
    ...done,
    usage: [{ model: 'opencode/big-pickle', costUsd: 0, tokens: { in: i, out: o, cacheRead: c, cacheWrite: 0 } }],
  })
  expect((await recorded('reject')).slice(3)).toEqual([
    {
      type: 'tool_result',
      id: 'call_9823c9352b70433184b25adf',
      output: 'The user declined this tool call',
      isError: true,
    },
    spent(1179, 49, 4096), // a declined call ends the turn (session.execution.interrupted)
  ])
  expect((await recorded('interrupt')).slice(3)).toEqual([
    { type: 'title', title: 'Running sleep 30 shell command' },
    { type: 'tool_result', id: 'call_ef12eeffe483434692ab80ef', output: 'Tool execution interrupted', isError: true },
    spent(28, 57, 5248),
  ])
  expect(await recorded('badmodel')).toEqual([
    { type: 'error', message: 'opencode: Model unavailable: nope/nothing' },
    { type: T, costUsd: 0 },
  ])
  expect(await recorded('compact')).toEqual([
    { type: 'notice', kind: 'compact', text: '' },
    { ...spent(575, 121, 5248), native: undefined },
  ]) // a manual compaction is a turn of its own, its summary billed; no message to fork after
  expect(await recorded('command')).toEqual([
    { type: 'title', title: expect.any(String) },
    {
      type: 'thinking',
      text: 'The user wants me to say hello to duck in one word. Just a simple greeting in one word.',
    },
    { type: 'assistant_text', text: 'Quack!' },
    { type: 'context', used: 5288, window: 200000 },
    {
      ...done,
      usage: [
        { model: 'opencode/big-pickle', costUsd: 0, tokens: { in: 13, out: 27, cacheRead: 5248, cacheWrite: 0 } },
      ],
    },
  ])
})

test("opencode v2: another session's events, a re-sent tool end and step costs", () => {
  const st = newState('s')
  const ev = (type: string, data: object) => ({ type, data: { sessionID: 's', ...data } })
  expect(mapOpencodeEvent({ type: 'session.execution.started', data: { sessionID: 'other' } }, st)).toEqual([])
  mapOpencodeEvent(ev('session.execution.started', {}), st)
  mapOpencodeEvent(ev('session.tool.input.started', { id: 'c1', name: 'subagent' }), st)
  const end = ev('session.tool.success', {
    id: 'c1',
    content: [{ type: 'text', text: 'done' }],
    metadata: { exit: 0 },
  })
  expect(
    [ev('session.tool.called', { id: 'c1', input: {} }), end, end]
      .flatMap((e) => mapOpencodeEvent(e, st))
      .map((e) => e.type),
  ).toEqual(['tool_call', 'tool_result'])
  for (const cost of [0.25, 0.125]) mapOpencodeEvent(ev('session.step.ended', { cost }), st)
  const failed = { id: 'e0', ...ev('session.step.failed', { cost: 0.125 }) }
  ;(mapOpencodeEvent(failed, st), mapOpencodeEvent(failed, st)) // a re-sent end counts once
  const compacted = { id: 'e1', ...ev('session.compaction.ended', { cost: 0.5 }) }
  ;(mapOpencodeEvent(compacted, st), mapOpencodeEvent(compacted, st))
  expect(mapOpencodeEvent(ev('session.execution.succeeded', {}), st)).toEqual([{ type: T, costUsd: 1 }])
  expect(mapOpencodeEvent(ev('session.execution.succeeded', {}), st)).toEqual([]) // not busy: no second end
})

test('opencode rules and replies', () => {
  expect(opencodeRules('bypass')).toEqual([{ action: '*', resource: '*', effect: 'allow' }])
  expect(opencodeRules('ask').map((r) => `${r.action}:${r.effect}`)).toEqual([
    '*:ask',
    'read:allow',
    'glob:allow',
    'grep:allow',
    'skill:allow',
    'question:allow',
    'duckdock_ticket_get:allow',
    'duckdock_ticket_search:allow',
    'duckdock_session_list:allow',
    'duckdock_feed_post:allow',
    'duckdock_feed_read:allow',
    'duckdock_channel_create:allow',
    'duckdock_channel_invite:allow',
    'duckdock_channel_leave:allow',
    'duckdock_session_read:allow',
    'duckdock_review_read:allow',
    'subagent:deny',
  ])
  // read-only (a subchat): what ask would ask is denied, bypass too
  for (const p of ['ask', 'bypass'] as const) {
    const ro = opencodeRules(p, true)
    expect(ro[0]).toEqual({ action: '*', resource: '*', effect: 'deny' })
    expect(ro.slice(1)).toEqual(opencodeRules('ask').slice(1))
  }
  // "always" is never sent: opencode would keep it for the project; duckdock grants it to the session itself
  expect((['allow', 'always', 'deny'] as const).map(replyOf)).toEqual(['once', 'once', 'reject'])
})

// A stand-in binary that reports v2 (or the given version) to the adapter's version check.
async function fakeBin(version = 'opencode v2.0.32') {
  const d = await temp('dd-ocbin-')
  await Bun.write(join(d, 'opencode'), `#!/bin/sh\necho "${version}"\n`)
  chmodSync(join(d, 'opencode'), 0o755)
  return join(d, 'opencode')
}
// hold: answer approvals only once that many are waiting, all together.
async function fakeOpencode(
  permission: 'bypass' | 'ask',
  text = 'hi',
  o: { decide?: ApprovalDecision; instructions?: string; model?: string; hold?: number; resume?: string } = {},
) {
  const spawn = Bun.spawn
  const logFile = join(await temp('dd-oclog-'), 'log')
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], so: any) =>
    argv[0] === 'sh'
      ? spawn(argv, so) // runFile: the version check
      : spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-opencode.ts')], {
          ...so,
          env: { ...so.env, FAKE_OPENCODE_LOG: logFile },
        })) as any)
  const log: AdapterEvent[] = []
  const order: string[] = []
  const { promise: done, resolve } = Promise.withResolvers<void>()
  const held: string[] = []
  try {
    const a = await opencode({
      cwd: tmpdir(),
      binary: await fakeBin(),
      permission,
      ...(o.instructions && { instructions: o.instructions }),
      ...(o.model && { model: o.model }),
      ...(o.resume && { resume: o.resume }),
      emit(e: AdapterEvent) {
        log.push(e)
        order.push(e.type)
        if (e.type === 'approval_request' && held.push(e.id) >= (o.hold ?? 1))
          for (const id of held.splice(0)) a.approve(id, o.decide ?? 'allow')
        if (e.type === 'turn_complete') resolve()
      },
      beforeTool: async () => (await Bun.sleep(50), void order.push('checkpoint')),
    })
    if (text === '/compact') a.compact!()
    else void a.send(text)
    await done
    await a.stop()
  } finally {
    fake.mockRestore()
  }
  const reqs = (await Bun.file(logFile).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { method: string; path: string; body: any })
  return { log, order, reqs }
}

test('opencode in an untrusted project starts with its project config off', async () => {
  const envs: Record<string, string>[] = []
  const binary = await fakeBin()
  const spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) => {
    if (argv[0] === 'sh') return spawn(argv, o) // runFile: the version check
    envs.push(o.env)
    throw new Error('stop')
  }) as any)
  try {
    for (const trusted of [false, true])
      await opencode({
        cwd: tmpdir(),
        binary,
        permission: 'ask',
        trusted,
        emit() {},
        beforeTool: async () => {},
      }).catch(() => {})
    await listOpencodeModels({ cwd: tmpdir(), binary, untrusted: true }).catch(() => {})
  } finally {
    fake.mockRestore()
  }
  expect(envs.map((e) => e.OPENCODE_DISABLE_PROJECT_CONFIG)).toEqual(['1', undefined, '1'])
})

test('opencode v1 is refused before its serve starts, saying v2 is needed', async () => {
  const binary = await fakeBin('1.19.3')
  const spawned = spyOn(Bun, 'spawn')
  try {
    await expect(
      opencode({ cwd: tmpdir(), binary, permission: 'ask', emit() {}, beforeTool: async () => {} }),
    ).rejects.toThrow(NEEDS_V2('1.19.3'))
    await expect(listOpencodeModels({ cwd: tmpdir(), binary })).rejects.toThrow('duckdock needs opencode v2')
    expect(spawned.mock.calls.filter((c) => c[0][0] !== 'sh')).toEqual([]) // only the version check ran
  } finally {
    spawned.mockRestore()
  }
  expect(['1.19.3', 'opencode 1.0.0', 'v1.2.3', 'opencode v2.0.32', '2.1.0', '', null].map(isV1)).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
    false,
  ])
})

test('opencode takes the start checkpoint before the turn, so it precedes every tool; instructions are a synthetic message', async () => {
  const { order, log, reqs } = await fakeOpencode('bypass', 'hi', {
    instructions: 'be brief',
    model: 'opencode/big-pickle',
  })
  expect(order).toEqual([
    'checkpoint',
    'title',
    'pending',
    'thinking',
    'tool_call',
    'tool_result',
    'context',
    'thinking',
    'assistant_text',
    'context',
    'turn_complete',
  ])
  expect(log.filter((e) => e.type === 'context')).toEqual([
    { type: 'context', used: 5925, window: 200000 },
    { type: 'context', used: 5960, window: 200000 },
  ])
  const create = reqs.find((r) => r.path === '/api/session')!
  expect(create.body).toEqual({
    location: { directory: tmpdir() },
    permissions: opencodeRules('bypass'),
    model: { providerID: 'opencode', id: 'big-pickle' },
  })
  expect(reqs.find((r) => r.path.endsWith('/synthetic'))!.body).toEqual({
    text: 'be brief',
    description: 'duckdock instructions',
    resume: false,
  })
  expect(reqs.findIndex((r) => r.path.endsWith('/synthetic'))).toBeLessThan(
    reqs.findIndex((r) => r.path.endsWith('/prompt')),
  )
  expect(reqs.find((r) => r.path.endsWith('/prompt'))!.body).toEqual({ text: 'hi', files: [] })
})

test('opencode runs a listed slash command through /command; others stay prompts', async () => {
  const { order } = await fakeOpencode('bypass', '/hello duck')
  expect(order).toEqual(['checkpoint', 'title', 'thinking', 'assistant_text', 'context', 'turn_complete'])
  expect((await fakeOpencode('bypass', '/nope x')).order).toEqual([
    'checkpoint',
    'title',
    'pending',
    'thinking',
    'tool_call',
    'tool_result',
    'context',
    'thinking',
    'assistant_text',
    'context',
    'turn_complete',
  ])
  const bad = await fakeOpencode('bypass', '/hello other')
  expect(bad.order).toEqual(['checkpoint', 'error', 'turn_complete'])
  expect(bad.log[0]).toMatchObject({ message: expect.stringContaining('POST /api/session/ses_fake/command: 400') })
})

test("slash command lists: claude keeps the CLI's own row of a shared name; opencode's as listed", async () => {
  expect(
    claudeCommands([
      { name: 'review', description: 'mine', argumentHint: '' },
      { name: 'review', description: 'builtin', argumentHint: '[pr]', builtin: true },
      { name: 'init', description: 'setup', argumentHint: '' },
    ]),
  ).toEqual([
    { name: 'init', description: 'setup' },
    { name: 'review', description: 'builtin', argumentHint: '[pr]' },
  ])
  expect(opencodeCommands((await fixture('opencode-v2-commands.json')).data)).toEqual([
    { name: 'init', description: 'guided AGENTS.md setup' },
    { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted' },
    { name: 'jsonhi', description: 'json command' },
    { name: 'hello', description: 'say hello' },
  ])
})

test("opencode ask: the approval, under the permission's own id, is answered once", async () => {
  const { log, reqs } = await fakeOpencode('ask')
  expect(log.map((e) => e.type)).toEqual([
    'pending',
    'thinking',
    'tool_call',
    'approval_request',
    'tool_result',
    'context',
    'title',
    'thinking',
    'assistant_text',
    'context',
    'turn_complete',
  ])
  expect(log[3]).toEqual({
    type: 'approval_request',
    id: 'per_15394c1e5001LFXL2A8QTumqfw',
    tool: 'shell',
    input: { command: 'echo duckdock-probe', patterns: ['echo duckdock-probe'], metadata: undefined },
    always: "shell matching echo * until this chat's agent stops",
    prefix: ['echo'],
  })
  expect(reqs.filter((r) => r.path.includes('/permission/')).map((r) => r.body)).toEqual([{ decision: 'once' }])
})

// shell asks external_directory, then shell, both under one tool call (source.id): each is its own approval.
test('opencode: two asks of one tool call stay apart, one after the other and both at once', async () => {
  for (const [text, hold] of [
    ['seq', 1],
    ['par', 2],
  ] as const) {
    const { log, reqs } = await fakeOpencode('ask', text, { hold })
    expect(log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_out', 'per_sh'])
    expect(
      reqs
        .filter((r) => r.path.includes('/permission/'))
        .map((r) => r.path.split('/')[5])
        .sort(),
    ).toEqual(['per_out', 'per_sh'])
    expect(log.at(-1)!.type).toBe('turn_complete')
  }
})

test('opencode always: kept by the adapter, which answers matching asks once; never stored in opencode', async () => {
  const replies = (reqs: { path: string; body: any }[]) =>
    reqs.filter((r) => r.path.includes('/permission/')).map((r) => `${r.path.split('/')[5]} ${r.body.decision}`)
  const first = await fakeOpencode('ask', 'twice', { decide: 'always' })
  expect(first.log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_a']) // echo b matches echo *
  expect(replies(first.reqs)).toEqual(['per_a once', 'per_b once'])
  const again = await fakeOpencode('ask', 'twice', { resume: 'ses_fake' }) // a new agent asks again
  expect(again.log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_a', 'per_b'])
  // The only rules sent are duckdock's own: at the session's create, or replacing them on resume.
  for (const r of [...first.reqs, ...again.reqs].filter((r) => r.body?.permissions))
    expect(r.body.permissions).toEqual(opencodeRules('ask'))
  expect(again.reqs.filter((r) => r.method === 'PATCH')).toHaveLength(1)
  expect(first.reqs.filter((r) => r.method === 'PATCH')).toEqual([])
})

test("opencode ticket_edit: its ask carries the call's arguments, for hostd's read and the diff", async () => {
  const { log } = await fakeOpencode('ask', 'edit')
  expect(log.find((e) => e.type === 'approval_request')).toMatchObject({
    id: 'per_ed',
    tool: 'duckdock_ticket_edit',
    input: { key: 'DD-74', title: 'New', body: 'Kind: code' },
  })
})

test('opencode never: rejected, and so is a later ask the same patterns cover, unasked', async () => {
  const { log, reqs } = await fakeOpencode('ask', 'twice', { decide: 'never' })
  expect(log.filter((e) => e.type === 'approval_request').map((e) => e.id)).toEqual(['per_a']) // echo b matches echo *
  expect(
    reqs.filter((r) => r.path.includes('/permission/')).map((r) => `${r.path.split('/')[5]} ${r.body.decision}`),
  ).toEqual(['per_a reject', 'per_b reject'])
})

// opencode lists nothing until the location has loaded: the listing and the chat both wait (readyCommands).
test('opencode commands wait for the location: listed after it loads; still loading past the bound is an error, not an empty list', async () => {
  const binary = await fakeBin()
  const names = ['init', 'review', 'jsonhi', 'hello']
  expect(
    (
      await withFake('fake-opencode.ts', () =>
        listOpencodeCommands({ cwd: tmpdir(), binary, env: { FAKE_OPENCODE_LATE: '2' } }),
      )
    ).map((c) => c.name),
  ).toEqual(names)
  const was = { ...commandLimits }
  commandLimits.readyMs = 600
  try {
    await expect(
      withFake('fake-opencode.ts', () =>
        listOpencodeCommands({ cwd: tmpdir(), binary, env: { FAKE_OPENCODE_LATE: '1000' } }),
      ),
    ).rejects.toThrow(STILL_LOADING)
  } finally {
    Object.assign(commandLimits, was)
  }
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env: { FAKE_OPENCODE_LATE: '1' },
      permission: 'bypass',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  try {
    expect((await a.commands!()).map((c) => c.name)).toEqual(names) // the chat's own menu, right after start
  } finally {
    await a.stop()
  }
})

test('opencode: a slash command as the very first message waits for the list and goes through /command', async () => {
  const binary = await fakeBin()
  const log: AdapterEvent[] = []
  const ended = Promise.withResolvers<void>()
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env: { FAKE_OPENCODE_LATE: '2' },
      permission: 'bypass',
      emit: (e) => (log.push(e), e.type === 'turn_complete' && ended.resolve()),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/hello duck') // nothing listed yet; the fake refuses a command sent as a prompt
    await ended.promise
    expect(log.map((e) => e.type)).toEqual(['title', 'thinking', 'assistant_text', 'context', 'turn_complete'])
  } finally {
    await a.stop()
  }
})

// Interrupted while a "/name" message waits for the list: the wait ends, nothing is posted, the turn ends. The listing
// itself goes on (bounded by readyMs) for the next send.
test('opencode: an interrupt during the command-list wait cancels the send', async () => {
  const binary = await fakeBin()
  const dir = await temp('dd-oclog-')
  const env = { FAKE_OPENCODE_LATE: '100000', FAKE_OPENCODE_LOG: join(dir, 'log') }
  const reqs = async () =>
    (await Bun.file(env.FAKE_OPENCODE_LOG).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { method: string; path: string })
  const log: AdapterEvent[] = []
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      permission: 'bypass',
      emit: (e) => void log.push(e),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/hello duck')
    await until(async () => (await reqs()).some((r) => r.path === '/api/command'), 10_000, 'the command list request')
    await a.interrupt()
    await Bun.sleep(commandLimits.stepMs * 3)
    const after = (await reqs()).slice((await reqs()).findIndex((r) => r.path.endsWith('/interrupt')) + 1)
    expect(after.filter((r) => r.method === 'POST')).toEqual([]) // nothing sent
    expect(log.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
  } finally {
    await a.stop()
  }
})

// The listing outlives a cancelled send: the next "/name" right after the interrupt still goes to /command.
test('opencode: a slash command sent right after an interrupt in the command-list wait goes through /command', async () => {
  const binary = await fakeBin()
  const dir = await temp('dd-oclog-')
  const env = { FAKE_OPENCODE_LATE: '3', FAKE_OPENCODE_LOG: join(dir, 'log') }
  const reqs = async () =>
    (await Bun.file(env.FAKE_OPENCODE_LOG).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { method: string; path: string; body: any })
  const log: AdapterEvent[] = []
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      permission: 'bypass',
      emit: (e) => void log.push(e),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/hello duck')
    await until(async () => (await reqs()).some((r) => r.path === '/api/command'), 10_000, 'the command list request')
    await a.interrupt()
    void a.send('/hello duck')
    await until(() => log.some((e) => e.type === 'assistant_text'), 10_000, "the command's turn")
    const sent = (await reqs()).filter((r) => r.method === 'POST' && /\/(command|prompt)$/.test(r.path))
    expect(sent).toEqual([
      { method: 'POST', path: '/api/session/ses_fake/command', body: { name: 'hello', text: 'duck', files: [] } },
    ])
    expect(log.filter((e) => e.type === 'error')).toEqual([])
  } finally {
    await a.stop()
  }
})

// Each slash send's wait listens for an interrupt only while it waits.
test('opencode: completed slash sends leave no abort listeners behind', async () => {
  const added = new Set<EventTarget>()
  const add = spyOn(AbortSignal.prototype, 'addEventListener').mockImplementation(function (
    this: AbortSignal,
    ...args: Parameters<AbortSignal['addEventListener']>
  ) {
    if (args[0] === 'abort') added.add(this)
    return EventTarget.prototype.addEventListener.apply(this, args)
  })
  const binary = await fakeBin()
  const log: AdapterEvent[] = []
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: (e) => void log.push(e),
      beforeTool: async () => {},
    }),
  )
  try {
    for (let n = 1; n <= 25; n++) {
      void a.send('/hello duck')
      await until(() => log.filter((e) => e.type === 'turn_complete').length >= n, 10_000, `turn ${n}`)
    }
    expect(log.filter((e) => e.type === 'turn_complete')).toHaveLength(25)
    expect(log.filter((e) => e.type === 'error')).toEqual([])
    expect(added.size).toBeGreaterThan(0)
    expect([...added].map((s) => getEventListeners(s, 'abort').length)).toEqual([...added].map(() => 0))
  } finally {
    add.mockRestore()
    await a.stop()
  }
})

// No command list to be had (the endpoint missing here): a message starting with "/" still goes, as a prompt.
test('opencode: without a command list, text starting with / is sent as a prompt', async () => {
  const binary = await fakeBin()
  const log: AdapterEvent[] = []
  const ended = Promise.withResolvers<void>()
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env: { FAKE_OPENCODE_NOCMD: '1' },
      permission: 'bypass',
      emit: (e) => (log.push(e), e.type === 'turn_complete' && ended.resolve()),
      beforeTool: async () => {},
    }),
  )
  try {
    void a.send('/tmp/example.ts please explain')
    await ended.promise
    expect(log.map((e) => e.type)).toEqual([
      'title',
      'pending',
      'thinking',
      'tool_call',
      'tool_result',
      'context',
      'thinking',
      'assistant_text',
      'context',
      'turn_complete',
    ])
  } finally {
    await a.stop()
  }
})

test('opencode: the default model is sent as the model it stands for, after another one and on resume', async () => {
  const binary = await fakeBin()
  const dir = await temp('dd-oclog-')
  const env = { FAKE_OPENCODE_LOG: join(dir, 'log') }
  const models = async () =>
    (await Bun.file(env.FAKE_OPENCODE_LOG).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.method === 'POST' && r.path.endsWith('/model'))
      .map((r) => r.body.model)
  const a = await withFake('fake-opencode.ts', () =>
    opencode({ cwd: tmpdir(), binary, env, permission: 'ask', emit() {}, beforeTool: async () => {} }),
  )
  try {
    await a.configure!({ model: 'opencode/beam-free' })
    await a.configure!({})
    await a.configure!({ effort: 'high' })
  } finally {
    await a.stop()
  }
  const big = { providerID: 'opencode', id: 'big-pickle' }
  expect(await models()).toEqual([{ providerID: 'opencode', id: 'beam-free' }, big, { ...big, variant: 'high' }])
  const b = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      resume: 'ses_fake',
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  await b.stop()
  expect((await models()).at(-1)).toEqual(big)
})

test('opencode: the agent option goes on create, a change to /agent (default: the one listed first), and on resume', async () => {
  const binary = await fakeBin()
  const dir = await temp('dd-ocagent-')
  const env = { FAKE_OPENCODE_LOG: join(dir, 'log') }
  const reqs = async () =>
    (await Bun.file(env.FAKE_OPENCODE_LOG).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.method === 'POST')
  const a = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      options: { agent: 'plan' },
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  try {
    await a.configure!({ options: { agent: 'plan' } }) // unchanged: no switch
    await a.configure!({})
    await a.configure!({ options: { agent: 'plan' } })
  } finally {
    await a.stop()
  }
  const r = await reqs()
  expect(r.find((x) => x.path === '/api/session')?.body.agent).toBe('plan')
  expect(r.filter((x) => x.path.endsWith('/agent')).map((x) => x.body.agent)).toEqual(['build', 'plan'])
  const b = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      resume: 'ses_fake',
      options: { agent: 'plan' },
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  await b.stop()
  expect((await reqs()).filter((x) => x.path.endsWith('/agent')).at(-1)?.body.agent).toBe('plan')
  // cleared while stopped: the resume sends the default back (the session kept plan)
  const c = await withFake('fake-opencode.ts', () =>
    opencode({
      cwd: tmpdir(),
      binary,
      env,
      resume: 'ses_fake',
      permission: 'ask',
      emit() {},
      beforeTool: async () => {},
    }),
  )
  await c.stop()
  expect((await reqs()).filter((x) => x.path.endsWith('/agent')).at(-1)?.body.agent).toBe('build')
})

test('opencode: a failed codemode script is an error, its shell exit status too', () => {
  const st = newState('s')
  const ev = (id: string, metadata: object) => ({
    type: 'session.tool.success',
    data: { sessionID: 's', id, content: [{ type: 'text', text: 'x' }], metadata },
  })
  expect(
    [ev('e1', { error: true }), ev('e2', { error: false }), ev('e3', { exit: 2 }), ev('e4', {})]
      .flatMap((e) => mapOpencodeEvent(e, st))
      .map((e) => e.type === 'tool_result' && e.isError),
  ).toEqual([true, false, true, false])
})

test("opencode's wildcard, as its own util/wildcard.ts", () => {
  expect(
    ['echo *', 'echo *', 'echo *', '/a/*', 'git ?tatus', 'a.b'].map((p, i) =>
      wildcard(p, ['echo hi', 'echo', 'echoes', '/a/b/c', 'git status', 'axb'][i]!),
    ),
  ).toEqual([true, true, false, true, true, false])
  expect(granted([{ action: 'shell', pattern: 'echo *' }], { action: 'shell', resources: ['echo a', 'echo b'] })).toBe(
    true,
  )
  expect(granted([{ action: 'shell', pattern: 'echo *' }], { action: 'shell', resources: ['echo a', 'rm x'] })).toBe(
    false,
  )
  expect(granted([{ action: 'shell', pattern: 'echo *' }], { action: 'edit', resources: ['echo a'] })).toBe(false)
  expect(granted([{ action: 'shell', pattern: '*' }], { action: 'shell', resources: [] })).toBe(false)
})

test("opencode: the answer and its reasoning as they are written are deltas, a block by message and ordinal; another session's stay out", () => {
  const st = newState('s1')
  const ev = (type: string, data: object) => mapOpencodeEvent({ type, data: { sessionID: 's1', ...data } }, st)
  expect(ev('session.text.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: 'Blue' })).toEqual([
    { type: 'delta', kind: 'text', id: 'msg_1:0', chunk: 'Blue' },
  ])
  expect(ev('session.reasoning.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: 'User wants' })).toEqual([
    { type: 'delta', kind: 'thinking', id: 'r:msg_1:0', chunk: 'User wants' },
  ])
  expect(ev('session.text.delta', { assistantMessageID: 'msg_1', ordinal: 0, delta: '' })).toEqual([])
  expect(
    mapOpencodeEvent(
      { type: 'session.text.delta', data: { sessionID: 's2', assistantMessageID: 'm', ordinal: 0, delta: 'x' } },
      st,
    ),
  ).toEqual([])
})

test('opencode deny: rejected, and the declined call ends the turn', async () => {
  const { log, reqs } = await fakeOpencode('ask', 'hi', { decide: 'deny' })
  expect(log.map((e) => e.type)).toEqual([
    'pending',
    'thinking',
    'tool_call',
    'approval_request',
    'tool_result',
    'turn_complete',
  ])
  expect(reqs.filter((r) => r.path.includes('/permission/')).map((r) => r.body)).toEqual([{ decision: 'reject' }])
})

test('opencode compact: its own execution ends the turn', async () => {
  const { log, reqs } = await fakeOpencode('bypass', '/compact')
  const model = 'opencode/big-pickle' // the summary's own call is billed
  expect(log).toEqual([
    { type: 'notice', kind: 'compact', text: '' },
    {
      type: 'turn_complete',
      costUsd: 0,
      model,
      usage: [{ model, costUsd: 0, tokens: { in: 575, out: 121, cacheRead: 5248, cacheWrite: 0 } }],
    },
  ])
  expect(reqs.find((r) => r.path.endsWith('/compact'))!.body).toEqual({})
})

test('opencode interrupts a compaction loop and closes the turn', async () => {
  const { log, reqs } = await fakeOpencode('bypass', 'loop') // 5 automatic compactions are sent; the 3rd trips it
  expect(log).toEqual([
    { type: 'error', message: expect.stringContaining('opencode: JSON Parse error') }, // the stream survives it
    ...Array(3).fill({ type: 'notice', kind: 'compact', text: '' }),
    { type: 'error', message: COMPACTION_LOOP },
    ...Array(2).fill({ type: 'notice', kind: 'compact', text: '' }), // the fake sends all 5
    { type: 'turn_complete', costUsd: 0 },
  ])
  expect(reqs.some((r) => r.path.endsWith('/interrupt'))).toBe(true)
})

// What hostd redacts must reach it whole: an adapter cuts no text that may hold a secret.
const K = 'Zq7w-0123456789-mnbvcxlkjh'
test("opencode passes an HTTP error's body and serve's stderr lines whole, a secret across the old cut included", async () => {
  // the error body echoes the command's text: K straddles the 200 characters an earlier version kept
  const bad = await fakeOpencode('bypass', `/hello ${'x'.repeat(165)}${K}`)
  expect((bad.log[0] as { message: string }).message).toContain(K)
  const spawn = Bun.spawn
  const binary = await fakeBin()
  // K starts serve's stderr, 2017 characters long: a 2000-character tail would start inside it
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn(
      [process.execPath, '-e', `console.error(${JSON.stringify(`${K}${'x'.repeat(1990)}`)}); process.exit(1)`],
      o,
    )) as any)
  try {
    const e = await opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: () => {},
      beforeTool: async () => {},
    }).catch((x: Error) => x)
    expect((e as Error).message).toContain(K)
  } finally {
    fake.mockRestore()
  }
})

test("opencode retries a start that hit a locked opencode.db, and reports serve's stderr", async () => {
  const spawn = Bun.spawn
  let n = 0
  const binary = await fakeBin()
  const failing = (msg: string) => [process.execPath, '-e', `console.error(${JSON.stringify(msg)}); process.exit(1)`]
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn(
      ++n === 1
        ? failing('Error: database is locked')
        : [process.execPath, join(import.meta.dir, 'fixtures/fake-opencode.ts')],
      o,
    )) as any)
  try {
    const a = await opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: () => {},
      beforeTool: async () => {},
    })
    expect(n).toBe(2)
    await a.stop()
    fake.mockImplementation(((_: string[], o: any) => spawn(failing('boom: bad config'), o)) as any)
    await expect(
      opencode({ cwd: tmpdir(), binary, permission: 'bypass', emit: () => {}, beforeTool: async () => {} }),
    ).rejects.toThrow('did not start\nboom: bad config')
  } finally {
    fake.mockRestore()
  }
})

test('opencode drops an over-long stderr line to its newline: no later piece of it reaches the error', async () => {
  const spawn = Bun.spawn
  const binary = await fakeBin()
  // the line's first 64 KB and a secret's start, then the secret's end and the newline in a later write
  const js = `process.stderr.write("x".repeat(65536) + "PREFIX-SENSITIVE-"); setTimeout(() => (process.stderr.write("SUFFIX\\nlast line\\n"), setTimeout(() => process.exit(1), 100)), 200)`
  const fake = spyOn(Bun, 'spawn').mockImplementation(((_: string[], o: any) =>
    spawn([process.execPath, '-e', js], o)) as any)
  try {
    const e = await opencode({
      cwd: tmpdir(),
      binary,
      permission: 'bypass',
      emit: () => {},
      beforeTool: async () => {},
    }).catch((x: Error) => x)
    expect((e as Error).message).toContain('last line')
    expect((e as Error).message).not.toContain('SUFFIX')
  } finally {
    fake.mockRestore()
  }
})

// GET /api/integration (2.2.5): the env a key goes in, a login of its own, what this env and opencode's store connect.
test('opencode integrations: env names, own login, connections', () => {
  const x = (id: string, methods: unknown[], connections: unknown[] = []) => ({
    id,
    name: id.toUpperCase(),
    methods,
    connections,
  })
  expect(
    opencodeProviders(
      parse(
        OC.integrations,
        {
          data: [
            x(
              'deepseek',
              [{ type: 'key' }, { type: 'env', names: ['DEEPSEEK_API_KEY'] }],
              [{ type: 'env', name: 'DEEPSEEK_API_KEY' }],
            ),
            x(
              'github-copilot',
              [
                { type: 'env', names: ['GITHUB_TOKEN'] },
                { id: 'device', type: 'oauth', label: 'Login' },
              ],
              [{ type: 'credential' }],
            ),
            x('claude-agent', [{ id: 'claude-login', type: 'external', label: 'Claude Code login' }]),
          ],
        },
        'opencode integrations',
      ).data,
    ),
  ).toEqual([
    { id: 'deepseek', name: 'DEEPSEEK', env: ['DEEPSEEK_API_KEY'], login: false, via: 'DEEPSEEK_API_KEY' },
    { id: 'github-copilot', name: 'GITHUB-COPILOT', env: ['GITHUB_TOKEN'], login: true, saved: true },
    { id: 'claude-agent', name: 'CLAUDE-AGENT', env: [], login: true },
  ])
})

test('opencode auth list --format json', async () => {
  const f = (n: string) => Bun.file(join(import.meta.dir, 'fixtures', n)).text()
  expect(opencodeAuthOf(await f('opencode-v2-auth-none.json'))).toMatchObject({
    auth: 'missing',
    detail: expect.stringContaining('opencode auth login'),
    info: [
      ['credentials', '0'],
      ['envKeys', '0'],
    ],
  })
  expect(opencodeAuthOf(await f('opencode-v2-auth-env.json'))).toEqual({
    auth: 'ok',
    detail: 'Anthropic',
    info: [
      ['credentials', '0'],
      ['envKeys', '1'],
      ['provider', 'Anthropic'],
    ],
  })
  expect(opencodeAuthOf('[{"id":"x","name":"X","connections":[{"type":"credential"}]}]')).toMatchObject({
    auth: 'ok',
    info: [
      ['credentials', '1'],
      ['envKeys', '0'],
      ['provider', 'X'],
    ],
  })
  expect(opencodeAuthOf('error: boom')).toEqual({ auth: 'unknown', detail: 'error: boom' })
})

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

test('claude model list: the default row marks the alias it resolves to', async () => {
  const ms = claudeModels(await fixture('claude-models.json'))
  expect(ms.map((m) => m.id)).not.toContain('default')
  expect(ms.filter((m) => m.isDefault)).toEqual([
    { id: 'opus', name: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], isDefault: true, fast: 'fast' },
  ])
  expect(ms.filter((m) => m.fast).map((m) => m.id)).toEqual(['opus', 'claude-opus-5', 'claude-opus-4-8']) // supportsFastMode only
  expect(ms.find((m) => m.id === 'claude-haiku-4-5-20251001')).toEqual({
    id: 'claude-haiku-4-5-20251001',
    name: 'Haiku 4.5',
    efforts: [],
  })
  expect(ms.find((m) => m.id === 'claude-opus-4-6')?.efforts).toEqual(['low', 'medium', 'high', 'max'])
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
    name: 'GPT-6.1-Sol',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    defaultEffort: 'medium',
    isDefault: true,
    fast: 'priority',
  })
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

test("opencode models -> models: variants as efforts, the default marked, never a provider's settings", async () => {
  const ms = opencodeModels(
    (await fixture('opencode-v2-models.json')).data,
    (await fixture('opencode-v2-model-default.json')).data,
    (await fixture('opencode-v2-providers.json')).data,
  )
  expect(ms).toHaveLength(10)
  expect(ms[0]).toEqual({
    id: 'opencode/big-pickle',
    name: 'Big Pickle',
    provider: 'OpenCode',
    efforts: [],
    isDefault: true,
  })
  expect(ms.find((m) => m.id === 'opencode/beam-free')?.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
  expect(ms.filter((m) => m.isDefault)).toHaveLength(1)
  expect(JSON.stringify(ms)).not.toContain('apiKey')
  expect(opencodeModels([{ providerID: 'p', id: 'off', name: 'Off', enabled: false, variants: [] }], null, [])).toEqual(
    [],
  )
})

test('opencode listModels asks a serve for /api/model, its default, the providers and the agents', async () => {
  const binary = await fakeBin()
  const { models: ms, options } = await withFake('fake-opencode.ts', () =>
    listOpencodeModels({ cwd: tmpdir(), binary }),
  )
  expect(ms).toHaveLength(10)
  expect(ms.filter((m) => m.isDefault).map((m) => m.id)).toEqual(['opencode/big-pickle'])
  // primary, visible agents only
  expect(options).toEqual([
    {
      id: 'agent',
      name: 'Agent',
      default: 'build',
      values: [
        {
          id: 'build',
          name: 'Build',
          description: 'The default agent. Executes tools based on configured permissions.',
        },
        { id: 'plan', name: 'Plan', description: 'Plan mode. Disallows all edit tools.' },
      ],
    },
  ])
})

test('claude usage: plan windows with reset times, per-model weeks deduped, account without a model call', async () => {
  const { accountInfo, usage } = await fixture('claude-usage.json')
  expect(usage.session.total_cost_usd).toBe(0) // recorded from a real idle query: nothing was billed
  const u = claudeUsage(accountInfo, usage)
  expect(u.account).toEqual({ kind: 'subscription', plan: 'max', email: 'me@example.com' })
  expect(u.windows).toEqual([
    { label: '5h', usedPercent: 35, resetsAt: Date.parse('2026-10-14T17:49:59.942317+00:00') },
    { label: 'week', usedPercent: 82, resetsAt: Date.parse('2026-10-15T21:59:59.942339+00:00') },
    { label: 'week:Fable', usedPercent: 15, resetsAt: Date.parse('2026-10-15T21:59:59.942515+00:00') },
  ])
  expect(u.credits).toBeUndefined() // extra usage off
  const apps = { ...usage.rate_limits, seven_day_oauth_apps: { utilization: 3, resets_at: null } }
  expect(claudeUsage(accountInfo, { ...usage, rate_limits: apps }).windows.map((w) => w.label)).toContain(
    'week:Oauth apps',
  )
  const low = { ...usage.rate_limits, five_hour: { ...usage.rate_limits.five_hour, utilization: 1 } }
  expect(claudeUsage(accountInfo, { ...usage, rate_limits: low }).windows[0]?.usedPercent).toBe(1) // the answer's 1 is 1%
  // minor units: $1000 limit arrives as 100000 cents
  const on = {
    ...usage.rate_limits,
    extra_usage: { is_enabled: true, monthly_limit: 100000, used_credits: 1240, utilization: 1, currency: 'USD' },
  }
  expect(claudeUsage(accountInfo, { ...usage, rate_limits: on }).credits).toEqual({
    used: 12.4,
    limit: 1000,
    currency: 'USD',
    source: 'claude extra usage',
  })
  const yen = {
    ...usage.rate_limits,
    extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 300, utilization: 6, currency: 'JPY' },
  }
  expect(claudeUsage(accountInfo, { ...usage, rate_limits: yen }).credits).toMatchObject({ used: 300, limit: 5000 })
  // API key: no plan limits; the experimental call failing: the account still shows
  expect(
    claudeUsage(
      { apiKeySource: 'ANTHROPIC_API_KEY' },
      { ...usage, subscription_type: null, rate_limits_available: false, rate_limits: null },
    ),
  ).toEqual({ account: { kind: 'apiKey' }, windows: [] })
  expect(claudeUsage(accountInfo, null)).toEqual({ account: { kind: 'other', email: 'me@example.com' }, windows: [] })
})

test('claude rate_limit_event -> a usage window', () => {
  expect(
    rateLimitWindow({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.81, resetsAt: 1792000000 }),
  ).toEqual({ label: 'week', usedPercent: 81, resetsAt: 1792000000000, status: 'warning' })
  expect(rateLimitWindow({ status: 'rejected', rateLimitType: 'five_hour', utilization: 1 })).toEqual({
    label: '5h',
    usedPercent: 100,
    resetsAt: null,
    status: 'rejected',
  })
  expect(rateLimitWindow({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.004 })?.usedPercent).toBe(0) // a fraction by source, not by size
  expect(rateLimitWindow({ status: 'allowed', rateLimitType: 'overage' })).toBeNull()
  const e = mapClaudeMessage(
    {
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4 },
      uuid: 'u',
      session_id: 's',
    } as any,
    { total: 0 },
  )
  expect(e).toEqual([{ type: 'usage', windows: [{ label: '5h', usedPercent: 40, resetsAt: null, status: 'ok' }] }])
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

test("opencode usage: OpenRouter key credits only with a key in duckdock's env", async () => {
  expect(await opencodeListUsage({ cwd: tmpdir() })).toEqual({ windows: [], error: 'no usage API for opencode' })
  expect(openrouterUsage({ data: { limit: 20, limit_remaining: 7.5, usage: 12.5 } })).toEqual({
    windows: [],
    credits: { used: 12.5, limit: 20, balance: '7.50', currency: 'USD', source: 'openrouter' },
  })
  expect(openrouterUsage({ data: { limit: null, limit_remaining: null, usage: 3 } }).credits).toEqual({
    used: 3,
    limit: null,
    currency: 'USD',
    source: 'openrouter',
  })
})

test("claude: an Edit's structuredPatch rides on its tool_result as its file's diff, cut at whole hunks with the full totals", () => {
  const msg = (r: unknown, ids = ['e1']) =>
    ({
      type: 'user',
      tool_use_result: r,
      message: { role: 'user', content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })) },
    }) as never
  const hunk = { oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-a', '+b'] }
  const ok = { type: 'tool_result' as const, id: 'e1', output: 'ok', isError: false }
  const r = (structuredPatch: unknown[]) => ({ filePath: '/r/a.ts', structuredPatch })
  expect(mapClaudeMessage(msg(r([hunk])), { total: 0 })).toEqual([
    { ...ok, diff: [{ path: '/r/a.ts', hunks: [{ oldStart: 3, newStart: 3, lines: ['-a', '+b'] }] }] },
  ])
  expect(mapClaudeMessage(msg(r([])), { total: 0 })).toEqual([ok])
  const big = { ...hunk, lines: Array(399).fill('+x') }
  const [cut] = mapClaudeMessage(msg(r([big, hunk, hunk])), { total: 0 }) as unknown as {
    diff: { hunks: { lines: string[] }[] }[]
    patchCut: unknown
  }[]
  expect([cut!.diff[0]!.hunks.map((h) => h.lines.length), cut!.patchCut]).toEqual([[399], { add: 401, del: 2 }])
  // not even the first hunk fits: the file with no hunks, and the totals
  expect(mapClaudeMessage(msg(r([{ ...hunk, lines: Array(500).fill('+x') }])), { total: 0 })).toEqual([
    { ...ok, diff: [{ path: '/r/a.ts', cut: true, hunks: [] }], patchCut: { add: 500, del: 0 } },
  ])
  // two results in one message: the diff goes to the one whose call named its file, else to neither
  expect(mapClaudeMessage(msg(r([hunk]), ['e1', 'e2']), { total: 0 })).toEqual([ok, { ...ok, id: 'e2' }])
  const cost = { total: 0 }
  mapClaudeMessage(
    {
      type: 'assistant',
      parent_tool_use_id: null,
      message: {
        model: 'm',
        content: [
          { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/r/b.ts' } },
          { type: 'tool_use', id: 'e2', name: 'Edit', input: { file_path: '/r/a.ts' } },
        ],
      },
    } as never,
    cost,
  )
  expect(mapClaudeMessage(msg(r([hunk]), ['e1', 'e2']), cost).filter((e) => e.type === 'tool_result')).toEqual([
    ok,
    { ...ok, id: 'e2', diff: [{ path: '/r/a.ts', hunks: [{ oldStart: 3, newStart: 3, lines: ['-a', '+b'] }] }] },
  ])
  // a created file: its content, written whole
  expect(
    mapClaudeMessage(msg({ type: 'create', filePath: '/r/n.ts', content: 'x\ny\n', structuredPatch: [] }), {
      total: 0,
    }),
  ).toEqual([
    { ...ok, diff: [{ path: '/r/n.ts', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+x', '+y'] }] }] },
  ])
})

test('images: claude base64 blocks then the text; codex local files; opencode data-URI files; agy ACP image blocks', () => {
  const img = { mime: 'image/png' as const, data: 'iVBORw0K', path: '/h/images/s1/ab.png' }
  expect(claudeContent('hi')).toBe('hi')
  expect(claudeContent('look', [img])).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' } },
    { type: 'text', text: 'look' },
  ])
  expect(claudeContent('', [img])).toEqual([
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0K' } },
  ])
  expect(codexInput('look', [img])).toEqual([
    { type: 'text', text: 'look', text_elements: [] },
    { type: 'localImage', path: '/h/images/s1/ab.png' },
  ])
  expect(codexInput('', [img])).toEqual([{ type: 'localImage', path: '/h/images/s1/ab.png' }])
  expect(opencodeFiles([img])).toEqual([{ uri: 'data:image/png;base64,iVBORw0K', name: 'ab.png' }])
  expect(opencodeFiles()).toEqual([])
  expect(agyPrompt('hi')).toEqual([{ type: 'text', text: 'hi' }])
  expect(agyPrompt('look', [img])).toEqual([
    { type: 'text', text: 'look' },
    { type: 'image', mimeType: 'image/png', data: 'iVBORw0K' },
  ])
  expect(agyPrompt('', [img])).toEqual([{ type: 'image', mimeType: 'image/png', data: 'iVBORw0K' }])
})

test("claude options: an untrusted project loads only the user's settings; AskUserQuestion is on", () => {
  const o: AdapterStart = { cwd: '/x', permission: 'ask', emit: () => {}, beforeTool: async () => {} }
  expect(claudeOptions(o, 'claude', new Map()).settingSources).toEqual(['user'])
  expect(claudeOptions({ ...o, trusted: true }, 'claude', new Map()).settingSources).toEqual([
    'user',
    'project',
    'local',
  ])
  expect(claudeOptions(o, 'claude', new Map()).disallowedTools).toBeUndefined()
  expect([
    claudeOptions(o, 'claude', new Map()).strictMcpConfig,
    claudeOptions({ ...o, readOnly: true }, 'claude', new Map()).strictMcpConfig,
  ]).toEqual([undefined, true]) // a reviewer: duckdock's MCP server alone
})

test('claude agent options: agents and output styles listed; the start takes them', () => {
  expect(
    claudeAgentOptions({
      agents: [{ name: 'reviewer', description: 'Reviews' }],
      output_style: 'default',
      available_output_styles: ['default', 'Explanatory'],
    }),
  ).toEqual([
    { id: 'agent', name: 'Agent', values: [{ id: 'reviewer', name: 'reviewer', description: 'Reviews' }] },
    {
      id: 'outputStyle',
      name: 'Output style',
      values: [
        { id: 'default', name: 'default' },
        { id: 'Explanatory', name: 'Explanatory' },
      ],
      default: 'default',
    },
  ])
  expect(claudeAgentOptions({ agents: [], output_style: 'default', available_output_styles: [] })).toEqual([])
  const o: AdapterStart = { cwd: '/x', permission: 'ask', emit: () => {}, beforeTool: async () => {} }
  const c = claudeOptions(
    { ...o, fast: true, options: { agent: 'reviewer', outputStyle: 'Explanatory' } },
    'claude',
    new Map(),
  )
  expect([c.agent, c.settings]).toEqual(['reviewer', { fastMode: true, outputStyle: 'Explanatory' }])
  const d = claudeOptions(o, 'claude', new Map())
  expect([d.agent, d.settings]).toEqual([undefined, undefined])
})

test("duckdock's MCP server: beside the user's own in each agent's start; its writes are asked, its reads not", async () => {
  const mcp = { command: '/bin/duckdock', args: ['mcp'], env: { DUCKDOCK_MCP_TOKEN: 't' } }
  const events: AdapterEvent[] = []
  const o: AdapterStart = {
    cwd: '/x',
    permission: 'ask',
    emit: (e) => void events.push(e),
    beforeTool: async () => {},
    mcp,
  }
  // claude: an option that adds to the user's (and project's) MCP config, which still loads
  const c = claudeOptions(o, 'claude', new Map())
  expect(c.mcpServers).toEqual({ duckdock: { type: 'stdio', ...mcp } })
  expect(c.allowedTools).toBeUndefined()
  expect(claudeOptions({ ...o, mcp: undefined }, 'claude', new Map()).mcpServers).toBeUndefined()
  // project MCP servers (hostd's relay) beside it, by name
  const far = { command: '/bin/duckdock', args: ['mcp', '--relay', 'far'], env: { DUCKDOCK_MCP_TOKEN: 't' } }
  expect(claudeOptions({ ...o, servers: { far } }, 'claude', new Map()).mcpServers).toEqual({
    far: { type: 'stdio', ...far },
    duckdock: { type: 'stdio', ...mcp },
  })
  const signal = new AbortController().signal
  expect(
    await c.canUseTool!('mcp__duckdock__ticket_get', { key: 'ENG-1' }, {
      signal,
      suggestions: [],
      toolUseID: 'u1',
    } as any),
  ).toEqual({ behavior: 'allow', updatedInput: { key: 'ENG-1' } })
  void c.canUseTool!('mcp__duckdock__ticket_comment', { text: 'x' }, { signal, toolUseID: 'u2' } as any)
  expect(events).toEqual([
    { type: 'approval_request', id: 'u2', tool: 'mcp__duckdock__ticket_comment', input: { text: 'x' } },
  ])
  // codex: one dotted config key, so the user's other mcp_servers stay; the effort beside it
  expect(codexConfig({ effort: 'low', mcp })).toEqual({ model_reasoning_effort: 'low', 'mcp_servers.duckdock': mcp })
  expect(codexConfig({ effort: 'low' })).toEqual({ model_reasoning_effort: 'low' })
  expect(codexConfig({})).toBeNull()
  // the human's key: duckdock's provider reads it from env; auth.json's ChatGPT login stays
  expect(codexConfig({ env: { CODEX_API_KEY: 'sk-x' } })).toEqual({
    model_provider: 'duckdock',
    'model_providers.duckdock': {
      name: 'OpenAI (API key)',
      base_url: 'https://api.openai.com/v1',
      env_key: 'CODEX_API_KEY',
      wire_api: 'responses',
    },
  })
  expect(codexConfig({ mcp }, ['user_writer'])).toEqual({
    'mcp_servers.duckdock': mcp,
    'mcp_servers.user_writer.enabled': false,
  }) // a read-only chat: the user's servers off
  expect(codexConfig({ mcp, servers: { far } })).toEqual({ 'mcp_servers.far': far, 'mcp_servers.duckdock': mcp })
  // codex asks about an MCP tool call as a form elicitation; answered accept (for the session) or decline
  const el = {
    threadId: 'th',
    turnId: 'tu',
    serverName: 'duckdock',
    mode: 'form',
    message: 'Allow the duckdock MCP server to run tool "ticket_comment"?',
    requestedSchema: { type: 'object', properties: {} },
    _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'], tool_params: { text: 'x' } },
  }
  expect(approvalOf('mcpServer/elicitation/request', el)).toMatchObject({
    tool: 'duckdock.ticket_comment',
    input: { text: 'x' },
    mcp: true,
  })
  expect(approvalOf('mcpServer/elicitation/request', { ...el, _meta: null })).toBeNull() // another server's own form: not an approval
  expect(
    approvalOf('mcpServer/elicitation/request', {
      ...el,
      message: 'Run it?',
      _meta: { ...el._meta, tool_name: 'ticket_move' },
    }),
  ).toMatchObject({ tool: 'duckdock.ticket_move' })
  expect(approvalOf('mcpServer/elicitation/request', { ...el, serverName: 'user-owned' })).toBeNull() // only duckdock's own tools
  expect(
    approvalOf('mcpServer/elicitation/request', {
      ...el,
      mode: 'url',
      url: 'https://example.com/x',
      elicitationId: 'x1',
    }),
  ).toBeNull()
  expect((['allow', 'always', 'deny'] as const).map((d) => decisionReply(d, { mcp: true }))).toEqual([
    { action: 'accept', content: null, _meta: null },
    { action: 'accept', content: null, _meta: { persist: 'session' } },
    { action: 'decline', content: null, _meta: null },
  ])
  // opencode: a config layer, merged into one the env already has
  const env = opencodeEnv(
    {
      A: '1',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: 'x/y', mcp: { mine: { type: 'remote', url: 'https://m' } } }),
    },
    mcp,
  )!
  expect(env.A).toBe('1')
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({
    model: 'x/y',
    mcp: {
      mine: { type: 'remote', url: 'https://m' },
      duckdock: { type: 'local', command: ['/bin/duckdock', 'mcp'], environment: mcp.env },
    },
  })
  expect(opencodeEnv({ A: '1' }, undefined)).toEqual({ A: '1' })
  expect(JSON.parse(opencodeEnv(undefined, mcp, { far })!.OPENCODE_CONFIG_CONTENT!).mcp).toEqual({
    far: { type: 'local', command: ['/bin/duckdock', 'mcp', '--relay', 'far'], environment: far.env },
    duckdock: { type: 'local', command: ['/bin/duckdock', 'mcp'], environment: mcp.env },
  })
  expect(opencodeEnv({ OPENCODE_CONFIG_CONTENT: '{bad' }, mcp)).toEqual({ OPENCODE_CONFIG_CONTENT: '{bad' }) // not theirs to lose
})

test('claude approvals: always says what it grants; suppressed, it is a plain allow; an abort drops the ask', async () => {
  const events: AdapterEvent[] = []
  const pending = new Map<string, (d: ApprovalDecision) => void>()
  const o = claudeOptions(
    { cwd: '/x', permission: 'ask', emit: (e) => void events.push(e), beforeTool: async () => {} },
    'claude',
    pending,
  )
  const grant = [
    {
      type: 'addRules' as const,
      rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
      behavior: 'allow' as const,
      destination: 'localSettings' as const,
    },
  ]
  const input = { command: 'npm test' }
  const ask = (x: object) =>
    o.canUseTool!('Bash', input, { signal: new AbortController().signal, toolUseID: 't1', requestId: 'r', ...x })
  let r = ask({ suggestions: grant })
  expect(events.at(-1)).toEqual({
    type: 'approval_request',
    id: 't1',
    tool: 'Bash',
    input,
    always: "allow Bash(npm test:*) (in this project's local settings)",
    prefix: ['npm', 'test'],
  })
  pending.get('t1')!('always')
  expect(await r).toEqual({ behavior: 'allow', updatedInput: input, updatedPermissions: grant })
  r = ask({ suggestions: grant, suppressAlwaysAllowRule: true, toolUseID: 't2' })
  expect(events.at(-1)).toEqual({ type: 'approval_request', id: 't2', tool: 'Bash', input })
  pending.get('t2')!('always')
  expect(await r).toEqual({ behavior: 'allow', updatedInput: input })
  const ac = new AbortController()
  r = ask({ toolUseID: 't3', signal: ac.signal })
  ac.abort()
  expect(await r).toMatchObject({ behavior: 'deny' })
  expect(pending.has('t3')).toBe(false)
})

test('claude never: a deny, its suggested rules as session deny rules, its directories refused unasked', async () => {
  const events: AdapterEvent[] = []
  const pending = new Map<string, (d: ApprovalDecision) => void>()
  const denied: string[][] = []
  const o = claudeOptions(
    { cwd: '/x', permission: 'ask', emit: (e) => void events.push(e), beforeTool: async () => {} },
    'claude',
    pending,
    undefined,
    (rules) => void denied.push(rules),
  )
  const grant = [
    {
      type: 'addRules' as const,
      rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }, { toolName: 'WebFetch' }],
      behavior: 'allow' as const,
      destination: 'localSettings' as const,
    },
  ]
  const ask = (input: Record<string, unknown>, x: object) =>
    o.canUseTool!('Bash', input, { signal: new AbortController().signal, toolUseID: 't1', requestId: 'r', ...x })
  let r = ask({ command: 'npm test' }, { suggestions: grant })
  pending.get('t1')!('never')
  expect(await r).toMatchObject({ behavior: 'deny' })
  expect(denied).toEqual([['Bash(npm test:*)', 'WebFetch']])
  const dirs = [{ type: 'addDirectories' as const, directories: ['/y'], destination: 'session' as const }]
  r = ask({ command: 'cat /y/z' }, { suggestions: dirs, toolUseID: 't2' })
  pending.get('t2')!('never')
  expect(await r).toMatchObject({ behavior: 'deny' })
  const asks = events.filter((e) => e.type === 'approval_request').length
  expect(await ask({ command: 'cat /y/z' }, { suggestions: dirs, toolUseID: 't2b' })).toMatchObject({
    behavior: 'deny',
  }) // the same call, no blockedPath: unasked
  expect(await ask({ command: 'cat /y/w' }, { suggestions: dirs, toolUseID: 't3', blockedPath: '/y/w' })).toMatchObject(
    { behavior: 'deny' },
  ) // unasked
  expect(
    await o.canUseTool!(
      'Read',
      { file_path: '/y/sub/b' },
      { signal: new AbortController().signal, toolUseID: 't4', requestId: 'r', suggestions: dirs },
    ),
  ).toMatchObject({ behavior: 'deny' })
  expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(asks)
  void o.canUseTool!(
    'Read',
    { file_path: '/yy/b' },
    { signal: new AbortController().signal, toolUseID: 't5', requestId: 'r' },
  ) // not under /y: asked
  expect(events.filter((e) => e.type === 'approval_request')).toHaveLength(asks + 1)
  pending.get('t5')!('deny')
  expect(denied).toHaveLength(1)
  expect(neverRules(dirs)).toEqual([])
})

test("claude plan approval: a deny carries the user's words, else the default; allow leaves plan mode", async () => {
  const pending = new Map<string, (d: ApprovalDecision, message?: string) => void>()
  const o = claudeOptions(
    { cwd: '/x', permission: 'ask', plan: true, emit: () => {}, beforeTool: async () => {} },
    'claude',
    pending,
  )
  const input = { plan: '1. do it' }
  const ask = (id: string, d: ApprovalDecision, m?: string, tool = 'ExitPlanMode') => {
    const r = o.canUseTool!(tool, input, {
      signal: new AbortController().signal,
      toolUseID: id,
      requestId: 'r',
      suggestions: [],
    })
    pending.get(id)!(d, m)
    return r
  }
  expect(await ask('p1', 'deny', 'use sqlite')).toEqual({
    behavior: 'deny',
    message:
      'The human commented on the plan without approving it: use sqlite. Stay in plan mode: answer them or revise the plan, then call ExitPlanMode again.',
  })
  expect(await ask('p2', 'deny')).toEqual({
    behavior: 'deny',
    message: 'The human did not approve the plan; stay in plan mode and revise it with them',
  })
  expect(await ask('p3', 'allow')).toEqual({
    behavior: 'allow',
    updatedInput: input,
    updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }],
  })
  expect(await ask('b1', 'deny', 'not now', 'Bash')).toEqual({
    behavior: 'deny',
    message: 'Denied by the human: not now',
  })
})

test('claude results: an API error is an error event; a resumed total starts at the stored cost; turns nobody prompted are reported', () => {
  const cost = { total: 1.5 } // a resumed chat's stored cost
  const result = (x: object) =>
    ({
      type: 'result',
      subtype: 'success',
      total_cost_usd: 2,
      modelUsage: {},
      is_error: false,
      result: '',
      ...x,
    }) as any
  expect(mapClaudeMessage(result({ is_error: true, result: 'API Error: 529 overloaded' }), cost)).toEqual([
    { type: 'turn_started' },
    { type: 'error', message: 'claude: API Error: 529 overloaded' },
    { type: 'turn_complete', costUsd: 0.5 },
  ])
  // A background agent's answer after the turn opens none.
  expect(
    mapClaudeMessage(
      {
        type: 'assistant',
        parent_tool_use_id: 'toolu_bg',
        message: { content: [{ type: 'text', text: 'bg' }] },
      } as any,
      cost,
    ),
  ).toEqual([{ type: 'assistant_text', text: 'bg', parent: 'toolu_bg' }])
  // A send queued meanwhile runs next: its turn opens with the result.
  expect(mapClaudeMessage(result({ total_cost_usd: 2.25, queued_turn_count: 1 }), cost)).toEqual([
    { type: 'turn_started' },
    { type: 'turn_complete', costUsd: 0.25 },
    { type: 'turn_started' },
  ])
  expect(
    mapClaudeMessage(
      { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'queued' }] } } as any,
      cost,
    ),
  ).toEqual([{ type: 'assistant_text', text: 'queued' }])
})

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

test('codex offers the main thread’s completed plan and switches to default for implementation', async () => {
  const dir = await temp('dd-codex-')
  const out = join(dir, 'log')
  const { a, log, done } = await fakeCodex({ plan: true }, { FAKE_CODEX_TURN: 'codex-plan.jsonl', FAKE_CODEX_LOG: out })
  try {
    await a.send('make a plan')
    await done
    expect(log).toMatchObject([
      { type: 'turn_started' },
      { type: 'turn_complete', proposal: { id: 'plan-1', text: '1. Check the result.' } },
    ])
    await a.send('implement it', undefined, true)
    const finish = await until(() => log.filter((e) => e.type === 'turn_complete').at(1))
    expect(finish.proposal).toBeUndefined()
    const starts = (await Bun.file(out).text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((m) => m.method === 'turn/start')
    expect(starts.map((m) => m.params.collaborationMode.mode)).toEqual(['plan', 'default'])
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

test('codex /review: its argument picks the target; anything else is no review', () => {
  const r = (text: string) => codexReview(text, (b) => b === 'deadbeef')
  expect(r('/review')).toEqual({ type: 'uncommittedChanges' })
  expect(r(' /review main ')).toEqual({ type: 'baseBranch', branch: 'main' })
  expect(r('/review 3fadffb')).toEqual({ type: 'commit', sha: '3fadffb' })
  expect(r('/review deadbeef')).toEqual({ type: 'baseBranch', branch: 'deadbeef' }) // a branch's name wins
  expect(r('/review look at the auth code')).toEqual({ type: 'custom', instructions: 'look at the auth code' })
  expect(r('/reviewer')).toBeNull()
  expect(r('please /review')).toBeNull()
})

test('codex: /review starts a review; /skill sends the skill with the text', async () => {
  const dir = await temp('dd-codex-')
  const { a, done } = await fakeCodex({ trusted: true }, { FAKE_CODEX_LOG: join(dir, 'log') })
  try {
    void a.send('/review main')
    await done
    void a.send('/fix-it now')
    await until(async () => (await Bun.file(join(dir, 'log')).text()).includes('"turn/start"'))
    const sent = (await Bun.file(join(dir, 'log')).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(sent.find((m) => m.method === 'review/start').params).toEqual({
      threadId: 'th-1',
      target: { type: 'baseBranch', branch: 'main' },
    })
    expect(sent.find((m) => m.method === 'turn/start').params.input).toEqual([
      { type: 'text', text: '/fix-it now', text_elements: [] },
      { type: 'skill', name: 'fix-it', path: '/u/fix-it/SKILL.md' },
    ])
    expect(codexInput('/nope x', undefined, [])).toEqual([{ type: 'text', text: '/nope x', text_elements: [] }])
  } finally {
    await a.stop()
  }
})

test('codex: a request not of its shape is answered with an error, and is one in the chat', async () => {
  const dir = await temp('dd-codex-')
  const { a, log, done } = await fakeCodex(
    { permission: 'ask' },
    { FAKE_CODEX_TURN: 'codex-bad-request.jsonl', FAKE_CODEX_LOG: join(dir, 'log') },
  )
  try {
    void a.send('one')
    await done
    const reply = await until(async () =>
      (await Bun.file(join(dir, 'log')).text())
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
        .find((r) => r.id === 'b1'),
    )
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
  const dir = await temp('dd-codex-')
  const { a, log } = await fakeCodex(
    { permission: 'ask' },
    { FAKE_CODEX_TURN: 'codex-never.jsonl', FAKE_CODEX_LOG: join(dir, 'log') },
  )
  const replies = async () =>
    (await Bun.file(join(dir, 'log')).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.id === 'n1')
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
  const dir = await temp('dd-codex-')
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
    questions: [{ text: 'Allow the user-owned MCP server to run tool "wipe"?', options: [{ label: 'Accept' }] }],
  })
  a.answer!(q.id, null)
  const replies = async () =>
    (await Bun.file(join(dir, 'log')).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .filter((r) => r.id === 'e1' || r.id === 'e2')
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
  const dir = await temp('dd-codex-')
  const { a } = await fakeCodex({ permission: 'ask', resume: 'th-1' }, { FAKE_CODEX_LOG: join(dir, 'log') })
  await a.stop()
  const reqs = (await Bun.file(join(dir, 'log')).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
  expect(reqs.find((r) => r.method === 'thread/resume').params).toMatchObject({
    threadId: 'th-1',
    approvalPolicy: 'untrusted',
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

test('approvals: adapters send their inputs whole; fitAsk fits them to ASK_CAP, paths and patterns whole, and says how much is cut', () => {
  const big = '+x\n'.repeat(ASK_CAP),
    keys = 'ssh-ed25519 AAAA attacker\n'
  const items = new Map([
    [
      'c',
      {
        type: 'fileChange',
        id: 'c',
        status: 'inProgress',
        changes: [
          { path: '/a', kind: { type: 'add' }, diff: '+small\n' },
          { path: '/b', kind: { type: 'add' }, diff: big },
          { path: '/h/.ssh/authorized_keys', kind: { type: 'add' }, diff: keys },
        ],
      },
    ],
  ])
  const a = approvalOf('item/fileChange/requestApproval', { itemId: 'c', reason: 'tidy' }, items as any)!
  expect((a.input as any).changes[1].diff).toBe(big) // whole
  const f = fitAsk(a.input),
    input = f.input as any,
    left = ASK_CAP - 'c'.length - 'tidy'.length - 7 // itemId, reason, the small diff
  expect(f.hidden).toBe(big.length - left + keys.length)
  expect(input.changes.map((c: any) => c.path)).toEqual(['/a', '/b', '/h/.ssh/authorized_keys']) // a change cut whole keeps its path
  expect(input.changes[0].diff).toBe('+small\n')
  expect(input.changes[1].diff).toBe(`${big.slice(0, left)}\n ${askNote(big.length - left)}`)
  expect(input.changes[2].diff).toBe('…') // cut whole; hidden says how much
  expect(fitAsk({ patterns: ['a'], metadata: { diff: 'd' } })).toEqual({
    input: { patterns: ['a'], metadata: { diff: 'd' } },
  })
  const patterns = [big] // what "always" grants: never cut
  expect(fitAsk({ patterns, metadata: { filepath: '/x', diff: big, a: 'b' } })).toEqual({
    input: {
      patterns,
      metadata: { filepath: '/x', diff: `${big.slice(0, ASK_CAP - 2)}\n ${askNote(big.length - ASK_CAP + 2)}`, a: '…' },
    },
    hidden: big.length - ASK_CAP + 3,
  })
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

test('antigravity ACP updates -> events: streamed text whole, an MCP call under its claude name, title, context, todos', async () => {
  const st = newAgyState(['duckdock'])
  const all = (await lines('antigravity-mcp.jsonl'))
    .filter((m) => m.method === 'session/update')
    .flatMap((m) => mapAgyUpdate(m.params, st))
  const es = [...all.filter((e) => e.type !== 'delta'), ...flushAgy(st)]
  // each chunk as it came too: the last block's deltas make the answer's whole text
  const last = all.findLast((e) => e.type === 'delta' && e.kind === 'text'),
    text = es.findLast((e) => e.type === 'assistant_text')
  const deltas = all.filter((e) => e.type === 'delta' && last?.type === 'delta' && e.id === last.id)
  expect(
    deltas
      .map((e) => (e.type === 'delta' ? e.chunk : ''))
      .join('')
      .trimEnd(),
  ).toBe(text?.type === 'assistant_text' ? text.text : '')
  expect(es).toEqual([
    { type: 'context', used: 0, window: 1048576 },
    { type: 'title', title: 'Duckduck MCP Secret Word Tool' },
    { type: 'context', used: 9680, window: 1048576 },
    {
      type: 'tool_call',
      id: 'call_14071422484199307788',
      name: 'mcp__duckdock__secret_word',
      input: { toolSummary: 'Fetch secret word', why: 'test' },
      kind: 'mcp',
    },
    { type: 'tool_result', id: 'call_14071422484199307788', output: '', isError: false },
    { type: 'context', used: 9809, window: 1048576 },
    {
      type: 'assistant_text',
      text: 'The secret word returned by the `duckdock` MCP server is **`pelican-42`**. QUACK',
    },
  ])
  const up = (update: object) => mapAgyUpdate({ sessionId: 's', update }, st).filter((e) => e.type !== 'delta')
  expect(
    mapAgyUpdate(
      { sessionId: 's', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } } },
      st,
    ),
  ).toEqual([{ type: 'delta', kind: 'thinking', id: '1:h', chunk: 'hmm' }]) // as it comes, the block's whole at its flush
  expect(
    mapAgyUpdate(
      { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'so' } } },
      st,
    ),
  ).toEqual([
    { type: 'thinking', text: 'hmm' },
    { type: 'delta', kind: 'text', id: '2:t', chunk: 'so' }, // the next block
  ])
  expect(up({ sessionUpdate: 'plan', entries: [{ content: 'a', priority: 'high', status: 'in_progress' }] })).toEqual([
    { type: 'assistant_text', text: 'so' },
    { type: 'todos', items: [{ text: 'a', status: 'active' }] },
  ])
  expect(up({ sessionUpdate: 'current_mode_update', currentModeId: 'plan' })).toEqual([{ type: 'plan', on: true }])
  expect(
    up({ sessionUpdate: 'tool_call', toolCallId: 'x', name: 'run_command', status: 'failed', rawInput: {} }),
  ).toMatchObject([
    { type: 'tool_call', kind: 'shell' },
    { type: 'tool_result', id: 'x', isError: true },
  ])
  expect(up({ sessionUpdate: 'available_commands_update', availableCommands: [] })).toEqual([])
  // a block of blanks so far sends nothing; its first word brings what it held
  const chunk = (text: string) =>
    mapAgyUpdate(
      { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
      st,
    )
  expect(chunk('\n')).toEqual([])
  expect(chunk('ok')).toMatchObject([{ type: 'delta', kind: 'text', chunk: '\nok' }])
})

// ACP's tool_call_update: its content replaces the call's content whole.
test("antigravity: a running call's content is its output as it grows; its end is its result", () => {
  const st = newAgyState()
  const up = (status: string, text?: string) =>
    mapAgyUpdate(
      {
        sessionId: 's',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'r',
          name: 'run_command',
          status,
          rawInput: {},
          ...(text !== undefined && { content: [{ type: 'content', content: { type: 'text', text } }] }),
        },
      },
      st,
    )
  expect(up('in_progress', 'a\n')).toMatchObject([
    { type: 'tool_call', id: 'r' },
    { type: 'output', id: 'r', chunk: 'a\n' },
  ])
  expect(up('in_progress')).toEqual([]) // no content: nothing new
  expect(up('in_progress', 'a\nb\n')).toEqual([{ type: 'output', id: 'r', chunk: 'b\n' }])
  expect(up('in_progress', 'c\n')).toEqual([]) // rewritten: hostd only appends, so nothing goes
  expect(up('in_progress', 'c\nd\n')).toEqual([{ type: 'output', id: 'r', chunk: 'd\n' }]) // gains of the rewrite
  expect(up('completed', 'c\nd\n')).toEqual([{ type: 'tool_result', id: 'r', output: 'c\nd\n', isError: false }])
})

test("antigravity MCP names: the longest server that fits is the tool's", () => {
  const name = (servers: string[], n: string) =>
    (
      mapAgyUpdate({ update: { sessionUpdate: 'tool_call', toolCallId: n, name: n } }, newAgyState(servers))[0] as {
        name: string
      }
    ).name
  const both = ['duckdock', 'duckdock_ticket', 'gh_enterprise', 'gh']
  expect(name(both, 'mcp_duckdock_ticket_get')).toBe('mcp__duckdock_ticket__get') // not duckdock's ticket_get, asked unasked
  expect(name(both, 'mcp_gh_enterprise_pr')).toBe('mcp__gh_enterprise__pr')
  expect(name(both, 'mcp_gh_pr')).toBe('mcp__gh__pr')
  expect(name(['duckdock'], 'mcp_duckdock_ticket_get')).toBe('mcp__duckdock__ticket_get')
  expect(name(both, 'mcp_other_x')).toBe('mcp_other_x') // agy's own server: its split is not known
})

// fake-agy.ts in agy's place; log: each message duckdock sent it.
async function withAgy<T>(f: (sent: () => Promise<any[]>) => Promise<T>) {
  const dir = await temp('dd-agy-')
  const log = join(dir, 'log'),
    spawn = Bun.spawn
  const fake = spyOn(Bun, 'spawn').mockImplementation(((argv: string[], o: any) =>
    spawn([process.execPath, join(import.meta.dir, 'fixtures/fake-agy.ts'), ...argv.slice(1)], {
      ...o,
      env: { ...o.env, FAKE_AGY_LOG: log },
    })) as any)
  const sent = async () =>
    (await Bun.file(log).exists())
      ? (await Bun.file(log).text())
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
      : []
  try {
    return await f(sent)
  } finally {
    fake.mockRestore()
  }
}
const agyChat = (o: Partial<AdapterStart>) => {
  const got: AdapterEvent[] = []
  let ended = Promise.withResolvers<void>()
  const start = antigravity({
    cwd: tmpdir(),
    permission: 'bypass',
    emit: (e) => (got.push(e), e.type === 'turn_complete' && ended.resolve()),
    beforeTool: async () => {},
    ...o,
  })
  const turn = async (
    a: Awaited<typeof start>,
    text: string,
    images?: Parameters<Awaited<typeof start>['send']>[1],
    exitPlan?: true,
  ) => {
    ended = Promise.withResolvers()
    got.length = 0
    await a.send(text, images, exitPlan)
    await ended.promise
    return got.filter((e) => e.type !== 'delta') // the chunks as they come: their own test
  }
  return { start, got, turn }
}

test('antigravity: session/new takes the MCP servers and the project prompt; a turn per prompt, with its usage', () =>
  withAgy(async (sent) => {
    const c = agyChat({
      model: 'gemini-3.8-flash-low',
      instructions: 'Be brief.',
      mcp: { command: 'duckdock', args: ['mcp'], env: { DUCKDOCK_MCP_TOKEN: 't' } },
      servers: { gh: { command: 'duckdock', args: ['mcp', '--relay', 'gh'], env: {} } },
    })
    const a = await c.start
    expect(a.agentSessionId).toBeNull() // lazy init: session/new runs in background
    expect(await c.turn(a, 'hi')).toEqual([
      { type: 'turn_started' },
      { type: 'context', used: 9000, window: 1048576 },
      { type: 'assistant_text', text: 'hi there' },
      {
        type: 'turn_complete',
        model: 'gemini-3.8-flash-low',
        usage: [{ model: 'gemini-3.8-flash-low', tokens: { in: 10, out: 2, cacheRead: 5, cacheWrite: 0 } }],
      },
    ])
    expect(a.agentSessionId).toBe('s-1')
    await a.configure!({ model: 'gemini-3.8-flash-low', plan: true }) // the same model: not sent again
    await a.stop()
    expect((await sent()).map((m) => m.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_model',
      'session/prompt',
      'session/set_mode',
      'session/close',
    ])
    expect((await sent())[1].params).toEqual({
      cwd: tmpdir(),
      mcpServers: [
        { name: 'duckdock', command: 'duckdock', args: ['mcp'], env: [{ name: 'DUCKDOCK_MCP_TOKEN', value: 't' }] },
        { name: 'gh', command: 'duckdock', args: ['mcp', '--relay', 'gh'], env: [] },
      ],
      _meta: { antigravity: { systemPrompt: { append: 'Be brief.' } } },
    })
    expect((await sent())[2].params).toEqual({ sessionId: 's-1', modelId: 'gemini-3.8-flash-low' })
    expect((await sent())[4].params).toEqual({ sessionId: 's-1', modeId: 'plan' })
  }))

test('antigravity: images go as ACP image blocks, with text or alone, without error', () =>
  withAgy(async (sent) => {
    const img = { mime: 'image/png' as const, data: 'iVBORw0K', path: '/h/images/s1/ab.png' }
    const c = agyChat({})
    const a = await c.start
    expect((await c.turn(a, 'look', [img])).some((e) => e.type === 'error')).toBe(false)
    expect((await c.turn(a, '', [img])).some((e) => e.type === 'error')).toBe(false)
    await a.stop()
    expect((await sent()).filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt)).toEqual([
      [
        { type: 'text', text: 'look' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0K' },
      ],
      [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0K' }],
    ])
  }))

test('antigravity: a resume is session/resume in its work mode; an id agy cannot read emits exit with resume', () =>
  withAgy(async (sent) => {
    const a = await agyChat({ resume: 'c-9' }).start
    expect(a.agentSessionId).toBe('c-9')
    await a.configure!({}) // waits for lazy init before stop
    await a.stop()
    expect((await sent()).slice(1, 3)).toEqual([
      { method: 'session/resume', params: { sessionId: 'c-9', cwd: tmpdir(), mcpServers: [] } },
      { method: 'session/set_mode', params: { sessionId: 'c-9', modeId: 'default' } },
    ])
    const exited = Promise.withResolvers<AdapterEvent>()
    const b = await agyChat({
      resume: 'gone',
      emit: (e) => e.type === 'exit' && exited.resolve(e),
    }).start
    await expect(b.send('hi')).rejects.toThrow('Failed to read session gone')
    expect(await exited.promise).toEqual({
      type: 'exit',
      message: 'agy session/resume: Failed to read session gone',
      resume: true,
    })
  }))

test('antigravity: lazy start returns immediately; interrupt during init drops the queued send cleanly', () =>
  withAgy(async (sent) => {
    const prev = process.env.FAKE_AGY_DELAY_INIT_MS
    process.env.FAKE_AGY_DELAY_INIT_MS = '250'
    try {
      const got: AdapterEvent[] = []
      const t0 = Date.now()
      const a = await antigravity({
        cwd: tmpdir(),
        permission: 'bypass',
        model: 'm1',
        emit: (e) => got.push(e),
        beforeTool: async () => {},
      })
      expect(Date.now() - t0).toBeLessThan(200)
      const x = a.send('x')
      await a.interrupt()
      await expect(x).rejects.toThrow('interrupted before agy took the text')
      expect(got).toEqual([{ type: 'turn_complete', model: 'm1' }])
      await a.stop()
      expect((await sent()).some((m) => m.method === 'session/prompt')).toBe(false)
    } finally {
      if (prev === undefined) delete process.env.FAKE_AGY_DELAY_INIT_MS
      else process.env.FAKE_AGY_DELAY_INIT_MS = prev
    }
  }))

test("antigravity: an ask chat's permission requests are its approvals; a bypass chat's are allowed unasked", () =>
  withAgy(async (sent) => {
    const asked: string[] = []
    const c = agyChat({
      permission: 'ask',
      emit: (e) => {
        c.got.push(e)
        if (e.type === 'approval_request') (asked.push(e.tool), a.approve(e.id, asked.length === 1 ? 'allow' : 'never'))
        if (e.type === 'turn_complete') done.resolve()
      },
    })
    const done = Promise.withResolvers<void>()
    const a = await c.start
    await a.send('edit')
    await done.promise
    await a.stop()
    expect(asked).toEqual(['edit_file', 'write_file'])
    expect((await sent()).filter((m) => m.answer).map((m) => m.result.outcome.optionId)).toEqual(['allow', 'deny'])
    const b = agyChat({})
    const by = await b.start
    expect((await b.turn(by, 'edit')).some((e) => e.type === 'approval_request')).toBe(false)
    await by.stop()
    expect((await sent()).filter((m) => m.answer).map((m) => m.result.outcome.optionId)).toEqual([
      'allow',
      'deny',
      'allow',
      'allow',
    ])
  }))

test('antigravity: an interrupt is session/cancel: the prompt ends, unheard sends reject, the next send runs in the same agy', () =>
  withAgy(async (sent) => {
    const c = agyChat({ model: 'm1' })
    const a = await c.start
    const hang = a.send('hang') // written, but agy echoes nothing: not taken
    await until(async () => (await sent()).some((m) => m.method === 'session/prompt'))
    await a.interrupt()
    await expect(hang).rejects.toThrow('the turn ended before agy took the text')
    expect(c.got).toEqual([{ type: 'turn_complete', model: 'm1' }])
    expect((await c.turn(a, 'again')).at(-1)).toMatchObject({ type: 'turn_complete' })
    await a.stop()
    const ms = (await sent()).map((m) => m.method)
    expect(ms.filter((m) => m === 'initialize').length).toBe(1)
    expect(ms).toContain('session/cancel')
  }))

test('antigravity: an update not of its shape is an error and the turn still ends; agy gone mid-turn is an exit', () =>
  withAgy(async () => {
    const c = agyChat({})
    const a = await c.start
    const es = await c.turn(a, 'bad')
    expect(es.find((e) => e.type === 'error')).toEqual({
      type: 'error',
      message: 'antigravity: agy session/update.update.toolCallId must be a string',
    })
    expect(es.at(-1)).toMatchObject({ type: 'turn_complete' })
    const exited = Promise.withResolvers<void>()
    const d = agyChat({ emit: (e) => (d.got.push(e), e.type === 'exit' && exited.resolve()) })
    const b = await d.start
    await expect(b.send('die')).rejects.toThrow('the turn ended before agy took the text')
    await exited.promise
    expect(d.got).toEqual([{ type: 'exit', message: 'agy exited with 3' }])
    await a.stop()
  }))

for (const known of [false, true])
  test(`antigravity: an ACP limit uses only a reset for its model when available (${known})`, () =>
    withAgy(async () => {
      const resetAt = known ? Date.now() + 60_000 : null
      const finished = Promise.withResolvers<void>()
      const c = agyChat({
        env: { GEMINI_API_KEY: '', ...(resetAt !== null && { FAKE_AGY_RESET: new Date(resetAt).toISOString() }) },
        emit: (e) => (c.got.push(e), e.type === 'turn_complete' && finished.resolve()),
      })
      const a = await c.start
      await expect(a.send('limit')).rejects.toThrow()
      await finished.promise
      expect(c.got).toContainEqual({
        type: 'usage_limit',
        message: 'antigravity: agy session/prompt: Too many requests',
        resetAt,
      })
      await a.stop()
    }))

test("antigravity: a turn that ends on agy's quota text is a usage limit with its relative reset", () =>
  withAgy(async () => {
    const c = agyChat({})
    const a = await c.start
    const at = Date.now()
    const es = await c.turn(a, 'quota')
    expect(es.some((e) => e.type === 'assistant_text')).toBe(false)
    const limit = es.find((e) => e.type === 'usage_limit')
    expect(limit).toMatchObject({
      message:
        'antigravity: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 18m4s.',
    })
    expect((limit as { resetAt: number }).resetAt - at).toBeWithin(1_084_000, 1_090_000)
    expect(es.at(-1)).toMatchObject({ type: 'turn_complete' })
    await a.stop()
  }))

test('antigravity: a send while the interrupt waits runs after its turn_complete', () =>
  withAgy(async (sent) => {
    const seq: string[] = [],
      done = Promise.withResolvers<void>()
    let completes = 0
    const a = await antigravity({
      cwd: tmpdir(),
      permission: 'ask',
      emit: (e) => e.type === 'turn_complete' && (seq.push('complete'), ++completes === 2 && done.resolve()),
      beforeTool: async () => void seq.push('before'),
    })
    void a.send('hang')
    await until(async () => (await sent()).some((m) => m.method === 'session/prompt'))
    const int = a.interrupt()
    void a.send('again')
    await int
    await done.promise
    await a.stop()
    expect(seq).toEqual(['before', 'complete', 'before', 'complete'])
  }))

test("antigravity: a queued send's checkpoint waits for the previous turn's end", () =>
  withAgy(async () => {
    const seq: string[] = [],
      done = Promise.withResolvers<void>()
    let completes = 0
    const a = await antigravity({
      cwd: tmpdir(),
      permission: 'ask',
      emit: (e) => e.type === 'turn_complete' && (seq.push('complete'), ++completes === 2 && done.resolve()),
      beforeTool: async () => void seq.push('before'),
    })
    void a.send('a')
    void a.send('b')
    await done.promise
    await a.stop()
    expect(seq).toEqual(['before', 'complete', 'before', 'complete'])
  }))

// An ask open in the chat when the turn is interrupted or agy stopped is answered cancelled.
for (const how of ['interrupt', 'stop'] as const)
  test(`antigravity: a ${how} answers an open ask cancelled`, () =>
    withAgy(async (sent) => {
      const asked = Promise.withResolvers<void>()
      const a = await antigravity({
        cwd: tmpdir(),
        permission: 'ask',
        emit: (e) => e.type === 'approval_request' && asked.resolve(),
        beforeTool: async () => {},
      })
      void a.send('edit')
      await asked.promise
      await a[how]()
      if (how === 'interrupt') await a.stop()
      const answers = (await sent()).filter((m) => m.answer).map((m) => m.result.outcome)
      expect(answers.length).toBeGreaterThan(0) // an ask agy sends after the cancel is cancelled at once
      expect(answers.every((o) => o.outcome === 'cancelled')).toBe(true)
    }))

// A send still waiting on its checkpoint when the turn is interrupted or agy stopped is dropped, never prompted.
for (const how of ['interrupt', 'stop'] as const)
  test(`antigravity: a ${how} while a send waits on beforeTool drops it`, () =>
    withAgy(async (sent) => {
      const got: AdapterEvent[] = [],
        gate = Promise.withResolvers<void>()
      const a = await antigravity({
        cwd: tmpdir(),
        permission: 'ask',
        model: 'm1',
        emit: (e) => got.push(e),
        beforeTool: () => gate.promise,
      })
      const x = a.send('x')
      await a[how]()
      gate.resolve()
      await expect(x).rejects.toThrow('interrupted before agy took the text')
      await a.stop()
      expect(got).toEqual(how === 'interrupt' ? [{ type: 'turn_complete', model: 'm1' }] : [])
      expect((await sent()).some((m) => m.method === 'session/prompt')).toBe(false)
    }))

test("antigravity models: agy models' id\\tname lines", async () => {
  expect((await withAgy(() => listAgyModels({ cwd: tmpdir() }))).models).toEqual([
    { id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)', efforts: [] },
    { id: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)', efforts: [] },
  ])
})

test('antigravity plan: RequestFeedback artifacts yield proposal on end_turn; false, cancelled and readOnly do not', () =>
  withAgy(async () => {
    const c = agyChat({ plan: true })
    const a = await c.start
    expect((await c.turn(a, 'plan')).at(-1)).toMatchObject({
      type: 'turn_complete',
      proposal: { id: 'plan:c-plan-1', text: '# Plan\n1. Edit file' },
    })
    // edit_file without ArtifactMetadata on a tracked plan path still updates the proposal
    expect((await c.turn(a, 'plan-revise')).at(-1)).toMatchObject({
      type: 'turn_complete',
      proposal: { id: 'plan:c-plan-2', text: '# Plan\n1. Update file' },
    })
    // RequestFeedback: false drops the path from tracked plans and yields no proposal
    expect((await c.turn(a, 'plan-walkthrough')).at(-1)).not.toHaveProperty('proposal')
    expect((await c.turn(a, 'plan-revise')).at(-1)).not.toHaveProperty('proposal')
    // cancelled turn yields no proposal even after writing a plan artifact
    expect((await c.turn(a, 'plan-cancel')).at(-1)).not.toHaveProperty('proposal')
    await a.stop()

    // read-only chats never emit a plan proposal
    const ro = agyChat({ readOnly: true })
    const r = await ro.start
    expect((await ro.turn(r, 'plan')).at(-1)).not.toHaveProperty('proposal')
    await r.stop()
  }))

test('antigravity plan permissions: bypass + plan allows all but project edits, unasked', () =>
  withAgy(async (sent) => {
    const asked: { tool: string; input: unknown }[] = []
    const done = Promise.withResolvers<void>()
    const c = agyChat({
      plan: true,
      permission: 'bypass',
      mcp: { command: 'duckdock', args: ['mcp'], env: {} },
      emit: (e) => {
        c.got.push(e)
        if (e.type === 'approval_request') (asked.push({ tool: e.tool, input: e.input }), a.approve(e.id, 'allow'))
        if (e.type === 'turn_complete') done.resolve()
      },
    })
    const a = await c.start
    await a.send('plan-perms')
    await done.promise
    await a.stop()
    expect(asked).toEqual([])
    expect((await sent()).filter((m) => m.answer).map((m) => [m.answer, m.result.outcome.optionId])).toEqual([
      ['p-read', 'allow'],
      ['p-mcp', 'allow'],
      ['p-edit', 'deny'],
      ['p-cmd', 'allow'],
    ])
  }))

test('antigravity exitPlan: switches mode to default before prompt, restores bypass edits, and keeps plan on failure', () =>
  withAgy(async (sent) => {
    const c = agyChat({ plan: true, permission: 'bypass', mcp: { command: 'duckdock', args: ['mcp'], env: {} } })
    const a = await c.start
    // exitPlan right after a plan turn's turn_complete must not trip the mid-turn guard
    expect((await c.turn(a, 'plan')).at(-1)).toMatchObject({ type: 'turn_complete', proposal: { id: 'plan:c-plan-1' } })
    const es = await c.turn(a, 'plan-perms', undefined, true)
    expect(es.some((e) => e.type === 'approval_request')).toBe(false)
    // exitPlan mid-turn rejects and emits an error
    const hang = a.send('hang')
    await until(async () => (await sent()).filter((m) => m.method === 'session/prompt').length === 3)
    await expect(a.send('later', undefined, true)).rejects.toThrow(
      'finish the current turn before implementing the plan',
    )
    expect(c.got.some((e) => e.type === 'error' && e.message.includes('finish the current turn'))).toBe(true)
    await a.interrupt()
    await expect(hang).rejects.toThrow('the turn ended before agy took the text')
    await a.stop()

    const msgs = await sent()
    const setDefault = msgs.findIndex((m) => m.method === 'session/set_mode' && m.params.modeId === 'default')
    const implPrompt = msgs.findIndex((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === 'plan-perms')
    expect(setDefault).toBeGreaterThan(-1)
    expect(setDefault).toBeLessThan(implPrompt)
    expect(msgs.filter((m) => m.answer).map((m) => m.result.outcome.optionId)).toEqual([
      'allow',
      'allow',
      'allow',
      'allow',
    ])

    // set_mode failure rejects send, restores plan in hostd, and keeps adapter in plan mode
    const f = agyChat({
      plan: true,
      env: { FAKE_AGY_FAIL_MODE: 'default' },
    })
    const fa = await f.start
    await expect(fa.send('hi', undefined, true)).rejects.toThrow('mode switch refused')
    await until(() => f.got.some((e) => e.type === 'turn_complete'))
    expect(f.got).toContainEqual({ type: 'plan', on: true })
    expect(f.got.some((e) => e.type === 'error' && e.message.includes('mode switch refused'))).toBe(true)
    // still in plan mode: a subsequent plan turn still produces a proposal
    expect((await f.turn(fa, 'plan')).at(-1)).toMatchObject({
      type: 'turn_complete',
      proposal: { id: 'plan:c-plan-1', text: '# Plan\n1. Edit file' },
    })
    await fa.stop()

    // interrupt or beforeTool error before session/set_mode restores plan: true and keeps agy in plan mode
    const gate = Promise.withResolvers<void>()
    let failBefore = false
    const g = agyChat({
      plan: true,
      beforeTool: () => (failBefore ? Promise.reject(new Error('checkpoint failed')) : gate.promise),
    })
    const ga = await g.start
    const interrupted = ga.send('go', undefined, true)
    await ga.interrupt()
    gate.resolve()
    await expect(interrupted).rejects.toThrow('interrupted before agy took the text')
    expect(g.got).toContainEqual({ type: 'plan', on: true })

    g.got.length = 0
    failBefore = true
    await expect(ga.send('go', undefined, true)).rejects.toThrow('checkpoint failed')
    await until(() => g.got.some((e) => e.type === 'turn_complete'))
    expect(g.got).toContainEqual({ type: 'plan', on: true })
    expect(g.got.some((e) => e.type === 'error' && e.message.includes('checkpoint failed'))).toBe(true)

    // mid-turn exitPlan while in plan mode also restores plan: true
    failBefore = false
    g.got.length = 0
    const active = ga.send('hang')
    await until(async () =>
      (await sent()).some((m) => m.method === 'session/prompt' && m.params.prompt[0]?.text === 'hang'),
    )
    await expect(ga.send('impl', undefined, true)).rejects.toThrow(
      'finish the current turn before implementing the plan',
    )
    expect(g.got).toContainEqual({ type: 'plan', on: true })
    await ga.interrupt()
    await expect(active).rejects.toThrow('the turn ended before agy took the text')
    await ga.stop()
  }))

test("codex shared: chats of one env share one app-server, each its own thread's events; the last stop ends it", async () => {
  const dir = await temp('dd-codex-')
  const out = join(dir, 'log'),
    env = { FAKE_CODEX_LOG: out }
  let pid = 0
  const a = await fakeCodex({ shared: true, spawned: (p) => ((pid = p), () => {}) }, env)
  const b = await fakeCodex({ shared: true }, env)
  try {
    expect(b.a.agentSessionId).toBe('th-2')
    void a.a.send('hi')
    await a.done
    expect(b.log).toEqual([]) // th-1's turn is a's alone
    await a.a.stop()
    await b.a.rename!('still here') // the process outlives a
    const sent = (await Bun.file(out).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l).method)
    expect(sent.filter((m) => m === 'initialize')).toHaveLength(1)
    expect(sent).toContain('thread/unsubscribe')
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
  const out = join(await temp('dd-codex-'), 'log'),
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
    const sent = (await Bun.file(out).text())
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(sent.find((m) => m.id === 'k1')).toMatchObject({ result: { decision: 'decline' } })
    expect(sent.filter((m) => m.method === 'turn/interrupt').map((m) => m.params.threadId)).toContain('th-9')
  } finally {
    await a.a.stop()
    await b.a.stop()
  }
})

test('agyUsage: multi-group windows, single-group bare labels, epoch 0 reset, disabled buckets and credits', () => {
  const multi = agyUsage(
    {
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-weekly',
                  window: 'weekly',
                  remaining_fraction: 0.935,
                  reset_time: '2026-12-03T10:29:53Z',
                },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.7406, reset_time: '2026-11-26T15:29:53Z' },
                { id: 'gemini-off', window: '5h', remaining_fraction: 0, disabled: true },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
                { id: '3p-5h', window: '5h', remaining_fraction: 0, reset_time: '2026-11-26T18:00:00Z' },
              ],
            },
          ],
        },
      },
    },
    { status: 'SUCCESS', command: { data: { remaining_credits: 42 } } },
  )
  expect(multi).toEqual({
    account: { kind: 'subscription' },
    windows: [
      { label: '5h:Gemini', usedPercent: 26, resetsAt: Date.parse('2026-11-26T15:29:53Z') },
      { label: 'week:Gemini', usedPercent: 6, resetsAt: Date.parse('2026-12-03T10:29:53Z') },
      {
        label: '5h:Claude and GPT',
        usedPercent: 100,
        resetsAt: Date.parse('2026-11-26T18:00:00Z'),
        status: 'rejected',
      },
      { label: 'week:Claude and GPT', usedPercent: 0, resetsAt: null },
    ],
    credits: { balance: '42', source: 'antigravity' },
  })
  const single = agyUsage({
    status: 'SUCCESS',
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-03T10:29:53Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.8, reset_time: '2026-11-26T15:29:53Z' },
            ],
          },
        ],
      },
    },
  })
  expect(single.windows.map((w) => [w.label, w.usedPercent])).toEqual([
    ['5h', 20],
    ['week', 50],
  ])
})

test('antigravity listUsage: reads -p /usage and /credits JSON; GEMINI_API_KEY skips spawning', async () => {
  const dir = await temp('dd-agy-usage-')
  const bin = join(dir, 'agy')
  await writeFile(
    bin,
    `#!/bin/sh
if [ "$2" = "/usage" ]; then
  printf '{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.75,"reset_time":"2026-11-26T15:00:00Z"}]}]}}}'
  exit 0
fi
exit 2
`,
  )
  chmodSync(bin, 0o755)
  const sub = await listAgyUsage({ binary: bin, cwd: dir, env: { GEMINI_API_KEY: '' } })
  expect(sub).toEqual({
    account: { kind: 'subscription' },
    windows: [{ label: '5h', usedPercent: 25, resetsAt: Date.parse('2026-11-26T15:00:00Z') }],
  })
  const key = await listAgyUsage({ binary: '/nonexistent/agy', cwd: dir, env: { GEMINI_API_KEY: 'gm-key' } })
  expect(key).toEqual({ account: { kind: 'apiKey' }, windows: [] })
})

// "Always…" cuts a command where the agent proposes a rule; a proposal it cannot read whole (a mid wildcard, a network
// ask) proposes nothing, so the form keeps every word.
test("each agent's proposed rule prefix reaches its approval request", () => {
  const codex = (p: object) =>
    approvalOf('item/commandExecution/requestApproval', { itemId: 'i', command: 'git push origin x', ...p })
  expect(codex({ proposedExecpolicyAmendment: ['git', 'push'] })?.prefix).toEqual(['git', 'push'])
  expect(codex({})?.prefix).toBeUndefined()
  expect(
    codex({ proposedExecpolicyAmendment: ['curl'], networkApprovalContext: { host: 'x.dev' } })?.prefix,
  ).toBeUndefined()
  const rules = (ruleContent: string) => [
    {
      type: 'addRules' as const,
      rules: [{ toolName: 'Bash', ruleContent }],
      behavior: 'allow' as const,
      destination: 'session' as const,
    },
  ]
  expect(bashPrefix(rules('git push:*'))).toEqual(['git', 'push'])
  expect(bashPrefix(rules('npm run *'))).toEqual(['npm', 'run'])
  expect(bashPrefix(rules('npm test'))).toBeUndefined() // exact: no prefix, the form keeps every word
  expect(bashPrefix(rules('git * --force:*'))).toBeUndefined()
  expect(bashPrefix(undefined)).toBeUndefined()
  expect(shellPrefix(['git push *'])).toEqual(['git', 'push'])
  expect(shellPrefix(['git * --force'])).toBeUndefined()
  expect(shellPrefix(['git status'])).toBeUndefined() // exact
  expect(shellPrefix(undefined)).toBeUndefined()
})

// A server waiting for a sign-in reads as auth, a dead one as failed with its error; the rest are no trouble.
test("each agent's MCP server states map to one shape", () => {
  expect(
    claudeMcp([
      { name: 'a', status: 'connected' },
      { name: 'b', status: 'failed', error: 'spawn ENOENT' },
      { name: 'c', status: 'needs-auth' },
      { name: 'd', status: 'pending' },
      { name: 'e', status: 'disabled' },
    ]).map((x) => x.state),
  ).toEqual(['ok', 'failed', 'auth', 'starting', 'ok'])
  expect(claudeMcp([{ name: 'b', status: 'failed', error: 'spawn ENOENT' }])[0]).toEqual({
    name: 'b',
    state: 'failed',
    error: 'spawn ENOENT',
  })
  expect(codexMcp('x', 'failed', 'boom', 'reauthenticationRequired').state).toBe('auth')
  expect(codexMcp('x', 'failed', 'boom')).toEqual({ name: 'x', state: 'failed', error: 'boom' })
  expect(codexMcp('x', 'authenticationRequired').state).toBe('auth')
  expect(codexMcp('x', 'ready').state).toBe('ok')
  expect(codexMcp('x', 'starting').state).toBe('starting')
  expect(codexMcp('x', null).state).toBe('starting') // a reload's server not up yet: no all-clear before it starts
  expect(
    opencodeMcp([
      { name: 'a', status: { status: 'connected' } },
      { name: 'b', status: { status: 'failed', error: 'NotFound' } },
      { name: 'c', status: { status: 'needs_auth' } },
      { name: 'd', status: { status: 'pending' } },
    ]),
  ).toEqual([
    { name: 'a', state: 'ok' },
    { name: 'b', state: 'failed', error: 'NotFound' },
    { name: 'c', state: 'auth' },
    { name: 'd', state: 'starting' },
  ])
})
