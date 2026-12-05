import os from 'node:os'

import { ttlCache } from '../cache.ts'
import { capDiff, content, unified } from '../diff.ts'
import {
  CODEX_REQUESTS,
  codexRequest,
  codexResult as CX,
  type CodexAccount,
  type CodexItem,
  type CodexModel,
  type CodexNotification,
  type CodexRateLimits,
  type CodexRequest,
  type CodexThread,
  type CodexUsage,
} from '../external-schema.ts'
import { longContext } from '../hostd/prices.ts'
import { exitOf, killGroup, quiet } from '../hostd/proc.ts'
import {
  type AdapterEvent,
  type AdapterFactory,
  type AdapterImage,
  type AdapterStart,
  MCP_CALL_SEC,
  type AgentUsage,
  type ApprovalDecision,
  type BgTask,
  type FileDiff,
  type ListCommands,
  type ListModels,
  type AgentLogin,
  type ListUsage,
  type LoginPolicy,
  type McpServer,
  type ModelInfo,
  type NativeAt,
  type Question,
  type ReadLoginPolicy,
  type SlashCommand,
  type TokenCounts,
  type TurnUsage,
  type UsageWindow,
  type AgentModule,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { shownCommand } from '../shell-words.ts'
import { appServer, noteOf } from './codex-app-server.ts'
import { isStep, type AgentImport, type Found, type Step } from './import.ts'
import { schemaContent, schemaQuestions } from './questions.ts'
import { RpcReplyError } from './rpc.ts'
import { todosOf } from './todos.ts'
import { addTokens, zeroTokens } from './turn-usage.ts'
import { limitOrError, limitReset } from './usage-limit.ts'

const requestOf = (method: string, params: unknown): CodexRequest | null =>
  CODEX_REQUESTS.has(method) ? parse(codexRequest, { method, params }, method) : null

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

function mapNote(n: CodexNotification, started: Set<string>, resetAt?: number | null): AdapterEvent[] {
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
            limitOrError(`codex: ${t.error?.message ?? 'turn failed'}`, {
              resetAt: typeof kind === 'string' && kind.endsWith('SpendLimitExceeded') ? null : resetAt,
              confirmed: USAGE_ERRORS.has(kind),
            }),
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
const pathName = (path: string) => path.split('/').at(-1) || path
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
      output: JSON.stringify(it.error ?? it.result),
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

const KEY_PROVIDER = {
  model_provider: 'duckdock',
  'model_providers.duckdock': {
    name: 'OpenAI (API key)',
    base_url: 'https://api.openai.com/v1',
    env_key: 'CODEX_API_KEY',
    wire_api: 'responses',
  },
}
// thread/start and thread/resume's config: config.toml keys, a dotted one setting that path alone (codex merges them
// into the user's config, its other MCP servers staying). off: the user's servers a read-only chat turns off, as their
// tools could write (codex's config/read names them). A CODEX_API_KEY in the chat's env (the key the human chose for
// codex: AGENT_TRAITS key) goes through a provider of duckdock's own: app-server reads no key from env for its built-in
// one, and ~/.codex/auth.json keeps its ChatGPT login.
export const codexConfig = (
  opts: Pick<AdapterStart, 'effort' | 'mcp' | 'servers' | 'env'>,
  off: string[] = [],
): Record<string, unknown> | null =>
  opts.effort || opts.mcp || off.length || opts.env?.CODEX_API_KEY
    ? {
        ...(opts.effort && { model_reasoning_effort: opts.effort }),
        ...(opts.env?.CODEX_API_KEY && KEY_PROVIDER),
        ...(opts.mcp && {
          ...Object.fromEntries(Object.entries(opts.servers ?? {}).map(([n, x]) => [`mcp_servers.${n}`, x])),
          'mcp_servers.duckdock': {
            command: opts.mcp.command,
            args: opts.mcp.args,
            env: opts.mcp.env,
            tool_timeout_sec: MCP_CALL_SEC, // session_wait waits up to MAX_WAIT_SEC; codex's default is 60
          },
        }),
        ...Object.fromEntries(off.map((n) => [`mcp_servers.${n}.enabled`, false])),
      }
    : null
// The MCP servers codex would start in cwd, by name, but duckdock's own; fails when it cannot tell, or a name would not
// make a dotted key.
async function userServers(call: (method: string, params: unknown) => Promise<unknown>, cwd: string) {
  const r = parse(CX.config, await call('config/read', { cwd }), 'codex config/read')
  const names = Object.keys(r.config.mcp_servers ?? {}).filter((n) => n !== 'duckdock')
  const bad = names.find((n) => !/^[\w-]+$/.test(n))
  if (bad) throw new Error(`codex MCP server name ${JSON.stringify(bad)} cannot be turned off for a read-only chat`)
  return names
}

// The PreToolUse hook that asks hostd about a sub-agent start (AdapterStart.subagent.hook). codex names the tool
// collaborationspawn_agent, and a matcher must match the whole name: a substring one never fires (checked live, 0.173).
const spawnHooks = (command: string) => ({
  PreToolUse: [{ matcher: '^(collaboration)?spawn_agent$', hooks: [{ type: 'command', command }] }],
})
const flagHook = (r: unknown) =>
  parse(CX.hooks, r, 'codex hooks/list')
    .data.flatMap((e) => e.hooks)
    .find((h) => h.source === 'sessionFlags' && h.eventName === 'preToolUse')
// codex runs a hook of thread/start's config only once it is trusted: hooks.state names its key and hash, both codex's
// own, so the human's config stays as it is. An ephemeral thread with the hook (the human's MCP servers off) learns
// them from hooks/list, then goes. Once per app-server process and command: a reused pid fails the check after the
// start, and is learnt again.
const hookTrusts = ttlCache<Promise<{ key: string; hash: string }>>(Infinity, 100)
const hookTrust = (
  call: (method: string, params: unknown) => Promise<unknown>,
  pid: number,
  command: string,
  cwd: string,
) =>
  hookTrusts.once(`${pid}\0${command}`, false, async () => {
    const off = await userServers(call, cwd).catch(() => [])
    const config = {
      hooks: spawnHooks(command),
      ...Object.fromEntries(off.map((n) => [`mcp_servers.${n}.enabled`, false])),
    }
    const t = parse(CX.thread, await call('thread/start', { cwd, ephemeral: true, config }), 'codex thread/start')
    try {
      const h = flagHook(await call('hooks/list', { threadId: t.thread.id }))
      if (!h) throw new Error('codex lists no hook of its thread/start')
      return { key: h.key, hash: h.currentHash }
    } finally {
      await call('thread/unsubscribe', { threadId: t.thread.id }).catch(() => {})
    }
  })

// Server request -> approval_request shape, or null if not an approval we handle. items: the turn's started items by
// id (a fileChange approval names only its item, whose changes carry the diffs). id: unique across app-server
// processes (JSON-RPC ids restart at 0), the item's so the approval joins its tool row. always: what
// acceptForSession grants, absent where codex does not offer it (availableDecisions); noCancel: nor cancel.
export function approvalOf(method: string, params: unknown, items: Map<string, CodexItem> = new Map()) {
  const r = requestOf(method, params)
  return r && approvalOfRequest(r, items)
}
function approvalOfRequest(
  r: CodexRequest,
  items: Map<string, CodexItem>,
): {
  id: string
  tool: string
  input: unknown
  always?: string
  noCancel?: true
  mcp?: true
  grant?: Record<string, unknown> // a permissions request's profile: what accept grants
  prefix?: string[]
} | null {
  const id = (item: string, sub?: string | null) => (sub ? `${item}:${sub}` : item)
  const { method, params } = r
  switch (method) {
    // A call of duckdock's own MCP tools codex asks about (one not marked read-only, in an "ask" chat), as a form
    // elicitation. Any other elicitation is not an approval: another server's form is a question, a url one refused.
    case 'mcpServer/elicitation/request': {
      if (
        params.serverName !== 'duckdock'
        || params.mode !== 'form'
        || params._meta?.codex_approval_kind !== 'mcp_tool_call'
      )
        return null
      const named = params._meta.tool_name
      const tool = typeof named === 'string' ? named : (/tool "([^"]+)"/.exec(params.message ?? '')?.[1] ?? 'tool')
      return {
        id: crypto.randomUUID(),
        tool: `${params.serverName}.${tool}`,
        input: params._meta.tool_params ?? {},
        always: `${params.serverName}'s ${tool} for the rest of this chat's agent session`,
        mcp: true,
      }
    }
    case 'item/commandExecution/requestApproval': {
      const net = params.networkApprovalContext,
        offers = params.availableDecisions,
        session = !offers || offers.includes('acceptForSession'),
        limits = { ...(offers && !offers.includes('cancel') && { noCancel: true as const }) }
      // Input to a running terminal: its command goes as terminal, so no rule's prefix reads it as this ask's command.
      if (params.kind === 'writeStdin')
        return {
          id: id(params.itemId, params.approvalId),
          tool: 'Bash',
          input: {
            stdin: true,
            itemId: params.itemId,
            ...(params.command && { terminal: params.command }),
            cwd: params.cwd,
            reason: params.reason,
          },
          ...(session && { always: "input to this terminal for the rest of this chat's agent session" }),
          ...limits,
        }
      return {
        id: id(params.itemId, params.approvalId),
        tool: 'Bash',
        input: { command: params.command, cwd: params.cwd, reason: params.reason, ...(net && { network: net }) },
        ...(!net && params.proposedExecpolicyAmendment?.length && { prefix: params.proposedExecpolicyAmendment }),
        ...(session && {
          always: net
            ? `network access to ${net.host} for the rest of this chat's agent session`
            : "this exact command for the rest of this chat's agent session",
        }),
        ...limits,
      }
    }
    case 'item/fileChange/requestApproval': {
      const it = items.get(params.itemId)
      const changes =
        it?.type === 'fileChange' ? it.changes.map((c) => ({ path: c.path, kind: c.kind, diff: c.diff })) : undefined
      return {
        id: id(params.itemId),
        tool: 'Edit',
        input: {
          itemId: params.itemId,
          reason: params.reason,
          ...(params.grantRoot && { grantRoot: params.grantRoot }),
          ...(changes && { changes }),
        },
        always: params.grantRoot
          ? `writes under ${params.grantRoot} for the rest of this chat's agent session`
          : "these files' changes for the rest of this chat's agent session",
      }
    }
    case 'item/permissions/requestApproval':
      return {
        id: id(params.itemId),
        tool: 'Permissions',
        input: { permissions: params.permissions, cwd: params.cwd, reason: params.reason },
        always: "this access for the rest of this chat's agent session",
        grant: params.permissions,
      }
  }
  return null
}

// What "never" refuses for the rest of the agent session (codex has no decline-for-session): the same MCP tool, the
// same command (or network host, or terminal's input), the same files (or write root), the same access. undefined:
// nothing to match again.
export function neverKey(a: { tool: string; input: any; mcp?: true; grant?: object }): string | undefined {
  if (a.mcp) return a.tool
  if (a.grant) return `Permissions\0${JSON.stringify(a.grant)}`
  if (a.tool === 'Bash') {
    if (a.input.stdin) return `Bash\0stdin\0${a.input.itemId}`
    const what = a.input.network?.host ?? a.input.command
    return what ? `Bash\0${what}` : undefined
  }
  const paths =
    a.input.grantRoot
    ?? (a.input.changes as { path: string }[] | undefined)
      ?.map((c) => c.path)
      .sort()
      .join('\0')
  return paths ? `Edit\0${paths}` : undefined
}

// stop: a deny that ends the turn too (cancel; a request codex takes no cancel for declines, hostd interrupts the turn).
export function decisionReply(
  d: ApprovalDecision,
  a: { mcp?: true; grant?: object; noCancel?: true } = {},
  stop?: boolean,
): unknown {
  const yes = d === 'allow' || d === 'always',
    cancel = stop && !yes
  if (a.mcp)
    return {
      action: yes ? 'accept' : cancel ? 'cancel' : 'decline',
      content: null,
      _meta: d === 'always' ? { persist: 'session' } : null,
    }
  if (a.grant) return { permissions: yes ? a.grant : {}, scope: d === 'always' ? 'session' : 'turn' }
  return {
    decision:
      d === 'allow' ? 'accept' : d === 'always' ? 'acceptForSession' : cancel && !a.noCancel ? 'cancel' : 'decline',
  }
}

type UserInput =
  | { type: 'text'; text: string; text_elements: never[] }
  | { type: 'localImage'; path: string }
  | { type: 'skill'; name: string; path: string }
type Skill = { name: string; path: string; description: string }

// A turn's input: the text, then images as hostd's stored files (codex reads them itself), then the skill a leading
// "/name" names (the text keeps it: the model reads what was asked).
export const codexInput = (text: string, images?: AdapterImage[], skills: Skill[] = []): UserInput[] => {
  const name = /^\/(\S+)/.exec(text.trim())?.[1]
  const k = name && skills.find((x) => x.name === name)
  return [
    ...(text || !images?.length ? [{ type: 'text' as const, text, text_elements: [] }] : []),
    ...(images ?? []).map((i) => ({ type: 'localImage' as const, path: i.path })),
    ...(k ? [{ type: 'skill' as const, name: k.name, path: k.path }] : []),
  ]
}

// codex's own slash commands: /review (review/start), then its skills (skills/list) as /name.
const REVIEW: SlashCommand = {
  name: 'review',
  description: 'Review the uncommitted changes, the branch against a base, a commit, or by your instructions',
  argumentHint: '[base-branch | commit-sha | instructions]',
}
const codexCommands = (ks: Skill[]): SlashCommand[] => [
  REVIEW,
  ...ks.map((k) => ({ name: k.name, description: k.description })),
]
// /review's argument: none, the uncommitted changes; a hex sha that names no branch, that commit; one word, the
// branch against that base; more words, the instructions. null: not a /review.
export function codexReview(text: string, isBranch: (name: string) => boolean) {
  const m = /^\/review(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!m) return null
  const a = (m[1] ?? '').trim()
  if (!a) return { type: 'uncommittedChanges' as const }
  if (/^[0-9a-f]{7,40}$/i.test(a) && !isBranch(a)) return { type: 'commit' as const, sha: a }
  if (/^\S+$/.test(a)) return { type: 'baseBranch' as const, branch: a }
  return { type: 'custom' as const, instructions: a }
}
// The enabled skills codex finds for cwd; untrusted: none of the repo's own.
async function skillsOf(call: (method: string, params: unknown) => Promise<unknown>, cwd: string, untrusted?: boolean) {
  const r = parse(CX.skills, await call('skills/list', { cwds: [cwd] }), 'codex skills/list')
  return r.data
    .flatMap((e) => e.skills)
    .filter((k) => k.enabled && !(untrusted && k.scope === 'repo'))
    .map((k) => ({
      name: k.name,
      path: k.path,
      description: k.interface?.shortDescription ?? k.shortDescription ?? k.description,
    }))
}

const codexModels = (ms: CodexModel[]): ModelInfo[] =>
  ms.map((m) => ({
    id: m.model,
    name: m.displayName,
    efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    defaultEffort: m.defaultReasoningEffort,
    ...(m.isDefault && { isDefault: true }),
    ...(fastTier(m) && { fast: fastTier(m)! }),
  }))
// Fast mode is a service tier other than the model's default one ("priority").
const fastTier = (m: CodexModel) => m.serviceTiers?.find((t) => t.id !== m.defaultServiceTier)?.id
// configure's turn/start overrides. turn/start has no "back to default": a default model, effort or tier is
// looked up in the catalog; fast off sends the model's default tier (null when it has none, which clears it).
// ponytail: the catalog default, not a model set in the user's codex config.toml.
export function nextTurn(ms: CodexModel[], c: { model?: string; effort?: string; fast?: boolean }) {
  const model = c.model ?? ms.find((x) => x.isDefault)?.model
  const m = ms.find((x) => x.model === model)
  return {
    model,
    effort: c.effort ?? m?.defaultReasoningEffort,
    serviceTier: (c.fast && m && fastTier(m)) || m?.defaultServiceTier || null,
  }
}

const mins = (m: number | null) =>
  m === 300 ? '5h' : m === 10080 ? 'week' : m === null ? null : m % 1440 ? `${Math.round(m / 60)}h` : `${m / 1440}d`
// A snapshot's windows and credits; a sparse update leaves out what it lacks.
function rateLimitsOf(r: CodexRateLimits): Pick<AgentUsage, 'windows' | 'credits'> {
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
  const c = r.credits
  return {
    windows,
    ...(c && {
      credits: { ...(c.balance !== null && { balance: c.balance }), unlimited: c.unlimited, source: 'codex' as const },
    }),
  }
}
export function codexUsage(a: CodexAccount, r: { rateLimits: CodexRateLimits } | null): Omit<AgentUsage, 'fetchedAt'> {
  const x = a.account
  if (!x) return { windows: [], error: 'not signed in' }
  if (x.type !== 'chatgpt') return { account: { kind: x.type === 'apiKey' ? 'apiKey' : 'other' }, windows: [] }
  return {
    account: { kind: 'subscription', ...(x.planType && { plan: x.planType }), ...(x.email && { email: x.email }) },
    ...(r ? rateLimitsOf(r.rateLimits) : { windows: [] }),
  }
}

// The app-server's whole group when it has one (see appServer's detached), else the process.
function kill(p: { pid: number; kill(): void }) {
  killGroup(p.pid, 'SIGTERM', () => p.kill())
}

async function allModels(call: (method: string, params: unknown) => Promise<unknown>) {
  const out: CodexModel[] = []
  let cursor: string | null | undefined = null
  do {
    const page: unknown = await call('model/list', { includeHidden: false, cursor })
    const r = parse(CX.models, page, 'codex model/list')
    out.push(...r.data)
    cursor = r.nextCursor
  } while (cursor)
  return out
}

// codex's own ChatGPT sign-in through an app-server kept till it ends: it writes the login to CODEX_HOME, as
// `codex login` does. A browser login's callback listens on this host's localhost.
export const login: AgentLogin = async (o, how) => {
  let id = ''
  const ended = Promise.withResolvers<{ ok: boolean; error?: string }>()
  const { p, call } = await appServer(o, {
    notification: (method, params) => {
      if (method !== 'account/login/completed') return
      const r = parse(CX.loginDone, params, 'codex account/login/completed')
      if (!r.loginId || r.loginId === id) ended.resolve({ ok: r.success, ...(r.error && { error: r.error }) })
    },
    exit: () => ended.resolve({ ok: false, error: 'codex app-server exited' }),
  })
  try {
    const r = parse(
      CX.login,
      await call('account/login/start', { type: how === 'device' ? 'chatgptDeviceCode' : 'chatgpt' }),
      'codex account/login/start',
    )
    id = r.loginId
    const url = r.verificationUrl ?? r.authUrl
    if (!url) throw new Error('codex account/login/start gave no page to open')
    const done = ended.promise.finally(() => p.kill())
    const cancel = () =>
      void call('account/login/cancel', { loginId: id })
        .catch(() => {})
        .finally(() => ended.resolve({ ok: false, error: 'cancelled' }))
    return { url, ...(r.userCode && { code: r.userCode }), done, cancel }
  } catch (e) {
    p.kill()
    throw e
  }
}

// f with a short-lived app-server, killed once f settles.
async function withAppServer<T>(
  o: Parameters<typeof appServer>[0],
  f: (call: (method: string, params: unknown) => Promise<unknown>) => Promise<T>,
) {
  const { p, call } = await appServer(o)
  try {
    return await f(call)
  } finally {
    p.kill()
  }
}

export const listModels: ListModels = (o) =>
  withAppServer(o, async (call) => ({ models: codexModels(await allModels(call)) }))
export const listCommands: ListCommands = (o) =>
  withAppServer(o, async (call) => codexCommands(await skillsOf(call, o.cwd, o.untrusted)))

// config/read's answer as the sign-in ways codex allows: forced_login_method "chatgpt" its ChatGPT sign-in (browser or
// device code), "api" an API key; forced_chatgpt_workspace_id the workspace(s) that sign-in must pick.
export function codexPolicy(answer: unknown): LoginPolicy | null {
  const c = parse(CX.config, answer, 'codex config/read').config
  const ws = c.forced_login_method === 'api' ? [] : [c.forced_chatgpt_workspace_id ?? []].flat()
  if (!c.forced_login_method && !ws.length) return null
  return {
    ...(c.forced_login_method && { only: c.forced_login_method === 'api' ? ('key' as const) : ('login' as const) }),
    ...(ws.length && { workspaces: ws }),
  }
}
export const loginPolicy: ReadLoginPolicy = (o) =>
  withAppServer(o, async (call) => codexPolicy(await call('config/read', {})))

// account/read only reads the stored login; it never logs in (account/login/start would replace it).
// A chat on the human's key has no plan limits: its account is the key.
export const listUsage: ListUsage = (o) =>
  o.env?.CODEX_API_KEY
    ? Promise.resolve({ account: { kind: 'apiKey' }, windows: [] })
    : withAppServer(o, async (call) => {
        const a = parse(CX.account, await call('account/read', {}), 'codex account/read')
        return codexUsage(
          a,
          a.account?.type === 'chatgpt'
            ? parse(CX.rateLimits, await call('account/rateLimits/read', undefined), 'codex account/rateLimits/read')
            : null,
        )
      })

// One app-server shared by chats of one binary and env (AdapterStart.shared): each chat a client of its threads. A
// message naming a thread goes to the client that owns it (its own, a sub-agent's, a sub-agent's own: a thread/started
// naming an owned parent adopts the child). One naming none: an account's to every client, any other (a thread start's
// configWarning) to the clients starting a thread, none else. A request no client owns is refused. The process ends
// when it exits (every client told) or its last client leaves.
type Handlers = NonNullable<Parameters<typeof appServer>[1]>
type Client = Required<Handlers> & {
  owns: (thread: string) => boolean
  adopt: (thread: string) => void
  starting: () => boolean // its thread not known yet: thread/start or thread/resume under way
}
type Server = Awaited<ReturnType<typeof appServer>>
const shared = new Map<string, { server: Promise<Server>; clients: Set<Client> }>()
const threadOf = (params: unknown): string | undefined => {
  const o = (params ?? {}) as { threadId?: unknown; thread?: { id?: unknown } }
  const t = o.threadId ?? o.thread?.id
  return typeof t === 'string' ? t : undefined
}
async function connect(
  o: Parameters<typeof appServer>[0] & { shared?: boolean; agentPid?: (pid: number) => void },
  c: Client,
) {
  if (!o.shared) {
    const s = await appServer(o, c)
    return { ...s, leave: () => kill(s.p), exited: () => exitOf(s.p) }
  }
  const key = JSON.stringify([o.binary ?? 'codex', Object.entries(o.env ?? {}).sort()])
  let e = shared.get(key)
  const first = !e
  if (!e) {
    const clients = new Set<Client>()
    const to = (method: string, params: unknown) => {
      const t = threadOf(params)
      if (t !== undefined) return [...clients].filter((x) => x.owns(t))
      return [...clients].filter((x) => method.startsWith('account/') || x.starting())
    }
    const entry = {
      clients,
      server: appServer(
        { ...o, cwd: os.homedir() }, // no chat's worktree: it outlives each
        {
          request: (id, method, params) => {
            const t = threadOf(params),
              x = t === undefined ? undefined : [...clients].find((y) => y.owns(t))
            if (x) return x.request(id, method, params)
            void entry.server.then((s) =>
              s.write({ id, error: { code: -32601, message: `duckdock: no chat holds this request's thread` } }),
            )
          },
          notification: (method, params) => {
            const th = (params as { thread?: { id?: unknown; parentThreadId?: unknown } } | undefined)?.thread,
              parent = typeof th?.parentThreadId === 'string' ? th.parentThreadId : undefined
            if (parent && typeof th?.id === 'string') [...clients].find((x) => x.owns(parent))?.adopt(th.id)
            for (const x of to(method, params))
              try {
                x.notification(method, params)
              } catch (err) {
                x.bad(err as Error) // its own: the others still get it
              }
          },
          exit: () => {
            if (shared.get(key) === entry) shared.delete(key)
            clients.forEach((x) => x.exit())
          },
          bad: (err) => clients.forEach((x) => x.bad(err)),
        },
      ),
    }
    e = entry
    shared.set(key, e)
    e.server.catch(() => shared.get(key) === entry && shared.delete(key))
  }
  const entry = e
  entry.clients.add(c)
  const s = await entry.server.catch((err) => {
    entry.clients.delete(c)
    throw err
  })
  if (!first) o.agentPid?.(s.p.pid) // the first client's spawned tracks the process
  let killed = false
  return {
    ...s,
    // its threads unloaded; the last client's leave ends the process
    leave: () => {
      if (!entry.clients.delete(c)) return
      if (entry.clients.size) return
      if (shared.get(key) === entry) shared.delete(key)
      kill(s.p)
      killed = true
    },
    exited: () => (killed ? exitOf(s.p) : Promise.resolve()),
  }
}

// An MCP server's state as codex reports it: its start (startupStatus/updated's status) or its connection
// (mcpServerStatus/list's runtimeStatus); a failure for want of a sign-in, or authenticationRequired, waits for one.
// A status duckdock does not know is no trouble, as for every agent (the human, 2026-11-30).
export function codexMcp(
  name: string,
  status: string | null | undefined,
  error?: string | null,
  reason?: string | null,
): McpServer {
  const state =
    reason === 'reauthenticationRequired' || status === 'authenticationRequired'
      ? 'auth'
      : status === 'failed'
        ? 'failed'
        : status === 'starting' || status === 'notStarted' || status == null
          ? 'starting' // none known: a reload's server not yet up again
          : 'ok' // ready, connected, disabled, or a status unknown to duckdock, as claude's and opencode's
  return { name, state, ...(state === 'failed' && error && { error }) }
}

export const codex: AdapterFactory = async (opts) => {
  let stopped = false
  let threadId = ''
  let turn: Promise<string> | null = null // resolves to the active turn id
  const pending = new Map<string, (d: ApprovalDecision, stop?: boolean) => void>()
  const kids = new Set<string>() // a shared server's threads this chat's sub-agents started (connect's adopt)
  const others = new Map<string, string>() // the sub-agents' running turns: thread -> turn id
  const never = new Set<string>() // neverKey of each "never" answer, refused unasked until this adapter stops
  const asked = new Map<string, (a: string[][] | null) => void>() // question resolvers by id (null: declined)
  // codex's open requests, from their arrival till answered: id -> its ask's id (null: not asked yet). One codex
  // resolves first (serverRequest/resolved) is gone from it: its ask is closed and no reply goes.
  const open = new Map<number | string, string | null>()
  const ask = (rpc: number | string, id: string, questions: Question[]) => {
    const answer = new Promise<string[][] | null>((r) => asked.set(id, r))
    open.set(rpc, id)
    opts.emit({ type: 'question', id, questions })
    return answer
  }
  function withdrawn(rpc: number | string) {
    const id = open.get(rpc)
    open.delete(rpc)
    if (!id) return
    pending.get(id)?.('deny')
    pending.delete(id)
    asked.get(id)?.(null)
    asked.delete(id)
    opts.emit({ type: 'ask_closed', id })
  }

  // Questions are asked in bypass too: they are no permission prompts. An empty answers map is codex's decline.
  async function onRequest(id: number | string, method: string, raw: unknown) {
    const { write } = await server
    // stopping: nobody will answer it, so codex is told no at once
    if (stopped) return write({ id, error: { code: -32601, message: 'duckdock: the chat stopped' } })
    let r: CodexRequest | null
    try {
      r = requestOf(method, raw)
    } catch (e) {
      write({ id, error: { code: -32602, message: `duckdock: ${(e as Error).message}` } }) // answered, so codex never waits on it
      throw e
    }
    if (!open.has(id)) return // withdrawn before it was read
    if (r?.method === 'item/tool/requestUserInput') {
      const qs = r.params.questions
      const a = await ask(
        id,
        r.params.itemId,
        qs.map((q) => ({
          ...(q.header && { header: q.header }),
          text: q.question,
          options: (q.options ?? []).map((o) => ({ label: o.label, description: o.description })),
          ...((q.isOther || !q.options?.length) && { custom: true }),
          ...(q.isSecret && { secret: true }),
        })),
      )
      if (!open.has(id)) return
      return write({
        id,
        result: { answers: a ? Object.fromEntries(qs.map((q, i) => [q.id, { answers: a[i] ?? [] }])) : {} },
      })
    }
    const a = r && approvalOfRequest(r, items)
    // Another server's form (duckdock's own are approvals); a url one stays refused.
    if (!a && r?.method === 'mcpServer/elicitation/request' && r.params.mode === 'form') {
      const { requestedSchema, message } = r.params
      const ans = await ask(id, crypto.randomUUID(), schemaQuestions(requestedSchema, message ?? ''))
      if (!open.has(id)) return
      return write({
        id,
        result: ans
          ? { action: 'accept', content: schemaContent(requestedSchema, ans), _meta: null }
          : { action: 'decline', content: null, _meta: null },
      })
    }
    if (!a) return write({ id, error: { code: -32601, message: `duckdock: unsupported request ${method}` } })
    let d: ApprovalDecision = 'allow',
      stop: boolean | undefined
    const key = neverKey(a)
    if (key && never.has(key)) d = 'deny'
    else if (opts.permission === 'ask') {
      const decision = new Promise<{ d: ApprovalDecision; stop?: boolean }>((r) =>
        pending.set(a.id, (d, stop) => r({ d, stop })),
      )
      open.set(id, a.id)
      opts.emit({
        type: 'approval_request',
        id: a.id,
        tool: a.tool,
        input: a.input,
        ...(a.always && { always: a.always }),
        ...(a.prefix && { prefix: a.prefix }),
      })
      ;({ d, stop } = await decision)
      if (!open.has(id)) return
      if (d === 'never' && key) never.add(key)
    }
    write({ id, result: decisionReply(d, a, stop) })
  }

  let model: string | undefined // what the thread runs; turn/start overrides stick for later turns
  let next: { model?: string; effort?: string; serviceTier?: string | null } | null = null // configure: overrides for the next turn/start
  let total: CodexUsage | undefined, before: CodexUsage | undefined // thread's cumulative tokens; the total before this turn
  let long: TokenCounts | undefined // this turn's requests over the long-context threshold
  let sent: string | undefined // the model override of the running turn; it sticks once the turn ran
  let routed: string | undefined // the model codex moved the running turn to (model/rerouted); it does not stick
  let ran: TurnUsage[] = [] // the running turn's usage on the models it ran before a reroute
  let effort: string | null = null // what the thread runs, as model
  // Plan mode is codex's "plan" collaboration mode: sent with each turn/start while it is or was just on (a mode
  // takes precedence over the turn's model and effort, so it carries them).
  let plan = !!opts.plan,
    planned = false
  let proposal: { id: string; text: string } | undefined
  const items = new Map<string, CodexItem>() // the running turn's started items, for approvals naming one
  const started = new Set<string>()
  // A unified exec terminal (a commandExecution with a processId) the agent polls, or that its turn leaves running, is a
  // background task till its item/completed, which codex sends when it exits (in a later turn, or between turns).
  // terms: its start time, from item/started; bgs: those in the background, by item id, with the terminal's processId
  // (stopTask) and whether a stop ended it.
  const terms = new Map<string, number>()
  const bgs = new Map<string, { task: BgTask; pid: string; stopped?: boolean }>()
  const toBg = (it: CodexItem | undefined) => {
    if (it?.type !== 'commandExecution' || !it.processId || bgs.has(it.id)) return
    const task: BgTask = {
      id: it.id,
      kind: 'bash',
      description: shownCommand(it.command),
      command: it.command,
      tool: it.id,
      status: 'running',
      startedAt: terms.get(it.id) ?? Date.now(),
    }
    bgs.set(it.id, { task, pid: it.processId })
    opts.emit({ type: 'task', task })
  }
  // Each still running ends (the main thread closed: codex kills its terminals and says nothing more of them).
  const bgsEnd = () => {
    for (const x of bgs.values())
      opts.emit({ type: 'task', task: { ...x.task, status: 'stopped', endedAt: Date.now() } })
    bgs.clear()
  }
  // Sub-agents run threads of their own on this app-server; only ours makes this chat's turns. A spawned one's items
  // go under its spawn call, and it is a background task of the chat while a turn of its runs; its first turn's last
  // message is the call's result. Kept once done, without that turn's payloads, until its thread closes: the parent
  // may give it more work (sendInput, followupTask).
  // subs: thread -> spawn call, description, last message, whether a turn runs and whether the call has its result.
  const subs = new Map<
    string,
    {
      call: string
      description: string
      text: string
      startedAt: number
      started: Set<string>
      running: boolean
      answered: boolean
    }
  >()
  // names: a sub-agent thread's nickname (else its role), from its thread/started, before or after the spawn's item.
  const names = new Map<string, string>()
  const subTask = (
    id: string,
    sub: { call: string; description: string; startedAt: number },
    status: BgTask['status'],
  ) =>
    opts.emit({
      type: 'task',
      task: {
        id,
        kind: 'agent',
        description: sub.description,
        tool: sub.call,
        status,
        startedAt: sub.startedAt,
        ...(names.has(id) && { name: names.get(id) }),
        ...(status !== 'running' && { endedAt: Date.now() }),
      },
    })
  function onSub(tid: string, n: CodexNotification) {
    const sub = subs.get(tid)
    if (!sub) return
    if (n.method === 'thread/closed') return void (subs.delete(tid), names.delete(tid)) // no more work can come to it
    if (n.method === 'turn/started' && !sub.running)
      ((sub.running = true), (sub.startedAt = Date.now()), subTask(tid, sub, 'running'))
    if (n.method === 'turn/completed') {
      const failed = n.params.turn.status !== 'completed'
      if (!sub.answered) opts.emit({ type: 'tool_result', id: sub.call, output: sub.text, isError: failed })
      sub.answered = true
      sub.running = false
      sub.text = ''
      sub.started.clear()
      return subTask(tid, sub, failed ? 'failed' : 'completed')
    }
    // Its own agent's spawn: that thread is no sub of ours, so nothing would end the card.
    if ((n.method === 'item/started' || n.method === 'item/completed') && n.params.item.type === 'subAgentActivity')
      return
    for (const e of mapNote(n, sub.started)) {
      if (e.type === 'assistant_text') sub.text = e.text
      if (
        e.type === 'assistant_text'
        || e.type === 'thinking'
        || e.type === 'tool_call'
        || e.type === 'tool_result'
        || e.type === 'delta'
      )
        opts.emit({ ...e, parent: sub.call })
      if (e.type === 'output') opts.emit(e)
    }
  }
  let limitWindows: UsageWindow[] = []
  // The MCP servers by name, as their starts and restarts said: each change goes out whole (AdapterEvent mcp).
  const mcps = new Map<string, McpServer>()
  const mcpSet = (x: McpServer) => {
    const was = mcps.get(x.name)
    if (was?.state === x.state && was.error === x.error) return
    mcps.set(x.name, x)
    opts.emit({ type: 'mcp', servers: [...mcps.values()] })
  }
  function onNotification(n: CodexNotification) {
    const { method, params } = n
    if (method === 'serverRequest/resolved') return withdrawn(params.requestId) // a sub-agent's too
    // another thread's running turn (a sub-agent's, at any depth): a shared stop interrupts each
    const other = typeof params.threadId === 'string' && params.threadId !== threadId ? params.threadId : undefined
    if (other && method === 'turn/started') others.set(other, params.turn.id)
    if (other && (method === 'turn/completed' || method === 'thread/closed')) others.delete(other)
    if (threadId && typeof params.threadId === 'string' && params.threadId !== threadId)
      return onSub(params.threadId, n)
    if (method === 'mcpServer/startupStatus/updated')
      // another chat's thread on a shared app-server before this one's is known: not this chat's
      return params.threadId && params.threadId !== threadId
        ? undefined
        : mcpSet(codexMcp(params.name, params.status, params.error, params.failureReason))
    if (method === 'account/rateLimits/updated') limitWindows = rateLimitsOf(params.rateLimits).windows
    if (method === 'thread/closed') bgsEnd()
    const it = method === 'item/completed' || method === 'item/started' ? params.item : undefined
    const th = method === 'thread/started' ? params.thread : undefined,
      name = th && th.id !== threadId && (th.agentNickname || th.agentRole)
    if (name) {
      names.set(th.id, name)
      const sub = subs.get(th.id)
      if (sub?.running) subTask(th.id, sub, 'running')
    }
    const spawned =
      it?.type === 'collabAgentToolCall' && it.tool === 'spawnAgent'
        ? { threads: it.receiverThreadIds, description: String(it.prompt ?? '').split('\n')[0]! }
        : it?.type === 'subAgentActivity' && it.kind === 'started'
          ? { threads: [it.agentThreadId], description: pathName(it.agentPath) }
          : undefined
    if (it && spawned)
      for (const t of spawned.threads) {
        if (subs.has(t)) continue
        const sub = {
          call: it.id,
          description: spawned.description,
          text: '',
          startedAt: Date.now(),
          started: new Set<string>(),
          running: true,
          answered: false,
        }
        subs.set(t, sub)
        subTask(t, sub, 'running')
      }
    if (method === 'turn/started') {
      if (!turn) turn = Promise.resolve(params.turn.id) // a compaction's turn, or one we did not start: later sends steer it
      opts.emit({ type: 'turn_started' }) // hostd opens a turn unless one is open (a send's, a compaction's)
    }
    if (method === 'item/started') items.set(params.item.id, params.item)
    if (method === 'item/completed') items.delete(params.item.id)
    if (it?.type === 'commandExecution' && it.processId) {
      if (method === 'item/started') terms.set(it.id, Date.now())
      const bg = method === 'item/completed' && bgs.get(it.id)
      if (bg) {
        const status = bg.stopped ? 'stopped' : it.status === 'completed' && !it.exitCode ? 'completed' : 'failed'
        opts.emit({ type: 'task', task: { ...bg.task, status, endedAt: Date.now() } })
        bgs.delete(it.id)
      }
      if (method === 'item/completed') terms.delete(it.id)
    }
    if (method === 'item/commandExecution/terminalInteraction') toBg(items.get(params.itemId))
    if (method === 'item/completed' && it?.type === 'plan' && planned && !opts.readOnly && it.text.trim()) {
      if (proposal) opts.emit({ type: 'assistant_text', text: proposal.text })
      proposal = { id: it.id, text: it.text }
      return
    }
    if (method === 'model/rerouted') {
      const m = routed ?? sent ?? model
      if (before && total && total !== before && m) {
        ran.push({ model: m, tokens: codexTurnTokens(before, total), ...(long && { long }) })
        before = total
        long = undefined
      }
      routed = params.toModel
    }
    if (method === 'thread/tokenUsage/updated') {
      const u = params.tokenUsage
      // First update of a turn: the total before it. Unknown after a restart or resume, so derive it from the update.
      before ??=
        total
        ?? (Object.fromEntries(
          Object.entries(u.total).map(([k, v]) => [k, v - u.last[k as keyof CodexUsage]]),
        ) as CodexUsage)
      const req = codexTurnTokens(total ?? before, u.total),
        m = routed ?? sent ?? model // this update's request
      if (m && longContext(m, req)) long = addTokens(long ?? zeroTokens(), req)
      total = u.total
    }
    let usage: TurnUsage[] | undefined
    let ready: typeof proposal
    let native: NativeAt | undefined
    if (method === 'turn/completed') {
      if (params.turn.id) native = { resume: threadId, at: params.turn.id }
      if (proposal && params.turn.status === 'completed') ready = proposal
      else if (proposal) opts.emit({ type: 'assistant_text', text: proposal.text })
      proposal = undefined
      const m = routed ?? sent ?? model // the model this turn ran (the override sticks from here)
      if (before && total && m)
        usage = [...ran, { model: m, tokens: codexTurnTokens(before, total), ...(long && { long }) }]
      before = long = undefined
      ran = []
      turn = null
      model = sent ?? model
      sent = routed = undefined
      for (const x of items.values()) toBg(x)
      items.clear()
      started.clear()
      for (const x of bgs.keys()) started.add(x) // its completion is its result alone
    }
    for (const e of mapNote(n, started, method === 'turn/completed' ? limitReset(limitWindows) : undefined)) {
      opts.emit(
        e.type === 'turn_complete'
          ? {
              ...e,
              ...(model && { model }),
              ...(usage && { usage }),
              ...(ready && { proposal: ready }),
              ...(native && { native }),
            }
          : e,
      )
    }
  }

  const server = connect(opts, {
    owns: (t) => t === threadId || subs.has(t) || kids.has(t),
    adopt: (t) => void kids.add(t),
    starting: () => !threadId,
    request: (id, method, params) => {
      open.set(id, null)
      void onRequest(id, method, params)
        .catch((e) => opts.emit({ type: 'error', message: `codex: ${e.message}` }))
        .finally(() => open.delete(id))
    },
    notification: (method, params) => {
      const n = noteOf(method, params)
      if (n) onNotification(n)
    },
    exit: () => !stopped && opts.emit({ type: 'exit', message: 'codex app-server exited' }),
    bad: (e) => opts.emit({ type: 'error', message: `codex: ${e.message}` }),
  })
  const { call, leave, exited, p } = await server.catch((e) => {
    stopped = true
    throw e
  })

  try {
    // fast: the model's fast tier, looked up in the catalog (the default model's when none is set).
    const tier = opts.fast
      ? await allModels(call)
          .then((ms) => ms.find((m) => (opts.model ? m.model === opts.model : m.isDefault)))
          .then((m) => m && fastTier(m))
      : undefined
    // Both take these; config keys are codex's config.toml names. The policy too: a resumed thread otherwise runs
    // with codex's own defaults, an "ask" chat's commands unasked among them.
    // Without a trusted hook the chat still starts: its sub-agents then run outside the human's bounds (said below).
    const sub = opts.subagent
    const trust = sub && (await hookTrust(call, p.pid, sub.hook, opts.cwd).catch(() => undefined))
    const config = codexConfig(opts, opts.readOnly ? await userServers(call, opts.cwd) : [])
    const settings = {
      model: opts.model ?? null,
      ...(tier && { serviceTier: tier }),
      developerInstructions: opts.instructions ?? null,
      config:
        sub && trust
          ? { ...config, hooks: { ...spawnHooks(sub.hook), state: { [trust.key]: { trusted_hash: trust.hash } } } }
          : config,
      approvalPolicy: opts.permission === 'bypass' || opts.readOnly ? 'never' : 'untrusted',
      sandbox: opts.readOnly ? 'read-only' : opts.permission === 'bypass' ? 'danger-full-access' : 'workspace-write',
    } as const
    const r = parse(
      CX.thread,
      opts.resume
        ? await call('thread/resume', { threadId: opts.resume, excludeTurns: true, ...settings }).catch((e: Error) =>
            Promise.reject(Object.assign(e, { resume: true })),
          )
        : await call('thread/start', { ...settings, cwd: opts.cwd }),
      opts.resume ? 'codex thread/resume' : 'codex thread/start',
    )
    threadId = r.thread.id
    if (
      sub
      && !(
        trust
        && (await call('hooks/list', { threadId }).then(
          (x) => flagHook(x)?.trustStatus === 'trusted',
          () => false,
        ))
      )
    ) {
      hookTrusts.delete(`${p.pid}\0${sub.hook}`)
      // a notice, not an error: the chat works on, and an error would hold its queue
      opts.emit({
        type: 'notice',
        kind: 'warning',
        text: 'duckdock could not set its subagent hook in codex. Subagents of this chat run outside your bounds.',
      })
    }
    model = r.model ?? undefined
    effort = r.reasoningEffort ?? null
    planned = r.collaborationMode?.mode === 'plan' // a resumed thread's
  } catch (e) {
    stopped = true
    leave()
    throw e
  }

  const fail = (e: Error) => opts.emit({ type: 'error', message: `codex: ${e.message}` })
  // The last skills/list, for a /name's path; asked if no menu asked first. A failure: no skill, plain text, asked again
  // next time. An untrusted project's own skills are never offered or sent.
  let skills: Skill[] | undefined
  const input = async (text: string, images?: AdapterImage[]) =>
    codexInput(
      text,
      images,
      text.trim().startsWith('/')
        ? (skills
            ?? (await skillsOf(call, opts.cwd, !opts.trusted).then(
              (k) => (skills = k),
              () => [],
            )))
        : [],
    )
  // A turn started by run: a failure ends it here (no turn/completed will follow), after undo.
  const begin = (run: () => Promise<unknown>, undo: () => void) => {
    turn = opts
      .beforeTool()
      .then(run)
      .then((r) => parse(CX.turn, r, 'codex turn').turn.id)
    turn.catch((e) => {
      undo()
      turn = null
      proposal = undefined
      opts.emit(
        limitOrError(`codex: ${e.message}`, {
          resetAt: limitReset(limitWindows),
          ...(e instanceof RpcReplyError && { retry: true, confirmed: e.code === 429 }),
        }),
      )
      opts.emit({ type: 'turn_complete' })
    })
    return quiet(turn.then(() => {}))
  }

  const adapter = {
    get agentSessionId() {
      return threadId
    },
    send(text: string, images?: AdapterImage[], exitPlan?: true): Promise<void> {
      if (exitPlan && turn) {
        const e = new Error('finish the current turn before implementing the plan')
        fail(e)
        return Promise.reject(e)
      }
      // codex has no pre-tool hook without approvals, so the start checkpoint precedes the whole turn.
      const review =
        !turn
        && !images?.length
        && codexReview(
          text,
          (b) =>
            Bun.spawnSync(['git', 'show-ref', '--verify', '--quiet', `refs/heads/${b}`], { cwd: opts.cwd }).success,
        )
      if (review)
        return begin(
          () => call('review/start', { threadId, target: review }),
          () => {},
        )
      if (!turn) {
        if (exitPlan) plan = false
        const o = next
        next = null
        sent = o?.model
        if (o?.effort) effort = o.effort
        const mode =
          plan || planned || exitPlan
            ? {
                collaborationMode: {
                  mode: plan ? 'plan' : 'default',
                  settings: { model: o?.model ?? model, reasoning_effort: effort, developer_instructions: null },
                },
              }
            : {}
        const was = planned
        planned = plan
        return begin(
          async () => call('turn/start', { threadId, input: await input(text, images), ...o, ...mode }),
          () => {
            next ??= o // not applied: the next turn tries again
            planned = was
            sent = undefined
          },
        )
      }
      return quiet(
        turn
          // The turn never started: its failure is reported (begin); the text is not sent as a turn of its own.
          .then(async (expectedTurnId) =>
            call('turn/steer', { threadId, input: await input(text, images), expectedTurnId }).then(
              () => {},
              // Turn finished between our check and the steer: start a new one.
              (e): Promise<void> | void => (turn ? (fail(e), Promise.reject(e)) : adapter.send(text, images)),
            ),
          ),
      )
    },
    // A background terminal: codex kills it (thread/backgroundTerminals/terminate), and its item/completed ends the task;
    // a sub-agent: its running turn is interrupted.
    async stopTask(id: string) {
      const bg = bgs.get(id),
        sub = others.get(id)
      if (bg) {
        const r = parse(
          CX.terminated,
          await call('thread/backgroundTerminals/terminate', { threadId, processId: bg.pid }),
          'codex thread/backgroundTerminals/terminate',
        )
        if (!r.terminated) throw new Error(`codex: background terminal ${id} did not stop`)
        bg.stopped = true
      } else if (sub) await call('turn/interrupt', { threadId: id, turnId: sub })
      else throw new Error(`codex: no running task ${id}`)
    },
    async interrupt() {
      for (const id of [...asked.keys()]) (adapter.answer(id, null), opts.emit({ type: 'ask_closed', id }))
      if (turn) await call('turn/interrupt', { threadId, turnId: await turn })
    },
    approve(id: string, decision: ApprovalDecision, _message?: string, stop?: boolean) {
      pending.get(id)?.(decision, stop)
      pending.delete(id)
    },
    answer(id: string, answers: string[][] | null) {
      asked.get(id)?.(answers)
      asked.delete(id)
    },
    // Runs as a turn (turn/started … turn/completed).
    compact() {
      call('thread/compact/start', { threadId }).catch((e) => {
        fail(e)
        opts.emit({ type: 'turn_complete' })
      })
    },
    async configure(c: { model?: string; effort?: string; fast?: boolean; plan?: boolean }) {
      next = nextTurn(await allModels(call), c)
      plan = !!c.plan
    },
    // codex reloads its MCP servers' config, every thread's on this app-server (a shared one's too), and starts them
    // again; this one's connection on the thread is then read. Unknown yet: starting, so its next start event decides.
    async mcpRestart(name: string) {
      await call('config/mcpServer/reload', undefined)
      const r = parse(
        CX.mcpStatus,
        await call('mcpServerStatus/list', { threadId, serverName: name, detail: 'toolsAndAuthOnly' }),
        'codex mcpServerStatus/list',
      )
      const x = r.data.find((d) => d.name === name)
      if (x) mcpSet(codexMcp(name, x.runtimeStatus, x.toolsError))
    },
    async rename(title: string) {
      await call('thread/name/set', { threadId, name: title })
    },
    async commands() {
      skills = await skillsOf(call, opts.cwd, !opts.trusted)
      return codexCommands(skills)
    },
    async stop() {
      stopped = true
      if (opts.shared) {
        // A shared process outlives the chat: its asks answered, its turn interrupted and waited for (a bounded wait),
        // then its threads unsubscribed, so codex unloads them; the agent runs nothing once the chat stopped.
        for (const r of pending.values()) r('deny')
        for (const r of asked.values()) r(null)
        pending.clear()
        asked.clear()
        // the chat's turn and each sub-agent's (codex interrupts one thread at a time), all within one deadline
        const end = Date.now() + 5000,
          left = () => Bun.sleep(Math.max(0, end - Date.now()))
        const t = turn
        await Promise.race([
          Promise.all([
            t?.then((turnId) => call('turn/interrupt', { threadId, turnId })),
            ...[...others].map(([x, turnId]) => call('turn/interrupt', { threadId: x, turnId })),
          ]).catch(() => {}),
          left(),
        ])
        while ((turn || others.size) && Date.now() < end) await Bun.sleep(50)
        const threads = [threadId, ...subs.keys(), ...kids].filter(Boolean)
        await Promise.race([
          Promise.all(threads.map((x) => call('thread/unsubscribe', { threadId: x }).catch(() => {}))),
          Bun.sleep(2000),
        ])
      }
      leave()
      await exited()
    },
  }
  return adapter
}

// codex's app-server, as the adapter runs it: thread/read finds the thread (an error: none), its turns hold the items
// the live mapping takes. ponytail: the thread's current model stands for every turn's.
async function codexSession(id: string, o: { binary?: string; env?: Record<string, string> }): Promise<Found | null> {
  const { p, call } = await appServer({ ...o, cwd: os.homedir() })
  const read = (includeTurns: boolean) =>
    call('thread/read', { threadId: id, includeTurns }).then((r) => parse(CX.read, r, 'codex thread/read').thread)
  const t = await read(false).catch(() => null)
  if (!t) return (p.kill(), null)
  return { cwd: t.cwd, title: t.name ?? undefined, steps: () => read(true).then(codexSteps), close: () => p.kill() }
}
function codexSteps(t: CodexThread): Step[] {
  const steps: Step[] = t.model ? [{ type: 'model', model: t.model }] : []
  for (const it of t.turns.flatMap((x) => x.items)) {
    if (it.type !== 'userMessage') steps.push(...mapCodexNotification('item/completed', { item: it }).filter(isStep))
    else {
      const text = parse(CX.userMessage, it, 'codex userMessage')
        .content.map((c) => (c.type === 'text' ? c.text : ''))
        .filter(Boolean)
        .join('\n')
      if (text) steps.push({ type: 'user', text })
    }
  }
  return steps
}

// thread/fork through lastTurnId, through a short-lived app-server outside the project (as the importer's); the fork keeps
// the turns' ids. o.signal (in o) kills that app-server. An aside's fork is attached to its source (experimental): stored,
// so the chat's own app-server resumes it, but hidden from codex's lists and duckdock's import. Not ephemeral: that
// thread lives only in the app-server that made it.
export const fork: NonNullable<AdapterFactory['fork']> = (src, o) =>
  withAppServer({ ...o, cwd: os.homedir() }, async (call) => ({
    resume: parse(
      CX.thread,
      await call('thread/fork', {
        threadId: src.resume,
        lastTurnId: src.at,
        cwd: o.cwd,
        excludeTurns: true,
        ...(o.aside && { attachToSource: true }),
      }),
      'codex thread/fork',
    ).thread.id,
  }))

// codex's stored threads (import.ts): its interactive and app-server threads whose cwd is dir (not sub-agents'),
// through a short-lived app-server, not in dir: its project config stays unread.
export const importer: AgentImport = {
  session: codexSession,
  list: (dir, o, limit) =>
    withAppServer({ ...o, cwd: os.homedir() }, async (call) => {
      const r = parse(
        CX.list,
        await call('thread/list', { cwd: dir, limit, sourceKinds: ['cli', 'vscode', 'exec', 'appServer'] }),
        'codex thread/list',
      )
      return r.data.map((t) => ({ id: t.id, title: t.name || t.preview, at: t.updatedAt * 1000 }))
    }),
  rename: async (id, title, o) => {
    await withAppServer({ ...o, cwd: os.homedir() }, (call) => call('thread/name/set', { threadId: id, name: title }))
  },
}

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: codex,
  fork,
  listModels,
  listCommands,
  usage: listUsage,
  login,
  loginPolicy,
  importer,
}
