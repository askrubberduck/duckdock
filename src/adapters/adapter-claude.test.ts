// The claude adapter: the SDK's messages as duckdock's events, its options, approvals, questions, diffs and todos.
import { afterEach, describe, expect, test } from 'bun:test'
import { chmodSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { childList } from '../client/chat/child-list.ts'
import { stepOf } from '../client/chat/steps.ts'
import { subagentOf } from '../client/chat/subagents.ts'
import { groupTurns } from '../client/chat/transcript.ts'
import { cleanup, temp } from '../hostd/hostd-harness.ts'
import type {
  AdapterEvent,
  AdapterStart,
  ApprovalDecision,
  BgTask,
  DeniedCall,
  Session,
  SessionEvent,
  SubagentStart,
} from '../protocol.ts'
import { taskFile } from './claude-agents.ts'
import { mapClaudeMessage, planSoFar, rateLimitWindow } from './claude-events.ts'
import { agentChat } from './claude-import.ts'
import {
  claude,
  claudeAgentOptions,
  claudeContext,
  claudeModels,
  claudeOptions,
  claudeUsage,
  neverRules,
} from './claude.ts'
import { lines } from './recorded-edits.ts'

afterEach(cleanup)

const fixture = (name: string) => Bun.file(join(import.meta.dir, 'fixtures', name)).json()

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

const edit = { oldStart: 1, newStart: 1, lines: [' one', ' two', '-three', '+THREE', ' four', ' five'] }

const fixturePath = (n: string) => join(import.meta.dir, 'fixtures', n)

const jsonl = async (f: string): Promise<any[]> =>
  (await Bun.file(f).text())
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

// The foreign form elicitation of codex-question.jsonl (constructed: no MCP server at hand asked one).
const form = (await jsonl(fixturePath('codex-question.jsonl'))).find((m) => m.id === 'q2').params

const todos = (es: AdapterEvent[]) => es.filter((e) => e.type === 'todos')

const kinds = (es: AdapterEvent[]) =>
  es.flatMap((e) => (e.type === 'tool_call' || e.type === 'tool_result' || e.type === 'todos' ? [e.type] : []))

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
  // a blank suggestion is none
  expect(
    mapClaudeMessage({ type: 'prompt_suggestion', suggestion: '  ', uuid: 'u', session_id: 's' } as any, cost),
  ).toEqual([])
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
  const d = await temp()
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
  const d = await temp()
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
  const d = await temp()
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
    return (await jsonl(log)).flatMap((m) =>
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
  const d = await temp()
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
    const got = (await jsonl(log)).flatMap((m) =>
      m.type === 'user' ? ['user'] : m.request?.subtype === 'set_permission_mode' ? [m.request.mode] : [],
    )
    return [...got, end]
  }
  expect(await sent(true)).toEqual(['default', 'plan', 'user', 'turn_complete'])
  expect(await sent(false)).toEqual(['user', 'turn_complete'])
  expect(await sent(true, true)).toEqual(['default', 'exit'])
})

// Catches: a chat that shows ask and asks nothing, as the CLI refused the model that came with the switch to bypass.
test('claude: a configure the CLI refuses leaves the permission as it was', async () => {
  const d = await temp()
  await Bun.write(
    join(d, 'claude'),
    `#!/bin/sh\nexec ${process.execPath} ${join(import.meta.dir, 'fixtures/fake-claude.ts')} "$@"\n`,
  )
  chmodSync(join(d, 'claude'), 0o755)
  const asked = Promise.withResolvers<string>()
  const a = await claude({
    cwd: tmpdir(),
    permission: 'ask',
    binary: join(d, 'claude'),
    env: { FAKE_CLAUDE_REFUSE: 'set_model' },
    beforeTool: async () => {},
    emit: (e) => (e.type === 'approval_request' || e.type === 'turn_complete') && asked.resolve(e.type),
  })
  try {
    await expect(a.configure!({ model: 'gone', permission: 'bypass' })).rejects.toThrow('refused')
    void a.send('ask')
    expect(await asked.promise).toBe('approval_request')
  } finally {
    await a.stop()
  }
})

test("claude subagent check: the hook asks with the model a start runs and denies with hostd's reason", async () => {
  const asked: SubagentStart[] = []
  const o: AdapterStart = {
    cwd: tmpdir(),
    permission: 'ask',
    emit: () => {},
    beforeTool: async () => {},
    env: { CLAUDE_CODE_SUBAGENT_MODEL: '' }, // none: hostd's own may set it
    // hostd's answers: a deny, a route (spawn.native duckdock), else as it is
    subagent: {
      hook: '',
      check: async (s) => {
        if (s.about === 'throw') throw new Error('hostd gone')
        return (
          asked.push(s),
          s.model === 'opus'
            ? { deny: 'duckdock: no opus' }
            : s.about?.startsWith('route')
              ? { model: 'haiku', effort: 'low', context: 'duckdock: why' }
              : {}
        )
      },
    },
  }
  // the session's agent types: Explore runs haiku, a repo's own runs opus, plan inherits
  const sdk = {
    supportedAgents: async () => [
      { name: 'Explore', model: 'haiku' },
      { name: 'big', model: 'opus' },
      { name: 'Plan', model: 'inherit' },
    ],
    // its model menu: hostd gets each alias with the id it names now
    supportedModels: async () => [{ value: 'default' }, { value: 'opus', resolvedModel: 'claude-opus-5-5' }],
  }
  const pre = claudeOptions(o, 'claude', new Map(), undefined, undefined, sdk).hooks!.PreToolUse![0]!.hooks[0]!
  const at = (tool_name: string, tool_input: unknown, hook = pre) =>
    hook(
      {
        hook_event_name: 'PreToolUse',
        session_id: 's',
        transcript_path: '',
        cwd: '',
        tool_name,
        tool_input,
        tool_use_id: 'c1',
      },
      'c1',
      { signal: new AbortController().signal },
    )
  expect(await at('Agent', { model: 'opus', subagent_type: 'Explore', prompt: 'look' })).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: 'duckdock: no opus',
    },
  })
  expect(await at('Agent', { subagent_type: 'big', prompt: 'look' })).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny' },
  })
  for (const i of [
    { subagent_type: 'fork', model: 'opus' },
    { subagent_type: 'Explore' },
    { subagent_type: 'Plan' },
    {},
    { subagent_type: 'nope' },
  ])
    expect(await at('Agent', { prompt: 'look', ...i })).toEqual({ continue: true })
  expect(await at('Workflow', { script: 'x', model: 'opus' })).toEqual({ continue: true })
  expect(await at('Bash', { command: 'ls' })).toEqual({ continue: true })
  const denied = { check: (c: DeniedCall) => (c.tool === 'Bash' ? 'no Bash' : undefined), lines: [] }
  const no = claudeOptions({ ...o, permission: 'bypass', denied }, 'claude', new Map()).hooks!.PreToolUse![0]!.hooks[0]!
  expect(await at('Bash', { command: 'ls' }, no)).toMatchObject({
    hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'no Bash' },
  })
  expect(await at('Read', { file_path: 'a' }, no)).toEqual({ continue: true })
  const c1 = { call: 'c1', aliases: { opus: 'claude-opus-5-5' } },
    open = {
      open: true,
      about: 'look',
    } // no model of its own: hostd may pick
  expect(asked).toEqual([
    { ...c1, tool: 'Agent', type: 'Explore', check: 'model', model: 'opus' },
    { ...c1, tool: 'Agent', type: 'big', check: 'model', model: 'opus' }, // its agent type's model
    { ...c1, tool: 'Agent', type: 'fork', check: 'chat' }, // a fork runs the chat's, whatever it names
    { ...c1, tool: 'Agent', type: 'Explore', check: 'model', model: 'haiku' },
    { ...c1, tool: 'Agent', type: 'Plan', check: 'chat', ...open },
    { ...c1, tool: 'Agent', check: 'chat', ...open },
    { ...c1, tool: 'Agent', type: 'nope', check: 'unknown' },
    { ...c1, tool: 'Workflow', check: 'none' }, // its agents pick their own: only counted
  ])
  // a routed start: the same input on hostd's alias and effort, the agent told why
  const routed = { description: 'route it', prompt: 'find x', subagent_type: 'Plan', run_in_background: true }
  expect(await at('Agent', routed)).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { ...routed, model: 'haiku', effort: 'low' },
      additionalContext: 'duckdock: why',
    },
  })
  expect(asked.at(-1)).toMatchObject({ about: 'route it\n\nfind x', open: true })
  // a check that throws: the start runs as the agent chose (fails open)
  expect(await at('Agent', { prompt: 'throw' })).toEqual({ continue: true })
  // the human's default subagent model: a start that names none runs it; FORCE: every start but a fork
  const again = async (o2: Partial<AdapterStart>) => {
    Object.assign(o, o2)
    asked.length = 0
    for (const i of [{}, { subagent_type: 'Explore' }, { subagent_type: 'Plan' }, { subagent_type: 'fork' }])
      await at('Agent', { prompt: 'look', ...i })
    return asked.map((s) => (s.check === 'model' ? s.model : s.check))
  }
  expect(await again({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } })).toEqual(['opus', 'haiku', 'chat', 'chat'])
  expect(await again({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' } })).toEqual([
    'opus',
    'opus',
    'opus',
    'chat',
  ])
  // a trusted repo's settings set it too
  const repo = await temp()
  await Bun.write(
    join(repo, '.claude/settings.json'),
    JSON.stringify({ env: { CLAUDE_CODE_SUBAGENT_MODEL: 'sonnet' } }),
  )
  expect(await again({ env: { CLAUDE_CODE_SUBAGENT_MODEL: '' }, cwd: repo, trusted: true })).toEqual([
    'sonnet',
    'haiku',
    'chat',
    'chat',
  ])
  expect(await again({ trusted: false })).toEqual(['chat', 'haiku', 'chat', 'chat'])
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

test("claude task_progress: a subagent's latest step and tokens, once per change; its own tool calls shown, a summary or its tokens", () => {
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
    { type: 'progress', text: 'WebSearch', tools: 3, tokens: 1, parent: 'toolu_a' },
  ])
  expect(mapClaudeMessage(prog('toolu_a'), cost)).toEqual([]) // the same report again: nothing new to store or send
  expect(mapClaudeMessage(prog('toolu_a', { usage: { total_tokens: 2, tool_uses: 4, duration_ms: 2 } }), cost)).toEqual(
    [{ type: 'progress', text: 'WebSearch', tools: 4, tokens: 2, parent: 'toolu_a' }],
  )
  // its tokens grew by a thousand, nothing else: sent; by less: not
  const grown = (n: number) => prog('toolu_a', { usage: { total_tokens: n, tool_uses: 4, duration_ms: 3 } })
  expect(mapClaudeMessage(grown(1200), cost)).toEqual([
    { type: 'progress', text: 'WebSearch', tools: 4, tokens: 1200, parent: 'toolu_a' },
  ])
  expect(mapClaudeMessage(grown(1900), cost)).toEqual([])
  mapClaudeMessage(
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_b',
      message: { content: [{ type: 'tool_use', id: 'x', name: 'Read', input: {} }], usage: {} },
    } as any,
    cost,
  )
  // its own steps show: its tokens alone
  expect(mapClaudeMessage(prog('toolu_b'), cost)).toEqual([
    { type: 'progress', text: '', tools: 3, tokens: 1, parent: 'toolu_b' },
  ])
  expect(mapClaudeMessage(prog('toolu_b', { summary: 'Reading handlers' }), cost)).toEqual([
    { type: 'progress', text: 'Reading handlers', tools: 3, tokens: 1, parent: 'toolu_b' },
  ])
})

test("claude subagent output carries its Agent call and its model once; a background agent's end is its second result", () => {
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0 }
  const msgs = [
    // an empty thinking block emits nothing: the model waits for the first event
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_a',
      message: { model: 'claude-haiku-5-5', content: [{ type: 'thinking', thinking: '' }] },
    },
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_a',
      message: {
        model: 'claude-haiku-5-5',
        content: [
          { type: 'text', text: 'looking' },
          { type: 'tool_use', id: 'toolu_b', name: 'Grep', input: {} },
        ],
      },
    },
    {
      type: 'assistant',
      parent_tool_use_id: 'toolu_a',
      message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'still' }] },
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
      usage: { total_tokens: 5400, tool_uses: 6, duration_ms: 9 },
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
    { type: 'assistant_text', text: 'looking', parent: 'toolu_a', model: 'claude-haiku-5-5' },
    { type: 'tool_call', id: 'toolu_b', name: 'Grep', input: {}, kind: 'search', parent: 'toolu_a' },
    { type: 'assistant_text', text: 'still', parent: 'toolu_a' },
    { type: 'tool_result', id: 'toolu_b', output: 'hit', isError: false, parent: 'toolu_a' },
    { type: 'progress', text: '', tools: 6, tokens: 5400, parent: 'toolu_c' }, // its tokens in all, before its end
    { type: 'tool_result', id: 'toolu_c', output: 'Agent "scan" failed', isError: true },
    { type: 'tool_result', id: 'toolu_d', output: 'moved, then done', isError: false },
  ])
})

// A subagent that SendMessage resumes after hostd restarted: the new adapter has not seen the Agent call, and the CLI's
// saved meta names it. Its pane was empty: its task named the SendMessage, its steps the Agent call.
test('claude: a subagent resumed after a restart is one row, its pane has the steps of both runs', async () => {
  const home = await temp(),
    session = 'fake-claude-session'
  await Bun.write(
    join(home, 'projects/-x', session, 'subagents/agent-a1b2c3.meta.json'),
    JSON.stringify({ agentType: 'general-purpose', toolUseId: 'toolu_agent' }),
  )
  const all = await jsonl(fixturePath('claude-resume.jsonl')),
    at = all.findIndex((m) => m.message?.content[0]?.name === 'SendMessage')
  const binary = join(home, 'claude')
  await writeFile(binary, `#!/bin/sh\nexec ${process.execPath} ${fixturePath('fake-claude.ts')} "$@"\n`)
  chmodSync(binary, 0o755)
  const run = async (ms: object[], resume?: string) => {
    const turn = join(home, 'turn.jsonl'),
      got: AdapterEvent[] = [],
      ended = Promise.withResolvers<void>()
    await Bun.write(turn, ms.map((m) => JSON.stringify(m)).join('\n'))
    const a = await claude({
      cwd: tmpdir(),
      permission: 'bypass',
      beforeTool: async () => {},
      binary,
      ...(resume && { resume }),
      env: { CLAUDE_CONFIG_DIR: home, FAKE_CLAUDE_TURN: relative(fixturePath(''), turn) },
      emit: (e) => (got.push(e), e.type === 'turn_complete' && ended.resolve()),
    })
    void a.send('go')
    await ended.promise
    await a.stop()
    return got
  }
  // the CLI closes a run the restart cut before the next one starts; it names that run's SendMessage
  const cut = { ...all.findLast((m) => m.subtype === 'task_notification'), tool_use_id: 'toolu_cut', status: 'stopped' }
  const got = [...(await run([...all.slice(0, at), all.at(-1)])), ...(await run([cut, ...all.slice(at)], session))]
  // hostd's part: a stored event has its seq and time, a task stays by its id
  const tasks = new Map<string, BgTask>(got.flatMap((e) => (e.type === 'task' ? [[e.task.id, e.task]] : [])))
  const es = got.flatMap((e, i) =>
    /^(tool_call|tool_result|assistant_text|progress)$/.test(e.type)
      ? [{ ...e, session: 'c', seq: i + 1, ts: i } as unknown as SessionEvent]
      : [],
  )
  const chat = {
    id: 'c',
    agent: 'claude',
    status: 'idle',
    kind: 'chat',
    tasks: [...tasks.values()],
  } as unknown as Session
  expect([...tasks.values()].map((x) => x.tool)).toEqual(['toolu_agent'])
  expect(childList({ sessions: [] }, chat, es).groups.map((g) => [g.kind, g.rows.length])).toEqual([['agents', 1]])
  const said = (xs: { k: string; e?: unknown }[]) =>
    xs.flatMap((i) => (i.k === 'text' ? [(i.e as { text: string }).text] : []))
  expect(said(subagentOf(chat, es, 'toolu_agent', 'local')!.sub)).toEqual(['Round 1 done', 'Round 2 done'])
  expect(said(groupTurns(es).flatMap((x) => x.items))).toEqual(['Both rounds are done']) // none of them in the chat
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
    // a Workflow returns at once and runs on: a background agent task (checked live, 2026-12-05)
    {
      type: 'system',
      subtype: 'task_started',
      task_id: 'w1',
      tool_use_id: 'toolu_w',
      description: 'spec',
      task_type: 'local_workflow',
      workflow_name: 'spec',
    },
  ]
    .flatMap((m) => mapClaudeMessage(m as any, cost))
    .flatMap((e) => (e.type === 'task' ? [e.task] : []))
  expect(evs).toMatchObject([
    { id: 'a1', kind: 'agent', name: 'freeze', agentType: 'oh-my-claudecode:executor', description: 'Fix app freeze' },
    { id: 'a2', kind: 'agent', agentType: 'Explore' },
    { id: 't1', kind: 'agent', name: 'critic', description: 'Review the diff', status: 'running' },
    { id: 'w1', kind: 'agent', agentType: 'workflow', tool: 'toolu_w', status: 'running' },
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

// A foreground command's file is the CLI's own, undocumented: told only if it is where the CLI wrote it (DD-256).
test("claude background tasks: a task event per change once backgrounded, with the output file the CLI named; a foreground command's file", async () => {
  const tmp = await temp(),
    fg = join(tmp, `claude-${process.getuid!()}/-dir/ses/tasks/fg.output`)
  await Bun.write(fg, 'line 1')
  const outFile = (session: string, task: string) => taskFile({ CLAUDE_CODE_TMPDIR: tmp }, session, task)
  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: 0, outFile }
  const now = Date.now
  Date.now = () => 5
  const started = (task_id: string, tool_use_id: string | undefined, task_type: string, o: object) =>
    ({ type: 'system', subtype: 'task_started', session_id: 'ses', task_id, tool_use_id, task_type, ...o }) as const
  const tasks = [
    started('gone', 'toolu_g', 'local_bash', { description: 'its file moved' }),
    started('fg', 'toolu_f', 'local_bash', { description: 'ls' }),
    started('amb', undefined, 'local_bash', { description: 'watch', is_backgrounded: true, ambient: true }),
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
    started('b1', 'toolu_b', 'local_bash', { description: 'bun run dev', is_backgrounded: true }),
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
    started('a1', 'toolu_a', 'local_agent', { description: 'Audit', is_backgrounded: true }),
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
    started('m1', 'toolu_m', 'mcp_task', { description: 'mcp', is_backgrounded: true }),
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
  const all = tasks.flatMap((m) => mapClaudeMessage(m as any, cost)),
    evs = all.filter((e) => e.type === 'task')
  expect(all.filter((e) => e.type === 'output_file')).toEqual([{ type: 'output_file', id: 'toolu_f', path: fg }])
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

test("claude: a long structuredPatch is cut at whole hunks with the full totals; of two results, the diff goes to its file's call", () => {
  const msg = (r: unknown, ids = ['e1']) =>
    ({
      type: 'user',
      tool_use_result: r,
      message: { role: 'user', content: ids.map((id) => ({ type: 'tool_result', tool_use_id: id, content: 'ok' })) },
    }) as never
  const hunk = { oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-a', '+b'] }
  const ok = { type: 'tool_result' as const, id: 'e1', output: 'ok', isError: false }
  const r = (structuredPatch: unknown[]) => ({ filePath: '/r/a.ts', structuredPatch })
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

// The rows of a deferred tool, the free space and the compact reserve fill nothing: only what the window holds counts.
test('claude context: what fills the window by part; a CLI whose rows have no ids gives no parts', () => {
  const row = (
    id: 'messages' | 'mcp_tools' | 'mcp_instructions' | 'mcp_tools_deferred' | 'free_space',
    tokens: number,
  ) => ({
    id,
    name: 'x',
    color: '',
    tokens,
    kind:
      id === 'free_space' ? ('free' as const) : id === 'mcp_tools_deferred' ? ('deferred' as const) : ('used' as const),
  })
  const categories = [
    row('mcp_tools', 5),
    row('mcp_instructions', 1),
    row('mcp_tools_deferred', 90),
    row('messages', 40),
    row('free_space', 900),
  ]
  const on = { isAutoCompactEnabled: true, autoCompactThreshold: 167_000 }
  expect(claudeContext({ ...on, categories })).toEqual({
    compactAt: 167_000,
    parts: [
      { id: 'chat', tokens: 40 },
      { id: 'mcp', tokens: 6 },
    ],
  })
  expect(claudeContext({ ...on, categories: categories.map(({ id: _, ...x }) => x) })).toEqual({ compactAt: 167_000 })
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
    { ...o, fast: true, compactAt: 200_000, options: { agent: 'reviewer', outputStyle: 'Explanatory' } },
    'claude',
    new Map(),
  )
  expect([c.agent, c.settings]).toEqual([
    'reviewer',
    { fastMode: true, outputStyle: 'Explanatory', autoCompactWindow: 200_000 },
  ])
  const d = claudeOptions(o, 'claude', new Map())
  expect([d.agent, d.settings]).toEqual([undefined, undefined])
})

test('claude approvals: always says what it grants; suppressed, it is a plain allow; an abort closes the ask', async () => {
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
  expect(events.at(-1)).toEqual({ type: 'ask_closed', id: 't3' })
  expect(events.filter((e) => e.type === 'ask_closed')).toHaveLength(1) // the answered ones stay answered
})

test('claude "Deny and stop": the deny carries interrupt, so the CLI ends the turn; a plain deny does not', async () => {
  const pending = new Map<string, (d: ApprovalDecision, m?: string, stop?: boolean) => void>()
  const o = claudeOptions(
    { cwd: '/x', permission: 'ask', emit: () => {}, beforeTool: async () => {} },
    'claude',
    pending,
  )
  const ask = (id: string) =>
    o.canUseTool!(
      'Bash',
      { command: 'rm -rf build' },
      { signal: new AbortController().signal, toolUseID: id, requestId: 'r' },
    )
  const r1 = ask('t1')
  pending.get('t1')!('deny', undefined, true)
  expect(await r1).toEqual({ behavior: 'deny', interrupt: true, message: 'Denied by the human' })
  const r2 = ask('t2')
  pending.get('t2')!('deny')
  expect(await r2).toEqual({ behavior: 'deny', message: 'Denied by the human' })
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

test('claude results: an API error is an error event; a resumed total starts at the stored cost; turns nobody prompted are reported; the turn after an interrupt errs again', () => {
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
  // A turn the CLI flags with the model's own last text and no cause: that text shows once, as the answer.
  const said = { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Done.' }] } }
  mapClaudeMessage(said as any, cost)
  expect(mapClaudeMessage(result({ is_error: true, result: 'Done.' }), cost).some((e) => e.type === 'error')).toBe(
    false,
  )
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
  // An interrupted turn has no error; the next one that fails has.
  const halted: Parameters<typeof mapClaudeMessage>[1] = { total: 0, stopped: true }
  const ede = { type: 'result', subtype: 'error_during_execution', errors: ['aborted'], total_cost_usd: 0 } as any
  expect(mapClaudeMessage(ede, halted).map((e) => e.type)).toEqual(['turn_started', 'turn_complete'])
  expect(mapClaudeMessage(ede, halted).map((e) => e.type)).toEqual(['turn_started', 'error', 'turn_complete'])
})

describe('diffs', () => {
  test("claude: Edit's structuredPatch and Write's created file, matched to their calls", async () => {
    const cost = { total: 0 }
    const es = (await lines('claude-edit.jsonl')).flatMap((m) => mapClaudeMessage(m, cost))
    expect(es.filter((e) => e.type === 'tool_result' && e.diff)).toMatchObject([
      { diff: [{ path: '/tmp/proj/a.txt', hunks: [edit] }] },
      {
        diff: [
          { path: '/tmp/proj/b.txt', write: true, hunks: [{ oldStart: 0, newStart: 1, lines: ['+hello', '+world'] }] },
        ],
      },
    ])
    expect(rows(es)).toEqual([
      ['read', 'Read', '/tmp/proj/a.txt', ''],
      ['edit', 'Update', '/tmp/proj/a.txt:3', '+1 -1'],
      ['edit', 'Write', '/tmp/proj/b.txt:1', '+2 -0'],
    ])
  })
})

describe('questions', () => {
  // The canUseTool input claude 2.1 (SDK 0.3.296) gave for AskUserQuestion under bypassPermissions, recorded live.
  test('claude: AskUserQuestion is a question, also in bypass; the answer goes back as its answers, a decline or abort denies, an abort closes it', async () => {
    const rec = await Bun.file(fixturePath('claude-question.json')).json()
    const events: AdapterEvent[] = []
    const asked = new Map<string, (a: string[][] | null) => void>()
    const o = claudeOptions(
      { cwd: '/x', permission: 'bypass', emit: (e) => events.push(e), beforeTool: async () => {} },
      'claude',
      new Map(),
      asked,
    )
    expect(o.disallowedTools).toBeUndefined()
    const ask = (id: string, signal = new AbortController().signal) =>
      o.canUseTool!(rec.tool, rec.input, { signal, toolUseID: id, requestId: 'r', suggestions: [] })
    let r = ask('toolu_1')
    expect(events).toEqual([
      {
        type: 'question',
        id: 'toolu_1',
        questions: [
          {
            header: 'Color',
            text: 'Which color do you prefer?',
            options: [
              { label: 'Red', description: 'Choose red' },
              { label: 'Blue', description: 'Choose blue' },
            ],
            multi: false,
            custom: true,
          },
        ],
      },
    ])
    asked.get('toolu_1')!([['Red', 'my own']])
    expect(await r).toEqual({
      behavior: 'allow',
      updatedInput: { ...rec.input, answers: { 'Which color do you prefer?': 'Red, my own' } },
    })
    r = ask('toolu_2')
    asked.get('toolu_2')!(null)
    expect(await r).toEqual({ behavior: 'deny', message: 'The human declined to answer' })
    const ac = new AbortController()
    r = ask('toolu_3', ac.signal)
    ac.abort()
    expect(await r).toMatchObject({ behavior: 'deny' })
    expect(asked.size).toBe(0)
    expect(events.filter((e) => e.type === 'ask_closed')).toEqual([{ type: 'ask_closed', id: 'toolu_3' }])
  })

  test('claude: an approval shows why the CLI asks; the tool runs with its own input', async () => {
    const events: AdapterEvent[] = []
    const pending = new Map<string, (d: ApprovalDecision) => void>()
    const o = claudeOptions(
      { cwd: '/x', permission: 'bypass', emit: (e) => events.push(e), beforeTool: async () => {} },
      'claude',
      pending,
      new Map(),
    )
    const input = { command: 'python3 - <<EOF' }
    const r = o.canUseTool!('Bash', input, {
      signal: new AbortController().signal,
      toolUseID: 'toolu_1',
      requestId: 'r',
      decisionReason: 'unparsable command',
    })
    expect(events).toEqual([
      { type: 'approval_request', id: 'toolu_1', tool: 'Bash', input: { ...input, reason: 'unparsable command' } },
    ])
    pending.get('toolu_1')!('allow')
    expect(await r).toEqual({ behavior: 'allow', updatedInput: input })
    // a tool's own reason stays
    void o.canUseTool!(
      'mcp__duckdock__factory_decide',
      { reason: 'mine' },
      {
        signal: new AbortController().signal,
        toolUseID: 'toolu_2',
        requestId: 'r',
        decisionReason: 'cli',
      },
    )
    expect(events[1]).toMatchObject({ id: 'toolu_2', input: { reason: 'mine' } })
  })

  // Catches: a bypass chat that waits for the human on an rm the CLI cannot resolve. Options recorded live (CLI 2.1.352).
  test("claude: bypass refuses the CLI's rm check unasked, with its reason; plan mode, ask and an ask rule still ask", async () => {
    const why = {
      decisionReason: 'Dangerous rm operation on statically-unresolvable target: command substitution output',
      decisionReasonType: 'safetyCheck',
      suppressAlwaysAllowRule: true,
    }
    const run = async (o: Partial<AdapterStart>, x: object = {}, inPlan = () => false) => {
      const events: AdapterEvent[] = [],
        pending = new Map<string, (d: ApprovalDecision) => void>()
      const r = claudeOptions(
        { cwd: '/x', permission: 'bypass', emit: (e) => events.push(e), beforeTool: async () => {}, ...o },
        'claude',
        pending,
        undefined,
        undefined,
        undefined,
        inPlan,
      ).canUseTool!(
        'Bash',
        { command: 'rm -rf "$(mktemp -d)"' },
        { signal: new AbortController().signal, toolUseID: 't1', requestId: 'r', ...why, ...x },
      )
      pending.get('t1')?.('allow')
      return { events: events.map((e) => e.type), r: await r }
    }
    const refused = await run({})
    expect(refused.events).toEqual([])
    expect(refused.r).toMatchObject({ behavior: 'deny', message: expect.stringContaining(why.decisionReason) })
    expect(refused.r).not.toHaveProperty('interrupt') // the turn goes on
    for (const asked of [
      await run({ permission: 'ask' }),
      await run({}, {}, () => true), // entered plan mode while it runs
      await run({}, { matchedAskRule: { source: 'userSettings', toolName: 'Bash' } }),
      await run({}, { decisionReasonType: 'hook', decisionReason: 'Hook PreToolUse:Bash asked' }),
    ])
      expect(asked).toMatchObject({ events: ['approval_request'], r: { behavior: 'allow' } })
    // a plan chat whose plan was approved is back in bypass
    expect((await run({ plan: true }, {}, () => false)).events).toEqual([])
    // widened from ask as it runs: the CLI's check is refused still, the human's own rule asks still
    const start: AdapterStart = { cwd: '/x', permission: 'ask', emit: () => {}, beforeTool: async () => {} },
      pending = new Map<string, (d: ApprovalDecision) => void>()
    const wide = claudeOptions(start, 'claude', pending, undefined, undefined, undefined, () => false).canUseTool!
    start.permission = 'bypass'
    const x = { signal: new AbortController().signal, toolUseID: 't1', requestId: 'r' }
    expect(await wide('Bash', { command: 'rm -rf "$X"/*' }, { ...x, ...why })).toMatchObject({ behavior: 'deny' })
    void wide('Bash', { command: 'ls' }, { ...x, matchedAskRule: { source: 'userSettings', toolName: 'Bash' } })
    expect(pending.has('t1')).toBe(true)
  })

  test('claude: an MCP form elicitation is asked and accepted with its content, or declined; a url one is declined', async () => {
    const events: AdapterEvent[] = []
    const asked = new Map<string, (a: string[][] | null) => void>()
    const o = claudeOptions(
      { cwd: '/x', permission: 'ask', emit: (e) => events.push(e), beforeTool: async () => {} },
      'claude',
      new Map(),
      asked,
    )
    const elicit = (r: object) =>
      o.onElicitation!(
        { serverName: 'user-owned', message: form.message, ...r },
        { signal: new AbortController().signal, requestId: 'r' },
      )
    let r = elicit({ mode: 'form', requestedSchema: form.requestedSchema })
    const id = (events[0] as { id: string }).id
    asked.get(id)!([['Production'], ['US'], ['2'], ['Yes']])
    expect(await r).toEqual({ action: 'accept', content: { env: 'prod', regions: ['us'], replicas: 2, dry: true } })
    r = elicit({ mode: 'form', requestedSchema: form.requestedSchema })
    asked.get((events[1] as { id: string }).id)!(null)
    expect(await r).toEqual({ action: 'decline' })
    expect(await elicit({ mode: 'url', url: 'https://example.com' })).toEqual({ action: 'decline' })
    expect(events.length).toBe(2)
  })
})

describe('todos', () => {
  test("claude TodoWrite -> todos once it succeeded, the active item in its activeForm; a subagent's or a failed one's: none", async () => {
    const cost = { total: 0 },
      es = (await lines('claude-todos.jsonl')).flatMap((m) => mapClaudeMessage(m, cost))
    expect(kinds(es)).toEqual(['tool_call', 'tool_result', 'todos', 'tool_call', 'tool_call', 'tool_result']) // the calls stay
    expect(todos(es)).toEqual([
      {
        type: 'todos',
        items: [
          { text: 'Add the todos event', status: 'done' },
          { text: 'Mapping claude TodoWrite', status: 'active' },
          { text: 'Store Session.todos', status: 'pending' },
        ],
      },
    ])
  })
})

// A Claude Doc the agent made through the claude.ai connector (artifacts.html 2b), from a real turn recorded with the
// SDK (sanitized: the doc's link and ids replaced): the batch call's doc name and its answer's frame.artifactUrl become an
// artifact of that link, after the call's own result.
test('claude: a Claude Doc made through the connector becomes an artifact of its link', async () => {
  const cost = { total: 0 }
  const evs = (await lines('claude-docs-batch.jsonl')).flatMap((m) => mapClaudeMessage(m, cost))
  const at = evs.findIndex((e) => e.type === 'artifact')
  expect(evs[at]).toEqual({
    type: 'artifact',
    path: 'https://claude.ai/artifact/TESTSLUG0000000000000',
    url: 'https://claude.ai/artifact/TESTSLUG0000000000000',
    doc: true,
    title: 'duckdock artifact test',
  })
  expect(evs[at - 1]).toMatchObject({ type: 'tool_result', isError: false })
  expect(evs.filter((e) => e.type === 'artifact')).toHaveLength(1)
  // the same call editing that doc (container.id, no create) makes none
  const edit = (await lines('claude-docs-batch.jsonl')).map((m) =>
    m.type === 'assistant'
      ? {
          ...m,
          message: {
            ...m.message,
            content: m.message.content.map((b: any) =>
              b.type === 'tool_use' ? { ...b, input: { container: { kind: 'project', id: 'p1' }, batch: [] } } : b,
            ),
          },
        }
      : m,
  )
  expect(edit.flatMap((m) => mapClaudeMessage(m as any, { total: 0 })).some((e) => e.type === 'artifact')).toBe(false)
})
