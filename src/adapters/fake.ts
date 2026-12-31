// Scripted adapter for hostd tests: each send is one turn that appends the text to fake.txt.
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  TEXT_CAP,
  type Adapter,
  type AdapterFactory,
  type AdapterImage,
  type ApprovalDecision,
  type ListCommands,
  type ListModels,
  type ListUsage,
  type McpServer,
} from '../protocol.ts'

// What hostd asked of fakes, in order: starts and configure calls with their model/effort.
export const fakeCalls: {
  call: 'start' | 'configure'
  model?: string
  effort?: string
  fast?: boolean
  options?: Record<string, string>
  plan?: boolean
}[] = []
// What each send handed the fake, in order.
export const fakeSends: { text: string; images?: AdapterImage[] }[] = []

// What fake.fork was asked, in order; fail: it throws.
export const fakeForks: { calls: { resume: string; at: string; cwd: string }[]; fail?: boolean } = { calls: [] }

export const fake: AdapterFactory = async ({
  cwd,
  permission,
  resume,
  emit,
  beforeTool,
  model,
  effort,
  fast,
  options,
  plan,
}) => {
  fakeCalls.push({
    call: 'start',
    model,
    effort,
    ...(fast && { fast }),
    ...(options && { options }),
    ...(plan && { plan }),
  })
  let n = 0
  let queue = Promise.resolve()
  const pending = new Map<string, (d: ApprovalDecision, message?: string) => void>()
  const questions = new Map<string, (a: string[][] | null) => void>()
  let sid = resume ?? `fake-${crypto.randomUUID()}`

  async function turn(text: string) {
    const id = `t${++n}`
    // "/clear": as claude's, a new agent session and no model turn
    if (text === '/clear') {
      sid = `fake-${crypto.randomUUID()}`
      emit({ type: 'cleared' })
      return emit({ type: 'turn_complete', costUsd: 0 })
    }
    // "!sleep": the turn goes on till it is interrupted or its hostd stops
    if (text === '!sleep') {
      await new Promise<unknown>((r) => questions.set(id, r))
      return emit({ type: 'turn_complete' })
    }
    // "!callfile <file>": a command that writes its output to file runs till the turn is interrupted, then its result
    if (text.startsWith('!callfile ')) {
      emit({ type: 'tool_call', id, name: 'Bash', input: { command: 'make' }, kind: 'shell' })
      emit({ type: 'output_file', id, path: text.slice(10) })
      await new Promise<unknown>((r) => questions.set(id, r))
      emit({ type: 'tool_result', id, output: 'made', isError: false })
      return emit({ type: 'turn_complete' })
    }
    if (text === '!exit') return emit({ type: 'exit', message: 'fake died' })
    // "!todos <json>": the agent's task list, these items
    if (text.startsWith('!todos ')) {
      emit({ type: 'todos', items: JSON.parse(text.slice(7)) })
      return emit({ type: 'turn_complete' })
    }
    // "!edit <line>": an edit of fake.txt (kind edit), then the turn waits on a question till answered; "!sh <line>":
    // the same write by a shell call (kind shell)
    const write = /^!(edit|sh) (.*)$/s.exec(text)
    if (write) {
      if (write[1] === 'sh')
        emit({ type: 'tool_call', id, name: 'Bash', input: { command: 'echo >> fake.txt' }, kind: 'shell' })
      else emit({ type: 'tool_call', id, name: 'Edit', input: { file_path: 'fake.txt' }, kind: 'edit' })
      await beforeTool() // the turn's start checkpoint, as a real agent's first tool takes it
      await appendFile(join(cwd, 'fake.txt'), `${write[2]}\n`)
      emit({ type: 'tool_result', id, output: 'ok', isError: false })
      const answered = new Promise<string[][] | null>((r) => questions.set(`${id}q`, r))
      emit({ type: 'question', id: `${id}q`, questions: [{ text: 'Go on?', options: [{ label: 'yes' }] }] })
      await answered
      return emit({ type: 'turn_complete' })
    }
    // "?…": a question of three (one choice; several or a typed one; a secret typed one), its answers echoed
    if (text.startsWith('?')) {
      const answers = new Promise<string[][] | null>((r) => questions.set(id, r))
      emit({
        type: 'question',
        id,
        questions: [
          { header: 'Color', text: 'Which color?', options: [{ label: 'red' }, { label: 'blue' }] },
          {
            text: 'Which sizes?',
            options: [{ label: 'S' }, { label: 'M' }, { label: 'L' }],
            multi: true,
            custom: true,
          },
          { text: 'Token?', options: [], custom: true, secret: true },
        ],
      })
      const a = await answers
      emit({ type: 'assistant_text', text: a ? JSON.stringify(a) : 'declined' })
      return emit({ type: 'turn_complete' })
    }
    if (text === '!error') emit({ type: 'error', message: 'fake hiccup' })
    // "!fail": the turn ends on an error, as at an API's refusal
    if (text === '!fail') {
      emit({ type: 'error', message: 'fake refusal' })
      return emit({ type: 'turn_complete' })
    }
    // "!bg <file>": a background task writing to file, running until stopTask; "!bgagent <file>": an agent's.
    if (text.startsWith('!bgagent '))
      emit({
        type: 'task',
        task: { id: `bg${n}`, kind: 'agent', description: 'fake agent', status: 'running', startedAt: 1 },
        outputFile: text.slice(9),
      })
    else if (text.startsWith('!bg '))
      emit({
        type: 'task',
        task: { id: `bg${n}`, kind: 'bash', description: 'fake bg', status: 'running', startedAt: 1 },
        outputFile: text.slice(4),
      })
    // "!bgmove <id> <file>": the ended task's output moved to file (claude's task_notification after task_updated)
    if (text.startsWith('!bgmove ')) {
      const [, task, file] = text.split(' ')
      emit({
        type: 'task',
        task: { id: task!, kind: 'bash', description: 'fake bg', status: 'stopped', startedAt: 1, endedAt: 2 },
        outputFile: file!,
      })
    }
    // "!live <n>": the process runs n background tasks that make no task events (claude's Monitor, say)
    if (text.startsWith('!live ')) emit({ type: 'background', live: Number(text.slice(6)) })
    // "!long <text>": thinking, a tool's output and an error whose text runs past TEXT_CAP, 10 characters before the cut
    if (text.startsWith('!long ')) {
      const long = `${'x'.repeat(TEXT_CAP - 10)}${text.slice(6)} after`
      emit({ type: 'thinking', text: long })
      emit({ type: 'tool_call', id: `${id}l`, name: 'Bash', input: { command: 'cat long' } })
      emit({ type: 'tool_result', id: `${id}l`, output: long, isError: false })
      emit({ type: 'error', message: long })
    }
    // "!out <text>": a running Bash call's output (text split across chunks), its result 400 ms later
    if (text.startsWith('!out ')) {
      const t = text.slice(5),
        half = t.length >> 1
      emit({ type: 'pending', id: `${id}o`, name: 'Bash' }) // as opencode's, while its input comes
      emit({ type: 'tool_call', id: `${id}o`, name: 'Bash', input: { command: 'npm test' } })
      for (const chunk of ['one\n', t.slice(0, half), `${t.slice(half)}\n`])
        emit({ type: 'output', id: `${id}o`, chunk })
      await new Promise((r) => setTimeout(r, 400))
      emit({ type: 'tool_result', id: `${id}o`, output: `one\n${t}\n`, isError: false })
    }
    // "!bgout <text>": a Bash call a background task carries on past the turn (a codex terminal): its output "started" in
    // the turn, text 300 ms after its end; it runs until stopTask
    if (text.startsWith('!bgout ')) {
      const call = `${id}b`
      emit({ type: 'tool_call', id: call, name: 'Bash', input: { command: 'npm run dev' } })
      emit({
        type: 'task',
        task: { id: call, kind: 'bash', description: 'dev', tool: call, status: 'running', startedAt: 1 },
      })
      emit({ type: 'output', id: call, chunk: 'started\n' })
      setTimeout(() => emit({ type: 'output', id: call, chunk: `${text.slice(7)}\n` }), 300)
    }
    // "!stream <text>": the answer as it is written (text split 300 ms apart, no newline), then its text 400 ms later
    if (text.startsWith('!stream ')) {
      const t = text.slice(8),
        half = t.length >> 1
      emit({ type: 'delta', kind: 'text', id: `${id}t`, chunk: t.slice(0, half) })
      await new Promise((r) => setTimeout(r, 300))
      emit({ type: 'delta', kind: 'text', id: `${id}t`, chunk: t.slice(half) })
      await new Promise((r) => setTimeout(r, 400))
      emit({ type: 'assistant_text', text: t })
    }
    // "!wide": a tool call of 80 strings of 5000 characters, too large for a reply even with each string cut (a test's small cap)
    if (text === '!wide')
      emit({
        type: 'tool_call',
        id: `${id}w`,
        name: 'Bash',
        input: { parts: Array.from({ length: 80 }, () => 'w'.repeat(5000)) },
      })
    // "!planned": as claude once its plan is approved, out of plan mode
    if (text === '!planned') emit({ type: 'plan', on: false })
    if (text === '!usage')
      emit({ type: 'usage', windows: [{ label: '5h', usedPercent: 90, resetsAt: 1, status: 'warning' }] })
    // "!usage?": as claude while allowed: a window with no percentage
    if (text === '!usage?')
      emit({ type: 'usage', windows: [{ label: '5h', usedPercent: null, resetsAt: 1, status: 'ok' }] })
    emit({ type: 'assistant_text', text: `echo: ${text}` })
    const input = { file: 'fake.txt', text }
    emit({ type: 'tool_call', id, name: 'write', input })
    if (permission === 'ask') {
      const decision = new Promise<{ d: ApprovalDecision; m?: string }>((r) => pending.set(id, (d, m) => r({ d, m })))
      // "!scope <n>": the approval grants a pattern of n characters
      const scope = text.startsWith('!scope ') ? { patterns: ['p'.repeat(Number(text.slice(7)))] } : {}
      // "!plan": the ask is claude's plan (ExitPlanMode)
      emit(
        text === '!plan'
          ? { type: 'approval_request', id, tool: 'ExitPlanMode', input: { plan: '1. do it' } }
          : { type: 'approval_request', id, tool: 'write', input: { ...input, ...scope } },
      )
      const { d, m } = await decision
      if (d === 'deny' || d === 'never') {
        emit({ type: 'tool_result', id, output: m ? `denied: ${m}` : 'denied', isError: true })
        return emit({ type: 'turn_complete' })
      }
    }
    await beforeTool()
    await appendFile(join(cwd, 'fake.txt'), `${text}\n`)
    emit({ type: 'tool_result', id, output: 'ok', isError: false })
    emit({ type: 'context', used: 1000 * n, window: 200_000, compactAt: 180_000 })
    emit({ type: 'turn_complete', costUsd: 0.01, model: model ?? 'fake-default', native: { resume: sid, at: id } })
    // "!mcp <name>:<state> …": its MCP servers' states, as an agent reports them whole
    if (text.startsWith('!mcp '))
      emit({
        type: 'mcp',
        servers: text
          .slice(5)
          .split(' ')
          .map((x) => {
            const [name = '', state] = x.split(':')
            return { name, state: state as McpServer['state'], ...(state === 'failed' && { error: `${name} down` }) }
          }),
      })
  }

  const adapter: Adapter = {
    get agentSessionId() {
      return sid
    },
    send(text, images) {
      fakeSends.push({ text, ...(images && { images }) })
      queue = queue.then(() => turn(text)).catch((e) => emit({ type: 'error', message: String(e) }))
      return Promise.resolve()
    },
    async interrupt() {
      for (const r of pending.values()) r('deny')
      pending.clear()
      for (const r of questions.values()) r(null)
      questions.clear()
    },
    approve(id, decision, message) {
      pending.get(id)?.(decision, message)
      pending.delete(id)
    },
    answer(id, answers) {
      questions.get(id)?.(answers)
      questions.delete(id)
    },
    compact() {
      queue = queue.then(() => {
        emit({ type: 'context', used: 100, window: 200_000, compactAt: 180_000 })
        emit({ type: 'turn_complete', costUsd: 0.01 })
      })
    },
    async commands() {
      return [{ name: 'fake', description: 'a fake command' }]
    },
    // as an agent's restart: the server comes up
    async mcpRestart(name) {
      emit({ type: 'mcp', servers: [{ name, state: 'ok' }] })
    },
    async stopTask(id) {
      emit({
        type: 'task',
        task: { id, kind: 'bash', description: 'fake bg', status: 'stopped', startedAt: 1, endedAt: 2 },
      })
    },
    async configure(c) {
      fakeCalls.push({ call: 'configure', ...c })
      ;({ model, effort } = c)
      if ((c.options?.agent ?? '') !== (options?.agent ?? '')) return 'restart' // agent: a start option, as claude's
    },
    async stop() {
      await adapter.interrupt()
    },
  }
  return adapter
}

export const listModels: ListModels = async () => ({
  models: [
    { id: 'fake-default', name: 'Fake', efforts: ['low', 'high'], defaultEffort: 'low', isDefault: true, fast: 'fast' },
    { id: 'fake-big', name: 'Fake Big', efforts: [] },
  ],
  options: [
    {
      id: 'agent',
      name: 'Agent',
      values: [
        { id: 'build', name: 'build' },
        { id: 'plan', name: 'plan' },
      ],
      default: 'build',
    },
  ],
})

export const listCommands: ListCommands = async () => [{ name: 'review', description: 'fake review' }]

export const listUsage: ListUsage = async () => ({
  account: { kind: 'subscription', plan: 'max' },
  windows: [
    { label: '5h', usedPercent: 10, resetsAt: 1 },
    { label: 'week', usedPercent: 20, resetsAt: 2 },
  ],
})

fake.fork = async (src, o) => {
  fakeForks.calls.push({ ...src, cwd: o.cwd })
  if (fakeForks.fail) throw new Error('fake fork failed')
  return { resume: `fake-fork-${src.at}-${crypto.randomUUID()}` }
}
