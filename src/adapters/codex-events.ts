// Codex's notifications as adapter events, its tokens and limits.
import { capDiff, content, unified } from '../lib/diff.ts'
import { type AdapterEvent, type AgentUsage, type FileDiff, type TokenCounts, type UsageWindow } from '../protocol.ts'
import {
  type CodexItem,
  type CodexNotification,
  type CodexRateLimits,
  type CodexUsage,
  codexApiError,
  McpText,
} from '../schema/external/codex.ts'
import { parse } from '../schema/settings.ts'
import { noteOf } from './codex-app-server.ts'
import { todosOf } from './todos.ts'
import { limitOrError } from './usage-limit.ts'

// A fileChange's changes, file by file: an update's diff (codex's hunks, no headers) under the path it moved to, an
// added or deleted file's content (codex sends it, not a diff) as its one hunk. The output lists the files.
function changesDiff(cs: Item<'fileChange'>['changes']) {
  const files = cs.map((c): FileDiff => {
    const k = typeof c.kind === 'string' ? c.kind : c.kind?.type
    const path = (typeof c.kind === 'object' && c.kind?.move_path) || c.path
    if (k === 'add' || k === 'delete')
      return { path, ...(k === 'add' && { write: true }), hunks: content(c.diff, k === 'add' ? '+' : '-') }
    return { path, hunks: unified(c.diff, path).flatMap((f) => f.hunks) }
  })
  return { output: cs.map((c) => c.path).join('\n'), ...capDiff(files) }
}

// A turn's tokens: the thread's cumulative total grew from `before` to `after`. OpenAI's input includes the cached part.
export function codexTurnTokens(before: CodexUsage, after: CodexUsage): TokenCounts {
  const d = (k: keyof CodexUsage) => Math.max(0, after[k] - before[k])
  return {
    in: d('inputTokens') - d('cachedInputTokens'),
    out: d('outputTokens'),
    cacheRead: d('cachedInputTokens'),
    cacheWrite: d('cacheWriteInputTokens'),
  }
}

export function mapCodexNotification(method: string, params: unknown, started = new Set<string>()): AdapterEvent[] {
  const n = noteOf(method, params)
  return n ? mapNote(n, started) : []
}
const USAGE_ERRORS: ReadonlySet<unknown> = new Set([
  'usageLimitExceeded',
  'rateLimitExceeded',
  'apiKeySpendLimitExceeded',
  'projectSpendLimitExceeded',
  'organizationSpendLimitExceeded',
])

// The refusal of a model that needs a newer codex, from its start alone: another error can quote these words.
const OUTDATED = /^\s*(?:The )?(['"`])([\w.:/-]{1,128})\1 model requires a newer version of Codex\b/i
// Its codexErrorInfo: any other kind (modelNotFound) names another cause.
const OUTDATED_KINDS: ReadonlySet<unknown> = new Set(['badRequest', 'other'])
// The API's JSON error body can come whole: its own message, else the text.
const apiMessage = (text: string): string => {
  if (!text.trimStart().startsWith('{')) return text
  try {
    return parse(codexApiError, JSON.parse(text), 'codex error').error.message
  } catch {
    return text
  }
}
// A turn's failure: the agent too old for its model, a usage limit, or an error.
export function codexFailure(message: string, o: Parameters<typeof limitOrError>[1], kind?: unknown): AdapterEvent {
  const model = OUTDATED_KINDS.has(kind ?? 'other') && OUTDATED.exec(apiMessage(message))?.[2]
  return model
    ? { type: 'error', message: `codex: ${message}`, outdated: { agent: 'codex', model } }
    : limitOrError(`codex: ${message}`, o)
}

export function mapNote(n: CodexNotification, started: Set<string>, resetAt?: number | null): AdapterEvent[] {
  const { method, params } = n
  if (method === 'error') {
    if (!params.willRetry) return []
    const [, at, of] = /(\d+)\/(\d+)/.exec(params.error.message) ?? [] // "Reconnecting... 3/5"
    const text = params.error.additionalDetails || (at ? '' : params.error.message)
    return [{ type: 'notice', kind: 'retry', text, ...(at && { n: +at, of: +of! }) }]
  }
  if (method === 'warning' || method === 'guardianWarning')
    return [{ type: 'notice', kind: 'warning', text: params.message }]
  if (method === 'configWarning' || method === 'deprecationNotice') {
    const where = method === 'configWarning' && params.path ? `${params.path}: ` : ''
    const text = `${where}${params.summary}${params.details ? ` (${params.details})` : ''}`
    return [{ type: 'notice', kind: 'warning', text }]
  }
  if (method === 'model/rerouted')
    return [{ type: 'notice', kind: 'reroute', model: params.toModel, text: params.reason ?? '' }]
  if (method === 'account/rateLimits/updated') {
    const { windows, credits } = rateLimitsOf(params.rateLimits)
    return windows.length || credits ? [{ type: 'usage', windows, ...(credits && { credits }) }] : []
  }
  // last: the latest model response's usage, i.e. what it left in context, less its reasoning (dropped from
  // context, as codex's own meter counts it). codex reports no auto-compact point here (config
  // model_auto_compact_token_limit, unset by default).
  if (method === 'thread/tokenUsage/updated') {
    const u = params.tokenUsage
    return u.modelContextWindow
      ? [{ type: 'context', used: u.last.totalTokens - u.last.reasoningOutputTokens, window: u.modelContextWindow }]
      : []
  }
  // plan mode's plan grows as text too: its completed item, or the approval it becomes at the turn's end, replaces it
  if (method === 'item/agentMessage/delta' || method === 'item/plan/delta')
    return params.delta ? [{ type: 'delta', kind: 'text', id: params.itemId, chunk: params.delta }] : []
  // a reasoning item's summary and its raw text grow apart (its thinking shows the summary, else the text); a part
  // after the first starts a paragraph
  if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
    const [part, at] =
      method === 'item/reasoning/summaryTextDelta' ? ['s', params.summaryIndex] : ['c', params.contentIndex]
    const id = `${params.itemId}:${part}`
    if (!params.delta || (part === 'c' && started.has(`${params.itemId}:s#0`))) return [] // a summary's item: one row
    const gap = at > 0 && !started.has(`${id}#${at}`) ? '\n\n' : ''
    started.add(`${id}#${at}`)
    return [{ type: 'delta', kind: 'thinking', id, chunk: gap + params.delta }]
  }
  if (method === 'item/commandExecution/outputDelta')
    return params.delta ? [{ type: 'output', id: params.itemId, chunk: params.delta }] : []
  // an MCP server's progress message: the running call's output, a line each
  if (method === 'item/mcpToolCall/progress')
    return params.message ? [{ type: 'output', id: params.itemId, chunk: `${params.message}\n` }] : []
  if (method === 'turn/plan/updated') return todosOf(params.plan)
  if (method === 'thread/name/updated') return params.threadName ? [{ type: 'title', title: params.threadName }] : []
  if (method === 'turn/completed') {
    const t = params.turn
    const kind = t.error?.codexErrorInfo
    return [
      ...(t.status === 'failed'
        ? [
            codexFailure(
              t.error?.message ?? 'turn failed',
              {
                resetAt: typeof kind === 'string' && kind.endsWith('SpendLimitExceeded') ? null : resetAt,
                confirmed: USAGE_ERRORS.has(kind),
              },
              kind,
            ),
          ]
        : []),
      { type: 'turn_complete' },
    ]
  }
  // A tool shows when it starts (started: those ids, so the completion adds only the result); a completion without
  // a start (a missed notification) brings both.
  if (method !== 'item/started' && method !== 'item/completed') return []
  const it = params.item
  // A compaction shows as it starts: the turn says nothing till it ends.
  if (it.type === 'contextCompaction') {
    const said = started.has(it.id)
    if (method === 'item/started') started.add(it.id)
    else started.delete(it.id)
    return said ? [] : [{ type: 'notice', kind: 'compact', text: '' }] // a completion without its start: an import's
  }
  if (it.type === 'commandExecution' && it.source === 'unifiedExecInteraction') return [] // a poll: its terminal's row has it
  if (method === 'item/completed' && (it.type === 'agentMessage' || it.type === 'plan'))
    return [{ type: 'assistant_text', text: it.text }] // plan: plan mode's proposed plan
  if (method === 'item/completed' && it.type === 'exitedReviewMode')
    return [{ type: 'assistant_text', text: it.review }]
  if (method === 'item/completed' && it.type === 'reasoning') {
    const text = (it.summary.length ? it.summary : it.content).join('\n\n').trim()
    return text ? [{ type: 'thinking', text }] : []
  }
  if (it.type === 'subAgentActivity' && it.kind !== 'started') return [] // its thread's own turns tell it
  const tool = toolOf(it.type)
  if (!tool) return []
  const call = tool.call(it)
  if (method === 'item/started') return started.has(it.id) ? [] : (started.add(it.id), [call])
  // A spawned agent's call ends with that agent's turn, not here.
  if (
    it.type === 'subAgentActivity'
    || (it.type === 'collabAgentToolCall' && it.tool === 'spawnAgent' && it.status === 'completed')
  )
    return started.delete(it.id) ? [] : [call]
  const result = tool.result(it)
  return started.delete(it.id) ? [result] : [call, result]
}

// A sub-agent's path: /root/<its name>, deeper for its own agents.
export const pathName = (path: string) => path.split('/').at(-1) || path
// A tool item's row: its call, and the result its completion brings.
type Item<K extends CodexItem['type']> = Extract<CodexItem, { type: K }>
type Tool<K extends CodexItem['type']> = { call(it: Item<K>): AdapterEvent; result(it: Item<K>): AdapterEvent }
const TOOLS: { [K in CodexItem['type']]?: Tool<K> } = {
  commandExecution: {
    call: (it) => ({ type: 'tool_call', id: it.id, name: 'Bash', input: { command: it.command }, kind: 'shell' }),
    result: (it) => ({
      type: 'tool_result',
      id: it.id,
      output: `${it.exitCode ? `Exit code ${it.exitCode}\n` : ''}${it.aggregatedOutput ?? ''}`,
      isError: it.status !== 'completed' || (it.exitCode ?? 0) !== 0,
    }),
  },
  fileChange: {
    call: (it) => ({
      type: 'tool_call',
      id: it.id,
      name: 'Edit',
      input: { changes: it.changes.map((c) => ({ path: c.path, kind: c.kind })) },
      kind: 'edit',
      locations: it.changes.map((c) => ({ path: c.path })),
    }),
    result: (it) => ({
      type: 'tool_result',
      id: it.id,
      ...changesDiff(it.changes),
      isError: it.status !== 'completed',
    }),
  },
  mcpToolCall: {
    call: (it) => ({ type: 'tool_call', id: it.id, name: `${it.server}.${it.tool}`, input: it.arguments, kind: 'mcp' }),
    result: (it) => ({
      type: 'tool_result',
      id: it.id,
      // The rows of duckdock's own tools read their text (client/chat/steps.ts). A picture's bytes are the agent's alone: they
      // do not go into the chat's history.
      output:
        (it.server === 'duckdock' && !it.error && McpText.safeParse(it.result).data)
        || JSON.stringify(it.error ?? it.result, (k, v) =>
          k === 'data' && typeof v === 'string' && v.length > 10_000 ? '…' : v,
        ),
      isError: it.status !== 'completed',
    }),
  },
  // A sub-agent's spawn shows as an Agent call (its steps nest under it, see codex()); wait and the rest as agent steps too.
  collabAgentToolCall: {
    call: (it) => ({
      type: 'tool_call',
      id: it.id,
      name: it.tool === 'spawnAgent' ? 'Agent' : it.tool,
      input:
        it.tool === 'spawnAgent'
          ? { description: it.prompt ?? '', ...(it.model && { model: it.model }) }
          : { agents: it.receiverThreadIds },
      kind: 'agent',
    }),
    result: (it) => ({
      type: 'tool_result',
      id: it.id,
      output: Object.values(it.agentsStates)
        .map((a) => a?.message ?? a?.status)
        .join('\n'),
      isError: it.status !== 'completed',
    }),
  },
  // Its result is its agent's first turn's last message (codex()); this one never shows.
  subAgentActivity: {
    call: (it) => ({
      type: 'tool_call',
      id: it.id,
      name: 'Agent',
      input: { description: pathName(it.agentPath), ...(it.model && { model: it.model }) },
      kind: 'agent',
    }),
    result: (it) => ({ type: 'tool_result', id: it.id, output: '', isError: false }),
  },
  webSearch: {
    call: (it) => ({ type: 'tool_call', id: it.id, name: 'WebSearch', input: { query: it.query ?? '' }, kind: 'web' }),
    result: (it) => ({ type: 'tool_result', id: it.id, output: it.query ?? '', isError: false }), // started has no query yet
  },
  sleep: {
    call: (it) => ({ type: 'tool_call', id: it.id, name: 'Sleep', input: { durationMs: it.durationMs }, kind: 'tool' }),
    result: (it) => ({ type: 'tool_result', id: it.id, output: '', isError: false }),
  },
  dynamicToolCall: {
    call: (it) => ({
      type: 'tool_call',
      id: it.id,
      name: it.namespace ? `${it.namespace}.${it.tool}` : it.tool,
      input: it.arguments,
      kind: 'tool',
    }),
    result: (it) => ({
      type: 'tool_result',
      id: it.id,
      output: (it.contentItems ?? []).flatMap((c) => (c.text ? [c.text] : [])).join('\n'),
      isError: it.status !== 'completed' || it.success === false,
    }),
  },
}
const toolOf = <K extends CodexItem['type']>(type: K): Tool<K> | undefined => TOOLS[type]

const mins = (m: number | null) =>
  m === 300 ? '5h' : m === 10080 ? 'week' : m === null ? null : m % 1440 ? `${Math.round(m / 60)}h` : `${m / 1440}d`
// A snapshot's windows and credits; a sparse update leaves out what it lacks.
export function rateLimitsOf(r: CodexRateLimits): Pick<AgentUsage, 'windows' | 'credits'> {
  const windows = [r.primary, r.secondary].flatMap((w): UsageWindow[] =>
    w
      ? [
          {
            label: mins(w.windowDurationMins) ?? r.limitName ?? 'limit',
            usedPercent: w.usedPercent,
            resetsAt: w.resetsAt === null ? null : w.resetsAt * 1000,
          },
        ]
      : [],
  )
  const c = r.credits,
    m = r.individualLimit,
    used = Number(m?.used) || 0,
    cap = m && m.limit !== 'unlimited' ? Number(m.limit) || 0 : null
  // The month's spend: against its cap a window (a cap of 0: all used), without one the credits' text.
  if (m && cap !== null)
    windows.push({
      label: 'month',
      usedPercent: cap > 0 ? Math.min(100, (used / cap) * 100) : 100,
      resetsAt: m.resetsAt ? m.resetsAt * 1000 : null,
      ...(r.spendControlReached && { status: 'rejected' as const }),
    })
  const credits =
    m && cap === null
      ? { used, limit: null, ...(m.unit === 'usd' && { currency: 'USD' }), source: 'codex' as const }
      : c && { ...(c.balance !== null && { balance: c.balance }), unlimited: c.unlimited, source: 'codex' as const }
  return { windows, ...(credits && { credits }) }
}
