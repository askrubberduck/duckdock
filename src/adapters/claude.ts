import { readFileSync } from 'node:fs'
import os from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

import {
  forkSession,
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
  type AccountInfo,
  type EffortLevel,
  type ModelInfo as SdkModel,
  type Options,
  type PermissionMode as SdkPermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type SDKControlGetContextUsageResponse,
  type SDKControlGetUsageResponse,
  type SDKControlInitializeResponse,
  type SDKMessage,
  type SDKRateLimitInfo,
  type SDKUserMessage,
  type SessionMessage,
  type SlashCommand as SdkCommand,
} from '@anthropic-ai/claude-agent-sdk'
import type { AskUserQuestionInput } from '@anthropic-ai/claude-agent-sdk/sdk-tools'

import { capDiff, content } from '../diff.ts'
import { claudeLine, claudeSettingsEnv, subagentInput } from '../external-schema.ts'
import { which } from '../hostd/proc.ts'
import {
  MCP_READ_TOOLS,
  MCP_CALL_SEC,
  type AdapterEvent,
  type AgentOption,
  type AdapterFactory,
  type AdapterImage,
  type AdapterStart,
  type BgTask,
  type Hunk,
  kindOf,
  type Location,
  type AgentUsage,
  type ApprovalDecision,
  type ListCommands,
  type ListModels,
  type ListUsage,
  type McpServer,
  type ModelInfo,
  type PermissionMode,
  type Question,
  type SlashCommand,
  type SubagentAnswer,
  type SubagentStart,
  type UsageWindow,
  type AgentModule,
} from '../protocol.ts'
import { isObj, parse } from '../settings-schema.ts'
import { words } from '../shell-words.ts'
import { isStep, type AgentImport, type Found, type Step } from './import.ts'
import { schemaContent, schemaQuestions } from './questions.ts'
import { todosOf } from './todos.ts'
import { claudeAcc } from './turn-usage.ts'
import { usageLimit, limitOrError } from './usage-limit.ts'

// Whole: hostd cuts it to TEXT_CAP after redacting.
const stringify = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((b) => (b?.type === 'text' ? b.text : JSON.stringify(b))).join('\n')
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
// so, or moved there later: cost.tasks maps task ids to calls); their tool_result is a placeholder and the end
// comes as a task_notification, mapped to a second tool_result. cost.runs: every task by id, a task event per change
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

export function mapClaudeMessage(
  m: SDKMessage,
  cost: {
    total: number
    inTurn?: boolean
    limitMessage?: string
    limitReset?: number
    model?: string
    used?: number
    sent?: number
    window?: number
    compacted?: boolean
    compacting?: boolean // the CLI's last status said compacting
    bg?: Set<string>
    tasks?: Map<string, string>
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
    stopped?: boolean // interrupt() asked: the turn's error_during_execution is that stop, no error
    at?: string // the turn's last main-thread transcript entry: an answer, or a tool's result after it (an interrupted turn's)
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
  if (m.type === 'assistant') {
    if (!m.parent_tool_use_id && (m.error === 'rate_limit' || m.message.model === '<synthetic>')) {
      const text = m.message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
      if (m.error === 'rate_limit' || usageLimit(text)) {
        cost.limitMessage = text || 'Usage limit reached'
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
      if (b.type === 'text') out.push({ type: 'assistant_text', text: b.text, ...p, ...once() })
      else if (b.type === 'thinking' && b.thinking) out.push({ type: 'thinking', text: b.thinking, ...p, ...once() })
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
    if (m.tool_use_id) (cost.tasks ??= new Map()).set(m.task_id, m.tool_use_id)
    if (m.is_backgrounded && m.tool_use_id) (cost.bg ??= new Set()).add(m.tool_use_id)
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
          ...(m.tool_use_id && { tool: m.tool_use_id }),
          ...(flow && { agentType: 'workflow' }),
        },
        bg: mate || flow || !!m.is_backgrounded,
      }
      const file = m.tool_use_id && cost.outs?.get(m.tool_use_id)
      if (file) run.out = file
      const i = (m.tool_use_id && cost.calls?.get(m.tool_use_id)) as
        | { command?: unknown; name?: unknown; subagent_type?: unknown }
        | undefined
      const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
      if (run.task.kind === 'bash' && str(i?.command)) run.task.command = str(i?.command) // whole: hostd cuts it after redacting
      const name = run.task.kind === 'agent' && str(i?.name),
        type = run.task.kind === 'agent' && (m.subagent_type || str(i?.subagent_type))
      if (name) run.task.name = name
      if (type) run.task.agentType = type
      runs.set(m.task_id, run)
      emit(run)
    }
  } else if (m.type === 'system' && m.subtype === 'task_progress') {
    // Where the subagent's own tool calls come too (cost.nested), they say more than a tool's name; a summary still shows.
    // A report like the last one for that call is dropped: each is stored and sent to every client.
    const text = m.summary || (!cost.nested?.has(m.tool_use_id ?? '') && m.last_tool_name),
      said = `${text}\0${m.usage.tool_uses}`
    if (m.tool_use_id && text && (cost.progress ??= new Map()).get(m.tool_use_id) !== said) {
      cost.progress.set(m.tool_use_id, said)
      out.push({ type: 'progress', text, tools: m.usage.tool_uses, parent: m.tool_use_id })
    }
  } else if (m.type === 'system' && m.subtype === 'task_updated') {
    const id = cost.tasks?.get(m.task_id)
    if (m.patch.is_backgrounded && id) (cost.bg ??= new Set()).add(id)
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
    if (m.tool_use_id && cost.bg?.delete(m.tool_use_id))
      out.push({ type: 'tool_result', id: m.tool_use_id, output: m.summary, isError: m.status !== 'completed' })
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
    const stop = cost.stopped && m.subtype === 'error_during_execution'
    cost.stopped = false
    const problem =
      cost.limitMessage
      ?? (m.subtype !== 'success'
        ? `${m.subtype} ${m.errors.join('; ')}`.trim()
        : m.is_error
          ? m.result || 'API error'
          : undefined)
    if (problem && !stop)
      out.push(limitOrError(`claude: ${problem}`, { confirmed: !!cost.limitMessage, resetAt: cost.limitReset }))
    cost.limitMessage = cost.limitReset = undefined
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
    }) // a drop means the total was reset (/clear)
    cost.at = undefined
    cost.inTurn = false
    // Sends queued meanwhile run next, without another prompt.
    if ((m.queued_turn_count ?? 0) > 0) ((cost.inTurn = true), out.push({ type: 'turn_started' }))
  }
  return out
}

// What answering "always" with these suggestions grants, in words.
const WHERE = {
  session: "this chat's agent session",
  localSettings: "this project's local settings",
  projectSettings: "this project's settings",
  userSettings: 'your user settings',
  cliArg: 'this run',
} as const
function alwaysOf(us: PermissionUpdate[]): string {
  return us
    .map((u) => {
      const what =
        u.type === 'addRules' || u.type === 'replaceRules'
          ? `${u.behavior} ${u.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : `every ${r.toolName} call`)).join(', ')}`
          : u.type === 'addDirectories'
            ? `access to ${u.directories.join(', ')}`
            : u.type === 'setMode'
              ? `permission mode ${u.mode}`
              : u.type === 'removeRules'
                ? `remove rules ${u.rules.map((r) => r.toolName).join(', ')}`
                : `remove access to ${u.directories.join(', ')}`
      return `${what} (in ${WHERE[u.destination] ?? u.destination})`
    })
    .join('; ')
}

// A user message's content: the text alone, or image blocks (base64) then the text.
export function claudeContent(text: string, images?: AdapterImage[]): SDKUserMessage['message']['content'] {
  if (!images?.length) return text
  return [
    ...images.map((i) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: i.mime, data: i.data },
    })),
    ...(text ? [{ type: 'text' as const, text }] : []),
  ]
}

const compactAt = (c: SDKControlGetContextUsageResponse) =>
  c.isAutoCompactEnabled && c.autoCompactThreshold ? { compactAt: c.autoCompactThreshold } : {}

// The "default" row names no model of its own: it marks the first row resolving to the same model.
export function claudeModels(ms: SdkModel[]): ModelInfo[] {
  const def = ms.find((m) => m.value === 'default')
  const rows = ms.filter((m) => m !== def)
  const d = def && rows.find((m) => (m.resolvedModel ?? m.value) === (def.resolvedModel ?? def.value))
  return rows.map((m) => ({
    id: m.value,
    name: m.displayName,
    efforts: m.supportedEffortLevels ?? [],
    ...(m === d && { isDefault: true }),
    ...(m.supportsFastMode && { fast: 'fast' }),
  }))
}

// Rows can share a name; /name runs the CLI's own (builtin) one, so that is the one listed.
// Skills and custom commands first: ~80 builtins would fill the popup.
export function claudeCommands(cs: SdkCommand[]): SlashCommand[] {
  const kept = [...cs]
    .sort((a, b) => Number(!!b.builtin) - Number(!!a.builtin))
    .filter((c, i, all) => all.findIndex((x) => x.name === c.name) === i)
  return [...kept.filter((c) => !c.builtin), ...kept.filter((c) => c.builtin)].map((c) => ({
    name: c.name,
    description: c.description,
    ...(c.argumentHint && { argumentHint: c.argumentHint }),
  }))
}

// The SDK wants a path: the setting, else a lookup in the PATH the agent runs with (an env PATH set in duckdock's
// layers wins over hostd's, as for codex and opencode, which are spawned by name).
export const claudeExe = (o: { binary?: string; env?: Record<string, string> }) =>
  o.binary ?? which('claude', o.env?.PATH)
const mustExe = (o: { binary?: string; env?: Record<string, string> }) => {
  const exe = claudeExe(o)
  if (!exe) throw new Error('claude executable not found on PATH')
  return exe
}

// A query() that never gets a prompt: the CLI answers control requests from its init, no model call.
async function idle<T>(o: Parameters<ListModels>[0], f: (q: ReturnType<typeof query>) => Promise<T>) {
  const exe = mustExe(o)
  const abortController = new AbortController()
  o.signal?.addEventListener('abort', () => abortController.abort())
  const q = query({
    prompt: (async function* () {
      await new Promise(() => {})
    })(),
    options: {
      pathToClaudeCodeExecutable: exe,
      cwd: o.cwd,
      env: { ...process.env, ...o.env },
      settingSources: o.untrusted ? ['user'] : ['user', 'project', 'local'],
      abortController,
    },
  })
  try {
    return await f(q)
  } finally {
    q.close()
  }
}
// agent: the main thread runs as that agent (none: claude itself). outputStyle: default is the one set in its settings.
export function claudeAgentOptions(
  init: Pick<SDKControlInitializeResponse, 'agents' | 'output_style' | 'available_output_styles'>,
): AgentOption[] {
  const opts: AgentOption[] = [
    {
      id: 'agent',
      name: 'Agent',
      values: (init.agents ?? []).map((a) => ({
        id: a.name,
        name: a.name,
        ...(a.description && { description: a.description }),
      })),
    },
    {
      id: 'outputStyle',
      name: 'Output style',
      values: (init.available_output_styles ?? []).map((s) => ({ id: s, name: s })),
      ...(init.output_style && { default: init.output_style }),
    },
  ]
  return opts.filter((x) => x.values.length)
}
export const listModels: ListModels = (o) =>
  idle(o, async (q) => {
    const [ms, init] = await Promise.all([q.supportedModels(), q.initializationResult()])
    return { models: claudeModels(ms), options: claudeAgentOptions(init) }
  })
export const listCommands: ListCommands = (o) => idle(o, async (q) => claudeCommands(await q.supportedCommands()))

// A plan window's label by its key: five_hour, seven_day, and any seven_day_<scope> ("seven_day_opus": "week:Opus");
// the overage ones are extra usage, not a plan window.
function windowOf(k: string | undefined): string | null {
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
export function claudeUsage(a: AccountInfo, u: SDKControlGetUsageResponse | null): Omit<AgentUsage, 'fetchedAt'> {
  const plan = u?.subscription_type ?? undefined
  const account = {
    kind: plan ? 'subscription' : a.apiKeySource ? 'apiKey' : 'other',
    ...(plan && { plan }),
    ...(a.email && { email: a.email }),
  } as const
  const r = u?.rate_limits
  if (!r) return { account, windows: [], ...(account.kind === 'subscription' && { error: 'plan limits unavailable' }) }
  const win = (
    label: string | null,
    w?: { utilization: number | null; resets_at: string | null } | null,
  ): UsageWindow[] =>
    label && w ? [{ label, usedPercent: w.utilization, resetsAt: w.resets_at ? Date.parse(w.resets_at) : null }] : []
  const windows = [
    ...Object.entries(r).flatMap(([k, w]) => (w && !Array.isArray(w) && 'resets_at' in w ? win(windowOf(k), w) : [])),
    ...(r.model_scoped ?? []).flatMap((m) => win(`week:${m.display_name}`, m)),
  ].filter((w, i, all) => all.findIndex((x) => x.label === w.label) === i)
  const x = r.extra_usage
  // Amounts come in the currency's minor units (cents for USD).
  const unit =
    10
    ** new Intl.NumberFormat('en', { style: 'currency', currency: x?.currency || 'USD' }).resolvedOptions()
      .maximumFractionDigits!
  const credits = x?.is_enabled
    ? {
        used: (x.used_credits ?? 0) / unit,
        limit: x.monthly_limit === null ? null : x.monthly_limit / unit,
        ...(x.currency && { currency: x.currency }),
        source: 'claude extra usage' as const,
      }
    : undefined
  return { account, windows, ...(credits && { credits }) }
}
// Usage is experimental in the SDK: a failure there still reports the account.
export const listUsage: ListUsage = (o) =>
  idle({ ...o, untrusted: true }, async (q) => {
    const a = await q.accountInfo()
    const u = await q
      .usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
      .catch(() => null)
    return claudeUsage(a, u)
  })

// One answer to text under system: no tools, no settings, one turn, no transcript.
export const oneShotOptions = (o: {
  system: string
  model: string
  effort?: string
  fast?: boolean
  exe: string
  env?: Record<string, string>
  cwd: string
  abortController: AbortController
}): Options => ({
  pathToClaudeCodeExecutable: o.exe,
  cwd: o.cwd,
  env: { ...process.env, ...o.env },
  model: o.model,
  effort: o.effort as EffortLevel | undefined, // validated by the CLI
  ...(o.fast && { settings: { fastMode: true } }),
  tools: [],
  maxTurns: 1,
  settingSources: [],
  persistSession: false,
  systemPrompt: o.system,
  abortController: o.abortController,
})
export async function oneShot(o: {
  text: string
  system: string
  model: string
  effort?: string
  fast?: boolean
  binary?: string
  env?: Record<string, string>
  cwd: string
  signal: AbortSignal
}) {
  const exe = mustExe(o)
  const abortController = new AbortController()
  o.signal.addEventListener('abort', () => abortController.abort())
  const q = query({ prompt: o.text, options: oneShotOptions({ ...o, exe, abortController }) })
  try {
    for await (const m of q) {
      if (m.type !== 'result') continue
      if (m.subtype !== 'success' || m.is_error)
        throw new Error(`claude: ${m.subtype === 'success' ? m.result : m.errors.join('; ')}`) // whole: hostd cuts it once redacted
      return { text: m.result, usd: m.total_cost_usd ?? 0 }
    }
    throw new Error('claude exited without an answer')
  } finally {
    q.close()
  }
}

const workMode = (p: PermissionMode): SdkPermissionMode => (p === 'bypass' ? 'bypassPermissions' : 'default')

// The deny rules a "never" answer adds: the suggestions' rules (what "always" would allow), as settings strings.
export const neverRules = (us: PermissionUpdate[]) =>
  us.flatMap((u) =>
    u.type === 'addRules' || u.type === 'replaceRules'
      ? u.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName))
      : [],
  )

// The command words a Bash suggestion's prefix rule names (Bash(git push:*), Bash(npm run *)): "Always…"'s first cut.
// An exact rule (Bash(npm test)) or one with another wildcard proposes nothing: its words are not a prefix.
export const bashPrefix = (us: PermissionUpdate[] | undefined) => {
  for (const u of us ?? [])
    if (u.type === 'addRules' || u.type === 'replaceRules')
      for (const r of u.rules) {
        const p =
          r.toolName === 'Bash' && r.ruleContent && /(:\*| \*)$/.test(r.ruleContent)
            ? r.ruleContent.replace(/(:\*| \*)$/, '')
            : ''
        const ws = p && !p.includes('*') ? words(p) : null
        if (ws?.length) return ws
      }
  return undefined
}
// The MCP servers as claude reports them (init's mcp_servers, mcpServerStatus): needs-auth waits for a sign-in,
// pending is starting, connected and disabled are no trouble. A claude.ai connector's sign-in is the account's, on
// claude.ai (`claude mcp login` cannot do it): no trouble of the chat's.
export const claudeMcp = (ss: readonly { name: string; status: string; error?: string }[]): McpServer[] =>
  ss.map((x) => ({
    name: x.name,
    state:
      x.status === 'failed'
        ? 'failed'
        : x.status === 'needs-auth' && !x.name.startsWith('claude.ai ')
          ? 'auth'
          : x.status === 'pending'
            ? 'starting'
            : 'ok',
    ...(x.error && { error: x.error }),
  }))

// claude's tools that start its own subagents (Task: the Agent tool's older name).
const SUBAGENT_TOOLS = new Set(['Agent', 'Task', 'Workflow'])
const MANAGED =
  process.platform === 'darwin'
    ? '/Library/Application Support/ClaudeCode/managed-settings.json'
    : '/etc/claude-code/managed-settings.json'
// The CLI's default subagent model, as it reads it: CLAUDE_CODE_SUBAGENT_MODEL in the chat's env or in the env of a
// settings file it loads (user, the repo's when trusted, managed: the later wins). FORCE (on): it runs every start
// but a fork, whatever model the start or its type names. ponytail: a model mix the server sets in the CLI is not
// seen here; read it when the SDK reports the effective subagent model.
function subagentDefault(o: Pick<AdapterStart, 'env' | 'cwd' | 'trusted'>) {
  const env: Record<string, unknown> = { ...process.env, ...o.env },
    files = [
      join(configDir({ ...process.env, ...o.env }), 'settings.json'),
      ...(o.trusted ? [join(o.cwd, '.claude/settings.json'), join(o.cwd, '.claude/settings.local.json')] : []),
      MANAGED,
    ]
  for (const f of files) {
    const json = (() => {
      try {
        return JSON.parse(readFileSync(f, 'utf8')) as unknown
      } catch {
        return null // none there, or not JSON: the CLI reads none either
      }
    })()
    Object.assign(env, claudeSettingsEnv.safeParse(json).data?.env)
  }
  const m = typeof env.CLAUDE_CODE_SUBAGENT_MODEL === 'string' ? env.CLAUDE_CODE_SUBAGENT_MODEL.trim() : ''
  return {
    model: m && m !== 'inherit' && m !== 'default' ? m : undefined,
    force:
      !!env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE && !['0', 'false'].includes(String(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE)),
  }
}
// What a subagent start runs, for hostd's check (AdapterStart.subagent): a fork, the chat's model always; else the
// model its call names, else its agent type's (agents: the session's own list, the human's .claude/agents too), else
// the default subagent model (subagentDefault), else the chat's (inherit, no type). A type the session does not list:
// unknown. A Workflow names none: its agents pick their own, and hostd only counts it. A start whose model neither it,
// its type nor FORCE sets is open: hostd may pick one (spawn.native duckdock), an alias the Agent tool takes.
// the Agent tool's model and effort enums (sdk-tools AgentInput)
const AGENT_MODELS = ['sonnet', 'opus', 'haiku', 'fable'],
  AGENT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
type SubagentSdk = {
  supportedAgents: () => Promise<{ name: string; model?: string }[]>
  supportedModels: () => Promise<{ value: string; resolvedModel?: string }[]>
}
async function subagentOf(
  tool: string,
  input: unknown,
  call: string,
  o: Pick<AdapterStart, 'env' | 'cwd' | 'trusted'>,
  sdk?: SubagentSdk,
): Promise<SubagentStart> {
  const i = subagentInput.safeParse(input).data,
    type = i?.subagent_type ?? undefined
  // the model menu's aliases and the id each names now: hostd matches a model through them alone
  const rows = (await sdk?.supportedModels().catch(() => undefined)) ?? [],
    aliases = Object.fromEntries(
      rows.flatMap((r) => (r.resolvedModel && r.resolvedModel !== r.value ? [[r.value, r.resolvedModel]] : [])),
    )
  const at = { tool, call, ...(type && { type }), ...(rows.length && { aliases }) }
  if (tool === 'Workflow') return { ...at, check: 'none' }
  if (type === 'fork') return { ...at, check: 'chat' } // a fork runs the chat's own model always
  const d = subagentDefault(o),
    or = (m: string | undefined): SubagentStart =>
      m && m !== 'inherit' ? { ...at, check: 'model', model: m } : { ...at, check: 'chat' }
  if (d.force) return or(d.model)
  if (i?.model) return or(i.model)
  const about = [i?.description, i?.prompt?.slice(0, 2000)].filter(Boolean).join('\n\n').slice(0, 4000),
    open = { open: true, takes: AGENT_MODELS, efforts: AGENT_EFFORTS, ...(about && { about }) }
  if (!type) return { ...or(d.model), ...open }
  const def = (await sdk?.supportedAgents().catch(() => undefined))?.find((a) => a.name === type)
  if (!def) return { ...at, check: 'unknown' }
  if (def.model && def.model !== 'inherit') return or(def.model)
  return { ...or(def.model ?? d.model), ...open }
}
// query()'s options for an agent session. pending: approval resolvers by id, which approve() answers; asked: question
// resolvers by id, which answer() answers (null: declined, as an abort). deny: takes a "never" answer's deny rules
// (a deny result carries no updatedPermissions; the adapter adds them to the session's flag settings).
export function claudeOptions(
  opts: AdapterStart,
  exe: string,
  pending: Map<string, (d: ApprovalDecision, message?: string, stop?: boolean) => void>,
  asked = new Map<string, (a: string[][] | null) => void>(),
  deny: (rules: string[]) => void = () => {},
  sdk?: SubagentSdk, // the session's query: its agent types and its models
): Options {
  // "never" answers: the same tool and input again, and, for a directory grant, any later ask for a path under one
  // are refused unasked (the CLI has no deny for directories).
  const neverDirs: string[] = [],
    never = new Set<string>()
  const underNever = (input: Record<string, unknown>, blocked?: string) =>
    [blocked, input.file_path, input.path, input.notebook_path].some(
      (p) =>
        typeof p === 'string'
        && neverDirs.some((d) => {
          const r = relative(d, resolve(opts.cwd, p))
          return r !== '..' && !r.startsWith('../') && !isAbsolute(r)
        }),
    )
  const ask = (id: string, questions: Question[], signal: AbortSignal) => {
    const answer = new Promise<string[][] | null>((r) => {
      asked.set(id, (a) => (asked.delete(id), r(a)))
      // the CLI withdrew it (an interrupt, its own end of the call): closed unanswered
      signal.addEventListener(
        'abort',
        () => {
          const a = asked.get(id)
          if (a) (a(null), opts.emit({ type: 'ask_closed', id }))
        },
        { once: true },
      )
    })
    opts.emit({ type: 'question', id, questions })
    return answer
  }
  // Read from the options though the SDK does not type it: the CLI's pid as the SDK's own spawn starts it.
  const pidHook = opts.agentPid && { onProcessSpawned: opts.agentPid }
  return {
    ...pidHook,
    pathToClaudeCodeExecutable: exe,
    cwd: opts.cwd,
    resume: opts.resume,
    // replaces the child's env, so spread ours first. ENABLE_PROMPT_SUGGESTION: the CLI drops suggestions past the plan's
    // usage warning (75%) without it; the human's env, hostd's or a layer's, still overrides it
    env: { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'true', ...process.env, ...opts.env },
    model: opts.model,
    effort: opts.effort as EffortLevel | undefined, // validated by the CLI
    ...(opts.options?.agent && { agent: opts.options.agent }),
    ...((opts.fast || opts.options?.outputStyle) && {
      settings: {
        ...(opts.fast && { fastMode: true }),
        ...(opts.options?.outputStyle && { outputStyle: opts.options.outputStyle }),
      },
    }),
    // An untrusted repo's own settings carry hooks and allow rules: only the user's (as agent.models' listing).
    settingSources: opts.trusted ? ['user', 'project', 'local'] : ['user'],
    // duckdock's MCP server beside the user's own (theirs still load); its writes go through canUseTool.
    ...(opts.mcp && {
      mcpServers: {
        ...Object.fromEntries(
          Object.entries(opts.servers ?? {}).map(([n, x]) => [n, { type: 'stdio' as const, ...x }]),
        ),
        // claude's own default outlasts session_wait (AGENT_TRAITS longMcp): a timeout only over an MCP_TOOL_TIMEOUT
        // in the chat's env that is shorter
        duckdock: {
          type: 'stdio',
          command: opts.mcp.command,
          args: opts.mcp.args,
          env: opts.mcp.env,
          ...(Number({ ...process.env, ...opts.env }.MCP_TOOL_TIMEOUT) < MCP_CALL_SEC * 1000 && {
            timeout: MCP_CALL_SEC * 1000,
          }),
        },
      },
    }),
    extraArgs: { 'replay-user-messages': null }, // a send's replay: the agent read it (send's took)
    promptSuggestions: true, // a prompt_suggestion after each turn's result: Session.suggestion
    includePartialMessages: true, // stream_event: the answer as it is written (AdapterEvent delta)
    // a subagent's text and thinking as it finishes each (it sends no stream_event), under its call (parent_tool_use_id)
    forwardSubagentText: true,
    perTaskStopAffordance: true, // session.stopTask: an interrupt ends the turn, background tasks keep running
    systemPrompt: { type: 'preset', preset: 'claude_code', append: opts.instructions },
    // A plan chat starts in its work mode and enters plan before its first message (claude()): plan mode then
    // returns to that mode, not the user's settings' defaultMode (auto drops a bypass chat's bypass for good).
    permissionMode: workMode(opts.permission),
    ...(opts.disallowedTools && { disallowedTools: opts.disallowedTools }),
    ...(opts.readOnly && { strictMcpConfig: true }), // a read-only chat: duckdock's MCP server alone, as the user's could write
    ...(opts.permission === 'bypass' && { allowDangerouslySkipPermissions: true }),
    // Asked in default and plan mode only: a bypass chat's asks are those of its plan mode. AskUserQuestion comes
    // here in bypass too (CLI 2.1, despite the SDK's warning that bypass shadows this callback).
    // suppressAlwaysAllowRule: the rule "always" would write grants more than this ask, so none is offered
    // and an "always" answer counts as allow.
    canUseTool: async (
      tool,
      toolInput,
      { suggestions, suppressAlwaysAllowRule, toolUseID, signal, blockedPath, decisionReason },
    ): Promise<PermissionResult> => {
      // duckdock's ticket reads, unasked (not allowedTools: the SDK warns that it shadows this callback)
      // and a factory role's answer and acceptance verdict, a product's decision and revision (its chat asks: plan mode, never bypass; hostd takes it from that chat alone)
      if (
        opts.mcp
        && [...MCP_READ_TOOLS, 'factory_answer', 'factory_accept_verdict', 'factory_decide', 'factory_revise'].some(
          (t) => tool === `mcp__duckdock__${t}`,
        )
      )
        return { behavior: 'allow', updatedInput: toolInput }
      const id = toolUseID ?? crypto.randomUUID()
      // The CLI adds "Other" itself, so any typed answer goes; a multi-select's answers are comma-separated.
      if (tool === 'AskUserQuestion') {
        const qs = (toolInput as unknown as AskUserQuestionInput).questions
        const a = await ask(
          id,
          qs.map((q) => ({
            header: q.header,
            text: q.question,
            options: q.options.map((o) => ({ label: o.label, description: o.description })),
            multi: q.multiSelect,
            custom: true,
          })),
          signal,
        )
        if (!a) return { behavior: 'deny', message: 'The human declined to answer' }
        return {
          behavior: 'allow',
          updatedInput: {
            ...toolInput,
            answers: Object.fromEntries(qs.map((q, i) => [q.question, (a[i] ?? []).join(', ')])),
          },
        }
      }
      // The plan's approval: plan mode ends into the chat's own permission, not a mode the CLI suggests.
      const exit = tool === 'ExitPlanMode',
        key = `${tool}\0${JSON.stringify(toolInput)}`
      if (never.has(key) || underNever(toolInput, blockedPath))
        return { behavior: 'deny', message: 'Denied by the human for the rest of this session' }
      const grant = suppressAlwaysAllowRule || exit ? undefined : suggestions?.length ? suggestions : undefined
      const always = grant && alwaysOf(grant)
      const decision = new Promise<{ d: ApprovalDecision; m?: string; stop?: boolean }>((r) => {
        pending.set(id, (d, m, stop) => r({ d, m, stop }))
        signal.addEventListener(
          'abort',
          () => {
            if (pending.delete(id)) opts.emit({ type: 'ask_closed', id })
            r({ d: 'deny' })
          },
          { once: true },
        )
      })
      // reason: why the CLI asks (a bypass chat asks rarely), shown as codex's input.reason, unless the tool has its own
      // (factory_decide's); the tool gets toolInput alone
      const input =
        decisionReason && toolInput.reason === undefined ? { ...toolInput, reason: decisionReason } : toolInput
      const prefix = tool === 'Bash' ? bashPrefix(grant) : undefined // none where the CLI forbids an always rule
      opts.emit({ type: 'approval_request', id, tool, input, ...(always && { always }), ...(prefix && { prefix }) })
      const { d, m, stop } = await decision
      if (d === 'never') {
        const rules = neverRules(grant ?? []),
          dirs = (grant ?? []).flatMap((u) =>
            u.type === 'addDirectories' ? u.directories.map((x) => resolve(opts.cwd, x)) : [],
          )
        if (rules.length) deny(rules)
        neverDirs.push(...dirs)
        never.add(key) // the same call again, whatever the CLI or the directories match
        return {
          behavior: 'deny',
          message: m
            ? `Denied by the human for the rest of this session: ${m}`
            : 'Denied by the human for the rest of this session',
        }
      }
      // stop: a plan's hand-off (its message the agent's alone), or the human's "Deny and stop" (the CLI ends the turn)
      if (d === 'deny')
        return {
          behavior: 'deny',
          ...(stop && !exit && { interrupt: true }),
          message:
            stop && exit && m
              ? m
              : exit
                ? m
                  ? `The human commented on the plan without approving it: ${m}. Stay in plan mode: answer them or revise the plan, then call ExitPlanMode again.`
                  : 'The human did not approve the plan; stay in plan mode and revise it with them'
                : m
                  ? `Denied by the human: ${m}`
                  : 'Denied by the human',
        }
      if (exit)
        return {
          behavior: 'allow',
          updatedInput: toolInput,
          updatedPermissions: [{ type: 'setMode', mode: workMode(opts.permission), destination: 'session' }],
        }
      return {
        behavior: 'allow',
        updatedInput: toolInput,
        ...(d === 'always' && grant && { updatedPermissions: grant }),
      }
    },
    // An MCP server's form as questions; a url one (a browser sign-in) is declined.
    onElicitation: async (r, { signal }) => {
      if (r.mode === 'url') return { action: 'decline' }
      const a = await ask(crypto.randomUUID(), schemaQuestions(r.requestedSchema, r.message), signal)
      return a
        ? { action: 'accept', content: schemaContent(r.requestedSchema, a) as Record<string, string> }
        : { action: 'decline' }
    },
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (h) => {
              await opts.beforeTool()
              // A subagent start, while hostd checks them (AdapterStart.subagent).
              const sub = opts.subagent,
                at = h.hook_event_name === 'PreToolUse' && SUBAGENT_TOOLS.has(h.tool_name) ? h : undefined
              if (!sub || !at) return { continue: true }
              // fails open, as codex's hook: a check that throws lets the start run as the agent chose
              const r = await subagentOf(at.tool_name, at.tool_input, at.tool_use_id, opts, sdk)
                .then(sub.check)
                .catch((): SubagentAnswer => ({}))
              if (r.deny)
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse' as const,
                    permissionDecision: 'deny' as const,
                    permissionDecisionReason: r.deny,
                  },
                }
              // hostd routed it (spawn.native duckdock): the same start on its model and effort, the agent told why
              if (!r.model && !r.effort) return { continue: true }
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse' as const,
                  permissionDecision: 'allow' as const,
                  updatedInput: {
                    ...(isObj(at.tool_input) && at.tool_input),
                    ...(r.model && { model: r.model }),
                    ...(r.effort && { effort: r.effort }),
                  },
                  ...(r.context && { additionalContext: r.context }),
                },
              }
            },
          ],
        },
      ],
    },
  }
}

// A copy of the transcript up to at, beside its source's; no CLI runs. A resume from another cwd finds it (checked
// live). The SDK reads hostd's config dir alone (CLAUDE_CONFIG_DIR, else HOME's .claude): a chat whose env moves it
// throws, and takes the transcript. No signal: the SDK's fork takes none, and spawns nothing.
const configDir = (env: Record<string, string | undefined>) =>
  env.CLAUDE_CONFIG_DIR || join(env.HOME || os.homedir(), '.claude')
export const fork: NonNullable<AdapterFactory['fork']> = async (src, o) => {
  if (configDir({ ...process.env, ...o.env }) !== configDir(process.env))
    throw new Error('claude: a fork under another config dir')
  return { resume: (await forkSession(src.resume, { upToMessageId: src.at })).sessionId }
}

export const claude: AdapterFactory = async (opts) => {
  const exe = mustExe(opts)

  // took: a send's, settled as the CLI replays it (replay-user-messages: the agent read it, mid-turn after the running
  // tool), or rejected as the adapter ends first. fed: given to the CLI, not replayed yet.
  type Sent = { content: SDKUserMessage['message']['content']; took?: PromiseWithResolvers<void> }
  const queue: Sent[] = [],
    fed: Sent[] = []
  let wake: (() => void) | null = null
  let closed = false
  async function* input(): AsyncGenerator<SDKUserMessage> {
    try {
      await ready // before the first message
    } catch (e) {
      // a plan chat that could not enter plan mode must not run in its work mode under a plan badge
      exit(`claude: plan mode: ${(e as Error).message}`)
      return void q.close()
    }
    while (!closed) {
      const x = queue.shift()
      if (x === undefined) await new Promise<void>((r) => (wake = r))
      else {
        fed.push(x)
        yield { type: 'user', message: { role: 'user', content: x.content }, parent_tool_use_id: null }
      }
    }
  }
  const lose = (why: string) => {
    for (const x of [...fed.splice(0), ...queue.splice(0)])
      x.took?.reject(new Error(`claude: ${why} before the CLI took the text`))
  }
  const push = () => {
    wake?.()
    wake = null
  }

  const pending = new Map<string, (d: ApprovalDecision, message?: string, stop?: boolean) => void>()
  const asked = new Map<string, (a: string[][] | null) => void>()
  let agentSessionId: string | null = opts.resume ?? null
  // set before query() pulls input(): what must reach the CLI before the first message
  let start!: (p: Promise<unknown>) => void
  const ready = new Promise<unknown>((r) => (start = r))
  ready.catch(() => {}) // input() handles it: none unhandled if the prompt is never pulled

  const denied: string[] = [] // "never" answers' deny rules, the session's flag settings' permissions.deny
  const q = query({
    prompt: input(),
    options: claudeOptions(
      opts,
      exe,
      pending,
      asked,
      (rules) => {
        denied.push(...rules)
        q.applyFlagSettings({ permissions: { deny: [...denied] } }).catch((e: Error) =>
          opts.emit({ type: 'error', message: `claude: ${e.message}` }),
        )
      },
      { supportedAgents: () => q.supportedAgents(), supportedModels: () => q.supportedModels() },
    ),
  })
  // The CLI runs its auto classifier in a plan entered from default, none in one entered from bypass (every write
  // tool asks): a bypass chat steps through default. Plan mode's exit returns to bypass (canUseTool's setMode).
  const enterPlan = async () => {
    if (opts.permission === 'bypass') await q.setPermissionMode('default')
    await q.setPermissionMode('plan')
  }
  // A resumed session runs as the agent its transcript last saved unless told otherwise: none set is cleared. A plan
  // chat enters plan from its work mode (claudeOptions).
  start(
    Promise.all([
      opts.resume && !opts.options?.agent && q.applyFlagSettings({ agent: null }).catch(() => {}),
      opts.plan && enterPlan(),
    ]),
  )
  let plan = !!opts.plan // the mode as the CLI last said, or configure set it

  const cost: Parameters<typeof mapClaudeMessage>[1] = { total: opts.resume ? (opts.costUsd ?? 0) : 0 }
  // The CLI names the session in its transcript (an ai-title from the first prompt, a custom-title from /rename), not
  // on the stream: read at each turn's end. A resumed session's name is the one it already had.
  // ponytail: an ai title written after the first turn ended shows at the next one's end.
  let named = opts.resume
    ? getSessionInfo(opts.resume).then(
        (i) => i?.customTitle,
        () => undefined,
      )
    : Promise.resolve(undefined as string | undefined)
  const title = (id: string) => {
    named = named.then(async (was) => {
      const t = await getSessionInfo(id).then(
        (i) => i?.customTitle,
        () => undefined,
      ) // customTitle: the custom one, else the ai one
      if (t && t !== was && !closed) opts.emit({ type: 'title', title: t })
      return t ?? was
    })
  }
  let mcpWas: McpServer[] = []
  const mcp = (ss: McpServer[]) => {
    mcpWas = ss
    if (!closed) opts.emit({ type: 'mcp', servers: ss })
  }
  const mcpNow = () =>
    q
      .mcpServerStatus()
      .then((ss) => mcp(claudeMcp(ss)))
      .catch(() => {}) // the state is a hint: a failed read says nothing
  // The CLI resumes as it starts: one that exits before saying anything, or answers first with an error result
  // ("no conversation found" can come so), may not have; hostd checks whether the transcript is there.
  let heard = false,
    gone = false,
    sizing = false
  const exit = (message: string, resume = opts.resume && !heard) => (
    lose('exited'),
    !closed && !gone && ((gone = true), opts.emit({ type: 'exit', message, ...(resume && { resume: true as const }) }))
  )
  void (async () => {
    try {
      for await (const m of q) {
        if (
          !heard
          && opts.resume
          && m.type === 'result'
          && m.subtype === 'error_during_execution'
          && cost.limitReset === undefined
          && !usageLimit(m.errors.join('; '))
        ) {
          exit(`claude: ${m.errors.join('; ') || 'error_during_execution'}`, true)
          break
        }
        if (m.type === 'assistant' || m.type === 'user' || m.type === 'result') heard = true
        // A replay of a send: it and the sends before it (a slash command replays none) are taken.
        // A turn's end: all it read. ponytail: a replay unmatched (an altered text) settles at the turn's end.
        if (m.type === 'user' && 'isReplay' in m && m.isReplay && !m.parent_tool_use_id) {
          const c = JSON.stringify(m.message.content),
            n = fed.findIndex((x) => JSON.stringify(x.content) === c)
          for (const x of fed.splice(0, n + 1)) x.took?.resolve()
        }
        if (m.type === 'result') for (const x of fed.splice(0)) x.took?.resolve()
        if (m.type === 'system' && m.subtype === 'init') {
          agentSessionId = m.session_id
          if (m.mcp_servers) mcp(claudeMcp(m.mcp_servers)) // a CLI that lists none says nothing of them
        }
        // A server still starting or down at the turn's end: asked again, so a late connect shows.
        if (m.type === 'result' && mcpWas.some((x) => x.state !== 'ok')) void mcpNow()
        if (
          m.type === 'system'
          && (m.subtype === 'init' || m.subtype === 'status')
          && m.permissionMode
          && (m.permissionMode === 'plan') !== plan
        ) {
          plan = !plan
          opts.emit({ type: 'plan', on: plan })
        }
        const unsized = m.type === 'result' && cost.compacted && cost.used === undefined
        let events: AdapterEvent[]
        try {
          events = mapClaudeMessage(m, cost)
        } catch (e) {
          opts.emit({ type: 'error', message: `claude: unreadable ${m.type} message: ${(e as Error).message}` }) // one bad message must not end the session
          continue
        }
        for (const e of events) {
          // The CLI's own auto-compact threshold: answered from local state ("summary"), no model call.
          if (e.type === 'context')
            void q.getContextUsage({ detail: 'summary' }).then(
              (c) => opts.emit({ ...e, ...compactAt(c) }),
              () => opts.emit(e),
            )
          else opts.emit(e)
        }
        // A query's first turn has no result to size the window yet: the CLI says it, once.
        if (m.type === 'assistant' && !m.parent_tool_use_id && cost.window === undefined && !sizing) {
          sizing = true
          void q.getContextUsage({ detail: 'summary' }).then(
            (c) => {
              cost.window ??= c.rawMaxTokens
              opts.emit({
                type: 'context',
                used: (cost.sent = cost.used ?? c.totalTokens),
                window: cost.window,
                ...compactAt(c),
              })
            },
            () => {},
          )
        }
        // A compaction without post_tokens: the CLI's own estimate of what's left.
        const window = cost.window
        if (unsized && window)
          void q.getContextUsage({ detail: 'summary' }).then(
            (c) => opts.emit({ type: 'context', used: c.totalTokens, window, ...compactAt(c) }),
            () => {},
          )
        if (m.type === 'result' && agentSessionId) title(agentSessionId)
      }
      exit('claude exited')
    } catch (err) {
      exit(`claude: ${(err as Error).message}`)
    }
  })()

  return {
    get agentSessionId() {
      return agentSessionId
    },
    send(text, images) {
      if (!cost.inTurn) cost.stopped = false // an interrupt of an idle chat stops nothing: no later error is its
      if (closed || gone) return Promise.reject(new Error('claude: stopped before the CLI took the text'))
      const took = Promise.withResolvers<void>()
      took.promise.catch(() => {}) // the caller's to observe
      queue.push({ content: claudeContent(text, images), took })
      push()
      return took.promise
    },
    async interrupt() {
      cost.stopped = true
      await q.interrupt()
    },
    approve(id, decision, message, stop) {
      pending.get(id)?.(decision, message, stop)
      pending.delete(id)
    },
    answer(id, answers) {
      asked.get(id)?.(answers)
    },
    // A slash command the SDK takes as input; it ends with a compact_boundary and a result.
    compact() {
      queue.push({ content: '/compact' })
      push()
    },
    // Tracks the CLI's commands_changed pushes.
    async commands() {
      return claudeCommands(await q.supportedCommands())
    },
    async stopTask(id) {
      await q.stopTask(id)
    },
    async mcpRestart(name) {
      await q.reconnectMcpServer(name)
      await mcpNow()
    },
    // The transcript's custom-title, as /rename writes it; the CLI has no call for it.
    async rename(title) {
      if (agentSessionId) await renameSession(agentSessionId, title)
    },
    // null clears the flag layer's effort: back to the model's default.
    async configure(c) {
      if (!!c.plan !== plan) await (c.plan ? enterPlan() : q.setPermissionMode(workMode(opts.permission)))
      plan = !!c.plan
      await q.setModel(c.model)
      await q.applyFlagSettings({
        effortLevel: (c.effort as EffortLevel | undefined) ?? null,
        fastMode: c.fast ? true : null,
      })
      // agent and outputStyle are start options only.
      const was = opts.options ?? {},
        now = c.options ?? {}
      if (['agent', 'outputStyle'].some((k) => was[k] !== now[k])) return 'restart'
    },
    async stop() {
      closed = true
      lose('stopped')
      push()
      q.close()
    },
  }
}

// The SDK's own reader, under hostd's claude config dir (CLAUDE_CONFIG_DIR, else ~/.claude): the conversation chain
// only, so a rewound branch drops out, without subagent messages. customTitle: a /rename's, else the ai title; summary
// falls back to the prompts. ponytail: no tool_use_result in it, so an Edit's result comes without its patch.
async function claudeSession(id: string): Promise<Found | null> {
  const info = await getSessionInfo(id)
  if (!info?.cwd) return null
  const cost = { total: 0, inTurn: true } // inTurn: no turn_started; turns are made below
  return {
    cwd: info.cwd,
    title: info.customTitle ?? info.summary,
    steps: async () => (await getSessionMessages(id)).flatMap((m) => claudeSteps(m, cost)),
  }
}
// A user message's text is the message (a slash command as typed); its tool_result blocks and the assistant's go
// through the live mapping. Meta and compaction-summary messages are skipped.
function claudeSteps(m: SessionMessage, cost: Parameters<typeof mapClaudeMessage>[1]): Step[] {
  const msg = m.message as { content?: unknown; model?: unknown } | null
  if ((m.type !== 'user' && m.type !== 'assistant') || (m as { is_meta?: boolean }).is_meta || !msg) return []
  const c = msg.content
  const said: string =
    m.type !== 'user'
      ? ''
      : typeof c === 'string'
        ? c
        : Array.isArray(c)
          ? c
              .filter((b) => b?.type === 'text')
              .map((b) => b.text)
              .join('\n')
          : ''
  const cmd = /<command-name>(.*?)<\/command-name>/.exec(said)?.[1]
  const text = cmd
    ? `${cmd} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(said)?.[1] ?? ''}`.trim()
    : /^(<local-command-|\[Request interrupted)/.test(said)
      ? ''
      : said
  const model =
    m.type === 'assistant' && typeof msg.model === 'string' && !msg.model.startsWith('<') ? msg.model : undefined // not "<synthetic>"
  return [
    ...(text ? [{ type: 'user' as const, text }] : []),
    ...mapClaudeMessage({ ...m, parent_tool_use_id: null } as unknown as SDKMessage, cost).filter(isStep),
    ...(model ? [{ type: 'model' as const, model }] : []),
  ]
}

// A claude subagent's transcript (an agent task's output file, JSONL) as a short chat: its prompts, replies and a line
// per tool call. Attachments (hooks), meta and system lines are left out, as is a line the read's tail cut.
export function agentChat(jsonl: string): string {
  const cost = { total: 0, inTurn: true },
    out: string[] = []
  for (const line of jsonl.split('\n')) {
    let m
    try {
      m = parse(claudeLine, JSON.parse(line), 'claude line')
    } catch {
      continue
    } // parse: the whole line, as written
    for (const s of claudeSteps({ ...m, is_meta: m.isMeta } as unknown as SessionMessage, cost)) {
      // the SDK's reader takes these lines too
      if (s.type === 'user') out.push(`> ${s.text.trim()}`)
      else if (s.type === 'assistant_text' && s.text.trim()) out.push(s.text.trim())
      else if (s.type === 'tool_call') {
        const o = (s.input ?? {}) as Record<string, unknown>,
          v = [o.command, o.file_path, o.path, o.pattern, o.url, o.description].find((x) => typeof x === 'string')
        out.push(`[${s.name}] ${(v as string | undefined)?.split('\n')[0] ?? ''}`.trimEnd())
      }
    }
  }
  return out.join('\n')
}

// claude's stored sessions (import.ts): its transcripts whose cwd is dir, its worktrees' not; a rename is a
// custom-title entry, as /rename writes.
export const importer: AgentImport = {
  session: (id) => claudeSession(id),
  list: async (dir, _o, limit) =>
    (await listSessions({ dir, includeWorktrees: false, limit })).map((x) => ({
      id: x.sessionId,
      title: x.customTitle ?? x.summary,
      at: x.lastModified,
    })),
  rename: (id, title) => renameSession(id, title),
}

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = { start: claude, fork, listModels, listCommands, usage: listUsage, importer }
