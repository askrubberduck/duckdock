// Stand-in for `grok agent --no-leader stdio` (1.0.97), in the shapes of a recorded session. session/new makes g-1;
// session/resume of "gone" fails as grok's does. A prompt's text picks its turn: "hang" waits for session/cancel;
// "rm" asks for a command; "plan…" (with an edit, "-only", "-empty") asks for a plan's approval; "question", "twice" and
// "malformed" ask questions; "edits <json>" and "same-id" ask permissions; "unasked <file>" edits with no ask; "mcp" calls
// duckdock's tool; "turn" replays grok-turn.jsonl; "late-answer" ends the prompt, then a thought, a tool and a message,
// then turn_completed twice; "bad" sends an update not of grok's shape; "die" exits mid-turn;
// another text gets a short answer. FAKE_GROK_LOG: a file each request and answer from duckdock is appended to, as a JSON
// line; the first line is its ask env.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

const mode = process.env.FAKE_GROK_USAGE
if (process.argv[2] === 'usage') {
  if (mode === 'ok') {
    console.log(JSON.stringify({ status: 'ok', plan: 'Premium', period: 'weekly', usedPercent: 0, resetsAt: '2026-12-23T07:18:40Z' }))
    process.exit(0)
  }
  if (mode === 'empty') process.exit(0)
  if (mode === 'hang') await Bun.sleep(30000)
  console.error(mode === 'partial' ? "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead." : mode ?? "error: unrecognized subcommand 'usage'")
  process.exit(1)
}
const log = (m: unknown) =>
  process.env.FAKE_GROK_LOG && appendFileSync(process.env.FAKE_GROK_LOG, JSON.stringify(m) + '\n')
log({ env: [process.env._GROK_CLAUDE_MARKER_OVERRIDE, process.env.GROK_AUTO_PERMISSION_MODE], argv: process.argv.slice(2) })
const out = (m: object) => console.log(JSON.stringify({ jsonrpc: '2.0', ...m }))
const update = (u: object) => out({ method: 'session/update', params: { sessionId: 'g-1', update: u } })
const answers = new Map<number | string, (r: any) => void>()
const ask = (id: string | number, method: string, params: object) =>
  new Promise<any>((r) => (answers.set(id, r), out({ id, method, params: { sessionId: 'g-1', ...params } })))
let cancel = () => {}
const interjected = Promise.withResolvers<string>()
const tool = (name: string) => ({ 'x.ai/tool': { version: 1, name, namespace: 'grok_build' } })
const models = {
  currentModelId: 'grok-4.7',
  availableModels: [
    {
      modelId: 'grok-4.7',
      name: 'Grok 4.7',
      _meta: {
        totalContextTokens: 256000,
        reasoningEfforts: [
          { id: 'high', default: true },
          { id: 'low', default: false },
        ],
      },
    },
    { modelId: 'grok-4.7-fast', name: 'Grok 4.7 Fast', _meta: { reasoningEfforts: [{ id: 'high' }, { id: 'low' }] } },
  ],
}
const end = (id: number, stopReason = 'end_turn', meta: { modelId?: string | null } = { modelId: 'grok-4.7' }) =>
  out({
    id,
    result: {
      stopReason,
      _meta: {
        ...(meta.modelId && { modelId: meta.modelId }),
        totalTokens: 28647,
        usage: {
          costUsdTicks: 986800000,
          modelUsage: {
            'grok-4.7': { inputTokens: 112517, outputTokens: 509, cachedReadTokens: 86272, costUsdTicks: 986800000 },
          },
        },
      },
    },
  })
const PLAN = '/home/.grok/sessions/proj/g-1/plan.md'
const permission = (toolCall: object) => ({
  toolCall,
  options: [
    { optionId: 'always-allow', kind: 'allow_always' },
    { optionId: 'allow-once', kind: 'allow_once' },
    { optionId: 'reject-once', kind: 'reject_once' },
    { optionId: 'reject-always', kind: 'reject_always' },
  ],
})

const edit = (id: string, c: object) =>
  ask(id, 'session/request_permission', permission({ toolCallId: id, kind: 'edit', _meta: tool('write'), ...c }))

async function prompt(id: number, text: string) {
  if (text === 'steer-stop') {
    // stopped before it read the interjected text: grok begins a turn for it all the same
    await interjected.promise
    await new Promise<void>((r) => (cancel = r))
    end(id, 'cancelled')
    out({ method: '_x.ai/queue/changed', params: { sessionId: 'g-1', entries: [], runningPromptId: 'r', runningKind: 'prompt' } })
    await new Promise<void>((r) => (cancel = r))
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'stopped' } })
    return out({ method: '_x.ai/session_notification', params: { sessionId: 'g-1', update: { sessionUpdate: 'turn_completed' } } })
  }
  if (text === 'steer' || text === 'steer-late') {
    // the interjected text joins the turn, or comes after its last step and gets a turn of its own, as grok 2.0.25
    if (text === 'steer-late') (end(id), await Bun.sleep(20))
    const got = await interjected.promise
    const note = (sessionUpdate: string) =>
      out({ method: '_x.ai/session_notification', params: { sessionId: 'g-1', update: { sessionUpdate } } })
    if (text === 'steer-late')
      out({ method: '_x.ai/queue/changed', params: { sessionId: 'g-1', entries: [], runningPromptId: 'r', runningKind: 'prompt' } })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `got ${got}` } })
    note('turn_completed')
    return text === 'steer' ? end(id) : undefined
  }
  if (text === 'hang') {
    await new Promise<void>((r) => (cancel = r))
    return end(id, 'cancelled')
  }
  if (text === 'turn') {
    const turn = (await Bun.file(join(import.meta.dir, 'grok-turn.jsonl')).text()).trim().split('\n')
    for (const l of turn) {
      const m = JSON.parse(l)
      out(m.result ? { id, result: m.result } : m)
    }
    return
  }
  if (text === 'late-answer') {
    end(id)
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'trees match' } })
    const call = { toolCallId: 'late', title: 'true', rawInput: { command: 'true' }, _meta: tool('run_terminal_command') }
    update({ sessionUpdate: 'tool_call', ...call })
    update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'late',
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text: '' } }],
    })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'merged' } })
    const done = { method: '_x.ai/session/update', params: { sessionId: 'g-1', update: { sessionUpdate: 'turn_completed' } } }
    out(done)
    out(done)
    return
  }
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The' } })
  if (text === 'die') {
    await Bun.sleep(50)
    process.exit(3)
  }
  if (text === 'rm') {
    const call = { toolCallId: 'c-rm', kind: 'execute', title: 'Execute `rm x`', rawInput: { command: 'rm x' } }
    update({ sessionUpdate: 'tool_call', ...call, _meta: tool('run_terminal_command') })
    const r = await ask('perm', 'session/request_permission', permission({ ...call, _meta: tool('run_terminal_command') }))
    const ok = r.outcome.optionId?.startsWith('allow')
    update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c-rm',
      status: ok ? 'completed' : 'failed',
      content: [{ type: 'content', content: { type: 'text', text: ok ? '' : 'User rejected the execution' } }],
    })
    return end(id, ok ? 'end_turn' : 'cancelled') // a refusal ends grok's turn
  }
  if (text === 'plan' || text === 'plan-only' || text === 'plan-empty') {
    if (text === 'plan') await edit('write', { locations: [{ path: PLAN }], rawInput: { file_path: PLAN } })
    const planContent = text === 'plan-empty' ? '' : '# Plan'
    await ask('exit', '_x.ai/exit_plan_mode', { toolCallId: 'c-exit', planContent }).then(
      (r) => r.outcome === 'approved' && update({ sessionUpdate: 'current_mode_update', currentModeId: 'default' }),
    )
    return end(id)
  }
  if (text.startsWith('edits ')) {
    for (const [k, c] of Object.entries(JSON.parse(text.slice(6)))) await edit(k, c as object)
    return end(id)
  }
  if (text.startsWith('unasked ')) {
    const path = text.slice(8)
    const call = { toolCallId: 'u', kind: 'edit', title: 'Edit', locations: [{ path }], rawInput: { file_path: path } }
    update({ sessionUpdate: 'tool_call', ...call, _meta: tool('write') })
    if (text.endsWith('a.ts'))
      update({ sessionUpdate: 'tool_call', ...call, toolCallId: 'u2', locations: [{ path: '/open.ts' }], _meta: tool('write') })
    const content = [{ type: 'diff', path, oldText: 'a', newText: 'b' }]
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'u', status: 'completed', content })
    const stopped = await Promise.race([new Promise((r) => (cancel = () => r(true))), Bun.sleep(400)])
    if (stopped) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late words' } })
    return end(id, stopped ? 'cancelled' : 'end_turn')
  }
  if (text === 'late') {
    // an edit that asked, still open as the turn is cancelled; its result comes in the next turn
    const call = { kind: 'edit', rawInput: { file_path: '/repo/l.ts' }, _meta: tool('write') }
    update({ sessionUpdate: 'tool_call', toolCallId: 'l1', ...call })
    void ask('l1', 'session/request_permission', permission({ toolCallId: 'l1', ...call }))
    await new Promise<void>((r) => (cancel = r))
    return end(id, 'cancelled')
  }
  if (text === 'results') {
    const content = [{ type: 'diff', path: '/repo/l.ts', oldText: 'a', newText: 'b' }]
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'l1', status: 'completed', content })
    await Bun.sleep(100)
    return end(id)
  }
  if (text.startsWith('plan-late ')) {
    const path = text.slice(10)
    const call = { toolCallId: 'p', kind: 'edit', rawInput: { file_path: path }, _meta: tool('write') }
    update({ sessionUpdate: 'tool_call', ...call })
    await ask('exit', '_x.ai/exit_plan_mode', { planContent: '# Plan' })
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'default' })
    const content = [{ type: 'diff', path, oldText: '', newText: 'b' }]
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'p', status: 'completed', content })
    await Bun.sleep(100)
    return end(id)
  }
  if (text === 'leave') {
    // grok leaves plan mode on its own word, then edits
    update({ sessionUpdate: 'current_mode_update', currentModeId: 'default' })
    const call = { kind: 'edit', rawInput: { file_path: '/repo/a.ts' }, _meta: tool('write') }
    await ask('e', 'session/request_permission', permission({ toolCallId: 'e', ...call }))
    return end(id)
  }
  if (text === 'open') {
    update({ sessionUpdate: 'tool_call', toolCallId: 'o', kind: 'edit', rawInput: { file_path: '/repo/o.ts' }, _meta: tool('write') })
    await ask('exit', '_x.ai/exit_plan_mode', { planContent: '# Plan' })
    return end(id)
  }
  if (text === 'again') {
    const call = { toolCallId: 'o', kind: 'edit', rawInput: { file_path: '/repo/o.ts' }, _meta: tool('write') }
    update({ sessionUpdate: 'tool_call_update', ...call })
    const content = [{ type: 'diff', path: '/repo/o.ts', oldText: 'a', newText: 'b' }]
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'o', status: 'completed', content })
    const stopped = await Promise.race([new Promise((r) => (cancel = () => r(true))), Bun.sleep(400)])
    return end(id, stopped ? 'cancelled' : 'end_turn')
  }
  if (['after', 'denied', 'early', 'delete'].includes(text)) {
    const path = text === 'delete' ? '/repo/del.ts' : '/repo/a.ts'
    const kind = text === 'delete' ? 'delete' : 'edit'
    const name = text === 'delete' ? 'delete_file' : 'write'
    const call = { toolCallId: 'n', kind, rawInput: { file_path: path }, _meta: tool(name) }
    update({ sessionUpdate: 'tool_call', ...call })
    if (text === 'denied') await ask('n', 'session/request_permission', permission(call))
    if (text === 'early') void ask('n', 'session/request_permission', permission(call))
    if (text === 'after') (end(id), await Bun.sleep(100))
    const content = kind === 'edit' ? [{ type: 'diff', path, oldText: 'a', newText: 'b' }] : []
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'n', status: 'completed', content })
    if (text === 'after') return
    await Promise.race([new Promise<void>((r) => (cancel = r)), Bun.sleep(400)])
    return end(id, 'cancelled')
  }
  if (text === 'denied-unseen') {
    // asks with no tool_call before, then deletes though refused, its last update bare
    const call = { toolCallId: 'du', kind: 'delete', rawInput: { file_path: '/repo/del.ts' }, _meta: tool('delete_file') }
    await ask('du', 'session/request_permission', permission(call))
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'du', status: 'completed', content: [] })
    await Promise.race([new Promise<void>((r) => (cancel = r)), Bun.sleep(400)])
    return end(id, 'cancelled')
  }
  if (text === 'after-use') {
    const call = { toolCallId: 'au', kind: 'edit', _meta: tool('use_tool') }
    const rawInput = { tool_name: 'fs__edit', tool_input: { file_path: '/repo/a.ts' } }
    update({ sessionUpdate: 'tool_call', ...call, rawInput })
    end(id)
    await Bun.sleep(100)
    const content = [{ type: 'diff', path: '/repo/a.ts', oldText: 'a', newText: 'b' }]
    return update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed', content })
  }
  if (text === 'use-end') {
    const call = { toolCallId: 'ue', _meta: tool('use_tool') }
    update({ sessionUpdate: 'tool_call', ...call, rawInput: { tool_name: 's__t', tool_input: {} } })
    const content = [{ type: 'content', content: { type: 'text', text: 'ok' } }]
    update({ sessionUpdate: 'tool_call_update', ...call, status: 'completed', content })
    return end(id)
  }
  if (text === 'mcp') {
    const call = { toolCallId: 'x', title: 'use_tool', rawInput: { tool_name: 'duckdock__feed_read', tool_input: { since: 1 } } }
    update({ sessionUpdate: 'tool_call', ...call, _meta: tool('use_tool') })
    const rawOutput = { type: 'MCP', tool_name: 'feed_read', server_name: 'duckdock', output: { OkayOutput: 'posts' } }
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed', rawOutput })
    return end(id)
  }
  if (text === 'same-id') {
    const call = { toolCallId: 'c', kind: 'execute', _meta: tool('run_terminal_command'), rawInput: { command: 'x' } }
    const p = 'session/request_permission'
    await Promise.all([ask(71, p, permission(call)), ask('71', p, permission(call))])
    return end(id)
  }
  if (text === 'twice') {
    const q = (question: string) => ({ toolCallId: 'same', questions: [{ question, options: [{ label: 'A' }] }] })
    await Promise.all([ask('q1', '_x.ai/ask_user_question', q('a')), ask('q2', '_x.ai/ask_user_question', q('b'))])
    return end(id)
  }
  if (text === 'malformed') {
    await ask('m', '_x.ai/ask_user_question', { toolCallId: 'c', questions: null })
    return end(id)
  }
  if (text === 'question') {
    await ask('q', '_x.ai/ask_user_question', {
      toolCallId: 'c-q',
      mode: 'default',
      questions: [
        { question: 'Which?', options: [{ label: 'A', description: 'first' }, { label: 'B' }], multiSelect: true },
      ],
    })
    return end(id)
  }
  if (text === 'todos' || text === 'todos-fail' || text === 'todos-merge') {
    const list =
      text === 'todos'
        ? [
            { id: 'a', content: 'One', status: 'completed' },
            { id: 'b', content: 'Two', status: 'in_progress' },
            { id: 'c', content: 'Three', status: 'pending' },
          ]
        : text === 'todos-fail'
          ? [{ id: 'a', content: 'Nope', status: 'pending' }]
          : [{ id: 'b', status: 'completed' }]
    const call = {
      toolCallId: text,
      _meta: tool('todo_write'),
      rawInput: { ...(text === 'todos' && { merge: false }), todos: list },
    }
    update({ sessionUpdate: 'tool_call', ...call })
    update({
      sessionUpdate: 'tool_call_update',
      toolCallId: text,
      status: text === 'todos-fail' ? 'failed' : 'completed',
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    })
    return end(id)
  }
  if (text === 'build-model') return end(id, 'end_turn', { modelId: 'grok-4.7-build' })
  if (text === 'no-model') return end(id, 'end_turn', { modelId: null })
  if (text === 'bad') update({ sessionUpdate: 'tool_call', title: 'no id' })
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi there' } })
  end(id)
}

for await (const line of console) {
  if (!line.trim()) continue
  const m = JSON.parse(line)
  log(m.method ? { method: m.method, params: m.params } : { answer: m.id, result: m.result, error: m.error })
  if (!m.method) answers.get(m.id)?.(m.result)
  else if (m.method === 'session/cancel') cancel()
  else if (m.method === '_x.ai/interject') {
    out({ id: m.id, result: { result: { status: 'queued' } } })
    interjected.resolve(m.params.text)
  } else if (m.method === 'session/prompt') void prompt(m.id, m.params.prompt[0]?.text ?? '')
  else if (m.method === 'initialize')
    out({ id: m.id, result: { protocolVersion: 1, _meta: { modelState: models } } })
  else if (m.method === '_x.ai/billing')
    out({
      id: m.id,
      result: {
        config: {
          creditUsagePercent: mode === 'partial' ? undefined : 4.0,
          currentPeriod: {
            type: 'USAGE_PERIOD_TYPE_WEEKLY',
            start: '2026-12-02T07:18:40.288+00:00',
            end: '2026-12-09T07:18:40.288+00:00',
          },
          prepaidBalance: { val: 0 },
          isUnifiedBillingUser: true,
          billingPeriodStart: '2026-12-02T07:18:40.288+00:00',
          billingPeriodEnd: '2026-12-09T07:18:40.288+00:00',
        },
        subscription_tier: 'SuperGrok',
      },
    })
  else if (m.method === 'session/new') {
    // as grok 1.0.98: its slash commands come before the answer
    update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        { name: 'context', description: 'Show context window usage and session stats', input: null },
        { name: 'always-approve', description: 'Toggle always-approve mode', input: { hint: 'on|off' } },
      ],
    })
    out({ id: m.id, result: { sessionId: 'g-1', models } })
  }
  else if (m.method === 'session/resume' && m.params.sessionId === 'gone')
    out({ id: m.id, error: { code: -32603, message: 'Path not found.', data: { code: 'FS_NOT_FOUND' } } })
  else out({ id: m.id, result: {} })
}
