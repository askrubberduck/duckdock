// Claude's stream messages as adapter events.
import { type SDKMessage, type SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'

import { capDiff, content } from '../lib/diff.ts'
import { type AdapterEvent, type BgTask, type Hunk, kindOf, type Location, type UsageWindow } from '../protocol.ts'
import { type TaskCalls, taskCalls } from './claude-agents.ts'
import { todosOf } from './todos.ts'
import { claudeAcc } from './turn-usage.ts'
import { usageLimit, limitOrError } from './usage-limit.ts'

// Whole: hostd cuts it to TEXT_CAP after redacting.
const stringify = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : JSON.stringify(b)))
          .join('\n')
      : JSON.stringify(content ?? '')

// The file a call works on: Read/Edit/Write/MultiEdit's file_path, NotebookEdit's notebook_path, Grep/Glob's path.
function locationsOf(input: unknown): Location[] | undefined {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const p = [o.file_path, o.notebook_path, o.path].find((v): v is string => typeof v === 'string' && !!v)
  return p ? [{ path: p }] : undefined
}
// Edit/Write/MultiEdit's tool_use_result: structuredPatch (real line numbers), a created file's content; its file
// filePath, else the call's.
function diffOf(r: unknown, file?: string) {
  const o = (r ?? {}) as { filePath?: unknown; structuredPatch?: unknown; type?: unknown; content?: unknown }
  const path = typeof o.filePath === 'string' ? o.filePath : file
  if (!path) return {}
  if (o.type === 'create' && typeof o.content === 'string')
    return capDiff([{ path, write: true, hunks: content(o.content, '+') }])
  const sp = o.structuredPatch
  if (
    !Array.isArray(sp)
    || !sp.length
    || !sp.every((h) => typeof h?.oldStart === 'number' && typeof h.newStart === 'number' && Array.isArray(h.lines))
  )
    return {}
  return capDiff([
    {
      path,
      hunks: (sp as Hunk[]).map((h) => ({ oldStart: h.oldStart, newStart: h.newStart, lines: h.lines.map(String) })),
    },
  ])
}

// `cost` is per query(): result.total_cost_usd is that query's running total, so turn cost is the delta. A resumed
// query's total continues from the transcript's, so total starts at the chat's stored cost then.
// cost.inTurn: a turn is under way. The CLI runs turns nobody prompted then (a send queued mid-turn, a
// background task's notification): the first main-thread answer after a result, or a result with none, opens one.
// cost.model: the main thread's last answering model (subagents may run another). cost.used: what that
// model's last response put in context (its input, cached or not, plus its output), reported with the window
// at the turn's end; a compaction replaces it with the compacted size for the rest of that turn (the runner asks
// the CLI when it omits post_tokens), and mid-turn too once it moved 1% of the window since cost.sent, the last
// report. cost.window: the last result's, or the CLI's answer before the first. cost.bg: background Agent calls (started
// so, or moved there later); their tool_result is a placeholder and the end comes as a task_notification, mapped to a
// second tool_result. cost.callOf: a task's call, the first one however often it resumes. cost.runs: every task by id, a task event per change
// once it is in the background; out: the output file the CLI named (outs: by tool call, until its task is known);
// calls: Bash and Agent calls' inputs until their result, for their task: task_started names no command and no Agent
// name. A teammate (in_process_teammate) is an agent task always in the background. todos: main-thread TodoWrite
// inputs until their result; a list applies only once its call succeeded. files: calls' files until their result.
type Run = { task: BgTask; bg: boolean; out?: string }
const STATUS = {
  pending: 'running',
  running: 'running',
  paused: 'running',
  completed: 'completed',
  failed: 'failed',
  killed: 'stopped',
} as const
// A plan file Write's content so far, from its input's partial JSON: undefined until its content has begun; null once
// its path is known and is no plan file's (under .claude/plans/, the CLI's default plansDirectory). A trailing escape
// cut in half waits. ponytail: decodes the whole string each delta, a plan's few KB; and a content before its
// file_path (the model writes the path first) streams nothing.
export function planSoFar(json: string): string | null | undefined {
  const path = /"file_path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(json)?.[1]
  if (path === undefined) return
  if (!path.includes('/.claude/plans/')) return null
  const at = /"content"\s*:\s*"/.exec(json)
  if (!at) return
  const raw = /^(?:[^"\\]|\\(?:u[0-9a-fA-F]{4}|[^u]))*/.exec(json.slice(at.index + at[0].length))![0]
  try {
    return JSON.parse(`"${raw}"`) as string
  } catch {
    return // not JSON the model would send (a raw control character): its tool_call shows it whole
  }
}
// A Claude Doc made through the claude.ai connector (artifacts.html 2b): its create or batch call, and its link in the
// tool's answer (frame.artifactUrl). The title: the doc's name in the call.
const CLAUDE_DOC_TOOL = /^mcp__claude_ai_Claude_Docs__(batch|create)$/
// A batch that edits a doc (container.id, no create) makes none.
function claudeDocOf(name: string, input: unknown, output: string): { url: string; title?: string } | null {
  const i = input as { container?: { create?: { name?: unknown } }; name?: unknown; title?: unknown } | null
  if (name.endsWith('__batch') && !i?.container?.create) return null
  let url: unknown
  try {
    // the answer: one JSON object, then the connector's prose for the agent
    url = (JSON.parse(output.split('\n\n')[0]!) as { frame?: { artifactUrl?: unknown } }).frame?.artifactUrl
  } catch {
    return null
  }
  if (typeof url !== 'string' || !url.startsWith('https://claude.ai/artifact/')) return null
  const title = [i?.container?.create?.name, i?.title, i?.name].find((x): x is string => typeof x === 'string' && !!x)
  return { url, ...(title && { title: title.slice(0, 200) }) }
}

// The refusal of a model that needs a newer CLI, from its start alone: another error can quote these words.
const OUTDATED =
  /^\s*(?:API Error: 400 )?Claude Code \S+ does not support this model; version (\d+(?:\.\d+)+) or newer is required\b/
export const claudeOutdated = (text: string) => OUTDATED.exec(text)?.[1] // the version it needs

export function mapClaudeMessage(
  m: SDKMessage,
  cost: {
    total: number
    inTurn?: boolean
    limitMessage?: string
    outdated?: string // the CLI's own text of that refusal (OUTDATED)
    asked?: string // the model the CLI runs: as configured, then as its init says
    limitReset?: number
    model?: string
    used?: number
    sent?: number
    window?: number
    compacted?: boolean
    compacting?: boolean // the CLI's last status said compacting
    bg?: Set<string>
    callOf?: TaskCalls
    runs?: Map<string, Run>
    outs?: Map<string, string>
    calls?: Map<string, unknown>
    todos?: Map<string, unknown>
    files?: Map<string, string>
    docs?: Map<string, { name: string; input: unknown }> // a Claude Doc tool's call (CLAUDE_DOC_TOOL), till its result
    nested?: Set<string>
    subModels?: Map<string, string> // a subagent's model as last sent, by its call
    progress?: Map<string, string>
    acc?: ReturnType<typeof claudeAcc>
    msg?: string // the main thread's model message being streamed (includePartialMessages): its blocks' ids
    plans?: Map<number, { id: string; json: string; sent: number }> // plan files' Writes being streamed, by block index
    remote?: boolean // Remote Control is on: the human can stop a turn on claude.ai too
    stopped?: boolean // interrupt() asked: the turn's error_during_execution is that stop, no error
    at?: string // the turn's last main-thread transcript entry: an answer, or a tool's result after it (an interrupted turn's)
    said?: string // the turn's last main-thread text the model wrote
    outFile?: (session: string, task: string) => string | undefined // a command's output file (claude-agents.ts taskFile)
  },
): AdapterEvent[] {
  const out: AdapterEvent[] = []
  // The main thread's text and thinking as the model writes them (includePartialMessages), a block by its message
  // and index; the assistant message that follows brings each whole. A subagent's stay out.
  if (m.type === 'stream_event') {
    const ev = m.event
    if (m.parent_tool_use_id) return out
    if (ev.type === 'message_start') ((cost.msg = ev.message.id), cost.plans?.clear())
    // plan mode's plan: the CLI has the model Write it to its plans folder (ExitPlanMode's own input comes empty and
    // the CLI fills it from that file), so the Write's content grows as text; its tool_call ends the block
    if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use' && ev.content_block.name === 'Write')
      (cost.plans ??= new Map()).set(ev.index, { id: ev.content_block.id, json: '', sent: 0 })
    const w = ev.type === 'content_block_delta' && ev.delta.type === 'input_json_delta' && cost.plans?.get(ev.index)
    if (w && ev.delta.type === 'input_json_delta') {
      w.json += ev.delta.partial_json
      const text = planSoFar(w.json)
      if (text === null) cost.plans!.delete(ev.index) // another file: not kept
      else if (text && text.length > w.sent)
        (out.push({ type: 'delta', kind: 'text', id: w.id, chunk: text.slice(w.sent) }), (w.sent = text.length))
    }
    if (ev.type === 'content_block_delta' && (ev.delta.type === 'text_delta' || ev.delta.type === 'thinking_delta')) {
      const chunk = ev.delta.type === 'text_delta' ? ev.delta.text : ev.delta.thinking
      const kind = ev.delta.type === 'text_delta' ? 'text' : 'thinking'
      if (chunk) out.push({ type: 'delta', kind, id: `${cost.msg ?? m.session_id}:${ev.index}`, chunk })
    }
    return out
  }
  if (m.type === 'assistant') (cost.acc ??= claudeAcc()).add(m) // main and subagent alike
  const parent = m.type === 'assistant' || m.type === 'user' ? (m.parent_tool_use_id ?? undefined) : undefined
  const p = parent && { parent }
  if (parent) (cost.nested ??= new Set()).add(parent)
  const runs = (cost.runs ??= new Map())
  const start =
    m.type !== 'system' || m.subtype !== 'task_started'
      ? undefined
      : m.task_type === 'local_agent' && !cost.calls?.has(m.tool_use_id ?? '')
        ? 'resumed'
        : 'new'
  const call =
    m.type === 'system'
      ? (cost.callOf ??= taskCalls())(
          'task_id' in m ? m.task_id : undefined,
          'tool_use_id' in m ? m.tool_use_id : undefined,
          start,
        )
      : undefined
  const emit = (r?: Run) =>
    r?.bg && out.push({ type: 'task', task: { ...r.task }, ...(r.out && { outputFile: r.out }) })
  // A fork cuts after the kept turn's last entry, a tool_result too (the SDK's resumeDropsTurn note).
  if (
    (m.type === 'assistant' || (m.type === 'user' && Array.isArray(m.message.content)))
    && !m.parent_tool_use_id
    && m.uuid
  )
    cost.at = m.uuid
  if (m.type === 'system' && m.subtype === 'compact_boundary')
    ((cost.used = m.compact_metadata.post_tokens), (cost.compacted = true))
  // A compaction as it starts (the CLI says compacting till it ends), and a request it sends again.
  if (m.type === 'system' && m.subtype === 'status') {
    if (m.status === 'compacting' && !cost.compacting) out.push({ type: 'notice', kind: 'compact', text: '' })
    cost.compacting = m.status === 'compacting'
  }
  if (m.type === 'system' && m.subtype === 'api_retry')
    out.push({ type: 'notice', kind: 'retry', text: m.error, n: m.attempt, of: m.max_retries })
  // A refusal the CLI answers on another model (its safeguards' fallback), and a line it shows as a warning.
  if (m.type === 'system' && m.subtype === 'model_refusal_fallback')
    out.push({ type: 'notice', kind: 'reroute', model: m.fallback_model, text: m.content })
  if (m.type === 'system' && m.subtype === 'informational' && m.level === 'warning')
    out.push({ type: 'notice', kind: 'warning', text: m.content })
  if (!cost.inTurn && ((m.type === 'assistant' && !m.parent_tool_use_id) || m.type === 'result')) {
    cost.inTurn = true
    out.push({ type: 'turn_started' })
  }
  if (m.type === 'system' && m.subtype === 'init') cost.asked = m.model
  if (m.type === 'assistant') {
    if (!m.parent_tool_use_id && (m.error === 'rate_limit' || m.message.model === '<synthetic>')) {
      const text = m.message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
      if (m.error === 'rate_limit' || usageLimit(text)) {
        cost.limitMessage = text || 'Usage limit reached'
        return out
      }
      if (cost.asked && claudeOutdated(text)) {
        cost.outdated = text
        return out
      }
    }
    if (!m.parent_tool_use_id && m.message.model) cost.model = m.message.model
    const u = m.message.usage
    if (!m.parent_tool_use_id && !cost.compacted && u?.input_tokens !== undefined)
      cost.used =
        u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + u.output_tokens
    if (
      !m.parent_tool_use_id
      && cost.window
      && cost.used !== undefined
      && !(Math.abs(cost.used - (cost.sent ?? -Infinity)) < cost.window / 100)
    )
      out.push({ type: 'context', used: (cost.sent = cost.used), window: cost.window })
    // a subagent's model, on its first event and when it changes (not "<synthetic>")
    const mm = m.message.model,
      sub = parent && mm && !mm.startsWith('<') && cost.subModels?.get(parent) !== mm ? mm : undefined
    let tag = sub ? { model: sub } : undefined
    const once = () => {
      const x = tag
      tag = undefined
      return x
    }
    for (const b of m.message.content) {
      if (b.type === 'text') {
        if (!p && m.message.model !== '<synthetic>') cost.said = b.text // the CLI's own error text stays an error
        out.push({ type: 'assistant_text', text: b.text, ...p, ...once() })
      } else if (b.type === 'thinking' && b.thinking) out.push({ type: 'thinking', text: b.thinking, ...p, ...once() })
      else if (b.type === 'tool_use') {
        const locations = locationsOf(b.input)
        out.push({
          type: 'tool_call',
          id: b.id,
          name: b.name,
          input: b.input,
          kind: kindOf(b.name),
          ...(locations && { locations }),
          ...p,
          ...once(),
        })
        if (locations) (cost.files ??= new Map()).set(b.id, locations[0]!.path)
        if (b.name === 'TodoWrite' && !m.parent_tool_use_id)
          (cost.todos ??= new Map()).set(b.id, (b.input as { todos?: unknown })?.todos) // a subagent's own list is not the chat's
        if (b.name === 'Bash' || b.name === 'Agent' || b.name === 'Task') (cost.calls ??= new Map()).set(b.id, b.input)
        if (CLAUDE_DOC_TOOL.test(b.name)) (cost.docs ??= new Map()).set(b.id, { name: b.name, input: b.input })
      }
    }
    if (parent && sub && !tag) (cost.subModels ??= new Map()).set(parent, sub) // sent: an event carried it
  } else if (m.type === 'user' && Array.isArray(m.message.content)) {
    // tool_use_result names no call, only its file: the result whose call named that file has it (the one result, else).
    const results = m.message.content.filter((b) => b.type === 'tool_result')
    const fp = (m.tool_use_result as { filePath?: unknown } | undefined)?.filePath
    const owner =
      results.find((b) => fp !== undefined && cost.files?.get(b.tool_use_id) === fp)
      ?? (results.length === 1 ? results[0] : undefined)
    for (const b of results) {
      const diff = b === owner && !b.is_error ? diffOf(m.tool_use_result, cost.files?.get(b.tool_use_id)) : undefined
      out.push({
        type: 'tool_result',
        id: b.tool_use_id,
        output: stringify(b.content),
        isError: b.is_error ?? false,
        ...p,
        ...diff,
      })
      cost.files?.delete(b.tool_use_id)
      // a Claude Doc it made: an artifact of its link (hostd drops it while the Labs' artifacts are off)
      const call = cost.docs?.get(b.tool_use_id)
      const doc = call && !b.is_error && claudeDocOf(call.name, call.input, stringify(b.content))
      if (doc)
        out.push({ type: 'artifact', path: doc.url, url: doc.url, doc: true, ...(doc.title && { title: doc.title }) })
      cost.docs?.delete(b.tool_use_id)
      if (cost.todos?.has(b.tool_use_id)) {
        if (!b.is_error) out.push(...todosOf(cost.todos.get(b.tool_use_id)))
        cost.todos.delete(b.tool_use_id)
      }
      ;(cost.nested?.delete(b.tool_use_id),
        cost.progress?.delete(b.tool_use_id),
        cost.calls?.delete(b.tool_use_id),
        cost.subModels?.delete(b.tool_use_id)) // a call's end (a background one's placeholder: they come back)
    }
    // A background Bash's placeholder result names its output file ("…written to: <path>. You will be notified…": a path
    // with whitespace is missed); a background Agent's tool_use_result does.
    const r =
      results.length === 1
        ? (m.tool_use_result as { backgroundTaskId?: unknown; status?: unknown; outputFile?: unknown } | undefined)
        : undefined
    const file =
      r?.status === 'async_launched' && typeof r.outputFile === 'string'
        ? r.outputFile
        : r?.backgroundTaskId
          ? stringify(results[0]!.content).match(/Output is being written to: (\S+?)\.?(?:\s|$)/)?.[1]
          : undefined
    if (file) {
      const tool = results[0]!.tool_use_id
      ;(cost.outs ??= new Map()).set(tool, file)
      const run = [...runs.values()].find((x) => x.task.tool === tool && !x.out)
      if (run) ((run.out = file), emit(run))
    }
  } else if (m.type === 'system' && m.subtype === 'task_started') {
    if (m.is_backgrounded && call) (cost.bg ??= new Set()).add(call)
    // Bash, Agent, teammate and workflow tasks only: other kinds' output paths (mcp_task) are not the CLI's own files.
    // A workflow is an agent task of type "workflow", always in the background: its Workflow call returns at once
    // (checked live, 2026-12-05) and the task runs on, one subagent for hostd's count however many agents it runs.
    const mate = m.task_type === 'in_process_teammate',
      flow = m.task_type === 'local_workflow'
    if (m.task_id && !m.ambient && (m.task_type === 'local_bash' || m.task_type === 'local_agent' || mate || flow)) {
      const run: Run = {
        task: {
          id: m.task_id,
          kind: m.task_type === 'local_bash' ? 'bash' : 'agent',
          description: m.description,
          status: 'running',
          startedAt: Date.now(),
          ...(call && { tool: call }),
          ...(flow && { agentType: 'workflow' }),
        },
        bg: mate || flow || !!m.is_backgrounded,
      }
      const file = call && cost.outs?.get(call)
      if (file) run.out = file
      const i = (call && cost.calls?.get(call)) as
        | { command?: unknown; name?: unknown; subagent_type?: unknown }
        | undefined
      const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
      if (run.task.kind === 'bash' && str(i?.command)) run.task.command = str(i?.command) // whole: hostd cuts it after redacting
      const was = runs.get(m.task_id)?.task // the run it resumes
      const name = run.task.kind === 'agent' && (str(i?.name) ?? was?.name),
        type = run.task.kind === 'agent' && (m.subagent_type || str(i?.subagent_type) || was?.agentType)
      if (name) run.task.name = name
      if (type) run.task.agentType = type
      runs.set(m.task_id, run)
      emit(run)
      // a command its call waits for, told of once it has run about 2 s: the SDK sends none of its output till its end
      const path = call && run.task.kind === 'bash' && !run.bg && cost.outFile?.(m.session_id, m.task_id)
      if (path) out.push({ type: 'output_file', id: call, path })
    }
  } else if (m.type === 'system' && m.subtype === 'task_progress') {
    // Where the subagent's own tool calls come too (cost.nested), they say more than a tool's name; a summary still shows,
    // else its tokens alone. A report like the last one for that call (its tokens by the thousand) is dropped: each is
    // stored and sent to every client.
    const text = m.summary || (!cost.nested?.has(call ?? '') && m.last_tool_name) || '',
      said = `${text}\0${m.usage.tool_uses}\0${Math.floor(m.usage.total_tokens / 1000)}`
    if (call && (text || m.usage.total_tokens) && (cost.progress ??= new Map()).get(call) !== said) {
      cost.progress.set(call, said)
      out.push({
        type: 'progress',
        text,
        tools: m.usage.tool_uses,
        tokens: m.usage.total_tokens,
        parent: call,
      })
    }
  } else if (m.type === 'system' && m.subtype === 'task_updated') {
    if (m.patch.is_backgrounded && call) (cost.bg ??= new Set()).add(call)
    const run = runs.get(m.task_id)
    if (run) {
      if (m.patch.is_backgrounded) run.bg = true
      if (m.patch.description) run.task.description = m.patch.description
      if (m.patch.status) run.task.status = STATUS[m.patch.status]
      if (run.task.status !== 'running') run.task.endedAt ??= m.patch.end_time ?? Date.now()
      emit(run)
    }
  } else if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
    // Every kind (Monitor, workflows, teammates too, which make no task events); ambient ones are housekeeping.
    out.push({ type: 'background', live: m.tasks.filter((x) => !x.ambient).length })
  } else if (m.type === 'prompt_suggestion') {
    if (m.suggestion.trim()) out.push({ type: 'suggestion', text: m.suggestion.trim() })
  } else if (m.type === 'system' && m.subtype === 'task_notification') {
    // its tokens in all, before the result that ends its row
    if (call && m.usage && runs.get(m.task_id)?.task.kind !== 'bash')
      out.push({
        type: 'progress',
        text: '',
        tools: m.usage.tool_uses,
        tokens: m.usage.total_tokens,
        parent: call,
      })
    if (call && cost.bg?.delete(call))
      out.push({ type: 'tool_result', id: call, output: m.summary, isError: m.status !== 'completed' })
    const run = runs.get(m.task_id)
    if (run) {
      run.task.status = m.status
      run.task.endedAt ??= Date.now()
      if (m.output_file) run.out = m.output_file
      emit(run)
    }
  } else if (m.type === 'conversation_reset') {
    // /clear (and plan-mode exit's clear): an init with the new session's id follows, then a result.
    cost.used = cost.sent = undefined
    out.push({ type: 'cleared' })
  } else if (m.type === 'rate_limit_event') {
    const w = rateLimitWindow(m.rate_limit_info)
    if (w) out.push({ type: 'usage', windows: [w] })
    const info = m.rate_limit_info
    if (info.status === 'rejected' && !info.isUsingOverage && !info.overageInUse && info.resetsAt !== undefined)
      cost.limitReset = Math.max(cost.limitReset ?? 0, info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt)
  } else if (m.type === 'result') {
    const away = !!cost.remote && !cost.stopped && !!m.terminal_reason?.startsWith('aborted') // stopped on claude.ai
    const stop = (cost.stopped || away) && m.subtype === 'error_during_execution'
    cost.stopped = false
    const problem =
      cost.limitMessage
      ?? cost.outdated
      ?? (m.subtype !== 'success'
        ? `${m.subtype} ${m.errors.join('; ')}`.trim()
        : m.is_error && m.result !== cost.said // the CLI may flag a turn with its own last text and no cause: no error
          ? m.result || 'API error'
          : undefined)
    cost.said = undefined
    const min =
      problem && !cost.limitMessage
        ? [problem, ...(m.subtype === 'success' ? [] : m.errors)].map(claudeOutdated).find(Boolean)
        : undefined
    if (min && cost.asked && !stop)
      out.push({
        type: 'error',
        message: `claude: ${problem}`,
        outdated: { agent: 'claude', model: cost.asked.replace(/\[1m\]$/, ''), min },
      })
    else if (problem && !stop)
      out.push(limitOrError(`claude: ${problem}`, { confirmed: !!cost.limitMessage, resetAt: cost.limitReset }))
    cost.limitMessage = cost.limitReset = cost.outdated = undefined
    const d = m.total_cost_usd - cost.total
    cost.total = m.total_cost_usd
    const ws = Object.entries(m.modelUsage ?? {})
    const window = (cost.window = (ws.find(([k]) => k === cost.model) ?? ws[0])?.[1].contextWindow)
    if (cost.used !== undefined && window) out.push({ type: 'context', used: (cost.sent = cost.used), window })
    cost.compacted = false
    const usage = cost.acc?.take() ?? []
    out.push({
      type: 'turn_complete',
      costUsd: d >= 0 ? d : cost.total,
      ...(cost.model && { model: cost.model }),
      ...(usage.length && { usage }),
      ...(cost.at && { native: { resume: m.session_id, at: cost.at } }),
      ...(away && { stopped: true as const }),
    }) // a drop means the total was reset (/clear)
    cost.at = undefined
    cost.inTurn = false
    // Sends queued meanwhile run next, without another prompt.
    if ((m.queued_turn_count ?? 0) > 0) ((cost.inTurn = true), out.push({ type: 'turn_started' }))
  }
  return out
}

// A plan window's label by its key: five_hour, seven_day, and any seven_day_<scope> ("seven_day_opus": "week:Opus");
// the overage ones are extra usage, not a plan window.
export function windowOf(k: string | undefined): string | null {
  if (k === 'five_hour') return '5h'
  if (k === 'seven_day') return 'week'
  const x = k?.match(/^seven_day_(?!overage)(.+)$/)?.[1]
  return x ? `week:${x[0]!.toUpperCase()}${x.slice(1).replaceAll('_', ' ')}` : null
}
// utilization: rate_limit_event's is a 0..1 fraction (the usage answer's is a percentage, see claudeUsage).
export function rateLimitWindow(r: SDKRateLimitInfo): UsageWindow | null {
  const label = windowOf(r.rateLimitType)
  if (!label) return null
  const u = r.utilization
  return {
    label,
    usedPercent: u === undefined ? null : Math.round(u * 100),
    resetsAt: r.resetsAt === undefined ? null : r.resetsAt < 1e12 ? r.resetsAt * 1000 : r.resetsAt,
    status: r.status === 'allowed' ? 'ok' : r.status === 'allowed_warning' ? 'warning' : 'rejected',
  }
}
