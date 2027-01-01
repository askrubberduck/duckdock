import { z } from 'zod'

import { bool as b, oneOf, str as s } from '../settings.ts'
import { n, obj, list } from './external.ts'

// codex app-server's notification and request params, by method. An item of a type not listed here is never read.
const id = obj({ id: s })
// The API's error body, as codex can pass it on whole in a turn's error.
export const codexApiError = obj({ error: obj({ message: s }) })
// codex's models.json in its repo (codex.ts needs): the lowest codex each model runs on.
export const codexModelNeeds = obj({ models: list(obj({ slug: s, minimal_client_version: s.nullish() })) })
const breakdown = obj({
  totalTokens: n,
  inputTokens: n,
  cachedInputTokens: n,
  cacheWriteInputTokens: n,
  outputTokens: n,
  reasoningOutputTokens: n,
})
export type CodexUsage = z.infer<typeof breakdown>
const limitWindow = obj({ usedPercent: n, windowDurationMins: n.nullable(), resetsAt: n.nullable() }).nullable()
const rateLimits = obj({
  limitName: s.nullable(),
  primary: limitWindow,
  secondary: limitWindow,
  credits: obj({ unlimited: b, balance: s.nullable() }).nullable(),
  // A gateway's or a workspace's spend control: used of limit ("unlimited": no cap) this month, in unit (older codex
  // leaves it out for credits). spendControlReached: the cap stops the account's requests.
  individualLimit: obj({
    unit: oneOf(['usd', 'credit']).nullish(),
    limit: s,
    used: s,
    resetsAt: n.nullish(),
  }).nullish(),
  spendControlReached: b.nullish(),
})
export type CodexRateLimits = z.infer<typeof rateLimits>
const item = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  obj({ type: z.literal(type), id: s, ...shape })
const codexItem = z.discriminatedUnion(
  'type',
  [
    item('agentMessage', { text: s, phase: s.nullish() }),
    item('plan', { text: s }),
    item('reasoning', { summary: list(s), content: list(s) }),
    // processId: a unified exec terminal's; source unifiedExecInteraction: a poll of one (0.171 polls by
    // item/commandExecution/terminalInteraction instead). One still running when its turn ends runs on in the
    // background; its item/completed comes when it exits.
    item('commandExecution', {
      command: s,
      status: s,
      exitCode: n.nullish(),
      aggregatedOutput: s.nullish(),
      processId: s.nullish(),
      source: s.nullish(),
    }),
    item('fileChange', {
      status: s,
      changes: list(obj({ path: s, kind: z.union([s, obj({ type: s, move_path: s.nullish() })]).nullish(), diff: s })),
    }),
    // result: McpText reads duckdock's own
    item('mcpToolCall', {
      server: s,
      tool: s,
      status: s,
      arguments: z.unknown().optional(),
      error: z.unknown().optional(),
      result: z.unknown().optional(),
    }),
    item('collabAgentToolCall', {
      tool: s,
      status: s,
      prompt: s.nullish(),
      receiverThreadIds: list(s),
      model: s.nullish(), // spawnAgent's: the model its agent runs
      agentsStates: z.record(z.string(), obj({ message: s.nullish(), status: s.nullish() }).nullish()),
    }),
    // 0.173's spawn (kind started, the call's id) and what its agent does next (interacted, interrupted, completed)
    item('subAgentActivity', { kind: s, agentThreadId: s, agentPath: s, model: s.nullish() }),
    item('exitedReviewMode', { review: s }), // review/start's findings, as text
    item('webSearch', { query: s.nullish() }),
    item('contextCompaction', {}),
    item('sleep', { durationMs: n }), // the clock.sleep tool
    item('dynamicToolCall', {
      tool: s,
      namespace: s.nullish(),
      status: s,
      arguments: z.unknown().optional(),
      contentItems: list(obj({ type: s, text: s.nullish() })).nullish(),
      success: b.nullish(),
    }),
  ],
  { error: 'a known item' },
)
export type CodexItem = z.infer<typeof codexItem>
export const CODEX_ITEMS: ReadonlySet<unknown> = new Set(codexItem.options.map((o) => o.shape.type.value))
export const codexItemPeek = obj({ item: obj({ type: z.unknown().optional() }).nullish() })
// A JSON-RPC message: a request (id, method), a notification (method), or an answer to ours (id, result or error).
export const jsonRpc = obj({
  id: z.union([n, s]).nullish(),
  method: s.nullish(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: obj({ message: s.nullish(), code: n.nullish() }).nullish(),
})
const thread = { threadId: s.nullish() } // a sub-agent's notifications name its thread
const note = <M extends string, S extends z.ZodRawShape>(method: M, params: S) =>
  obj({ method: z.literal(method), params: obj({ ...thread, ...params }) })
export const codexNotification = z.discriminatedUnion('method', [
  note('account/rateLimits/updated', { rateLimits }),
  note('thread/tokenUsage/updated', {
    tokenUsage: obj({ modelContextWindow: n.nullable(), last: breakdown, total: breakdown }),
  }),
  note('item/commandExecution/outputDelta', { itemId: s, delta: s.nullish() }),
  note('item/commandExecution/terminalInteraction', { itemId: s, processId: s, stdin: s }), // a write or poll ('')
  note('item/mcpToolCall/progress', { itemId: s, message: s }),
  note('item/agentMessage/delta', { itemId: s, delta: s }),
  note('item/plan/delta', { itemId: s, delta: s }), // plan mode's proposed plan as it is written
  note('item/reasoning/summaryTextDelta', { itemId: s, delta: s, summaryIndex: n }),
  note('item/reasoning/textDelta', { itemId: s, delta: s, contentIndex: n }),
  note('turn/plan/updated', { plan: z.unknown().optional() }),
  note('thread/name/updated', { threadName: s.nullish() }),
  note('model/rerouted', { toModel: s, reason: s.nullish() }),
  // An MCP server's start (threadId null: the app-server's own); failureReason reauthenticationRequired: a sign-in.
  note('mcpServer/startupStatus/updated', { name: s, status: s, error: s.nullish(), failureReason: s.nullish() }),
  // A request codex sends again (willRetry; a failed turn's own error comes with turn/completed), and its warnings.
  note('error', {
    error: obj({ message: s, additionalDetails: s.nullish(), codexErrorInfo: z.unknown().optional() }),
    willRetry: b.nullish(),
  }),
  note('warning', { message: s }),
  note('guardianWarning', { message: s }), // its auto-review's warning to the human
  note('configWarning', { summary: s, details: s.nullish(), path: s.nullish() }),
  note('deprecationNotice', { summary: s, details: s.nullish() }),
  note('turn/started', { turn: id }),
  note('turn/completed', {
    turn: obj({
      status: s,
      error: obj({ message: s.nullish(), codexErrorInfo: z.unknown().optional() }).nullish(),
      id: s.nullish(),
    }),
  }),
  note('thread/started', { thread: obj({ id: s, agentNickname: s.nullish(), agentRole: s.nullish() }) }),
  note('thread/closed', {}),
  // A request of codex's that no longer waits: answered, or withdrawn (its turn or its thread ended, an input it timed out).
  note('serverRequest/resolved', { requestId: z.union([n, s]) }),
  note('item/started', { item: codexItem }),
  note('item/completed', { item: codexItem, turnId: s.nullish() }),
])
export type CodexNotification = z.infer<typeof codexNotification>
export const CODEX_NOTIFICATIONS: ReadonlySet<unknown> = new Set(
  codexNotification.options.map((o) => o.shape.method.value),
)
const ask = <M extends string, S extends z.ZodRawShape>(method: M, params: S) =>
  obj({ method: z.literal(method), params: obj(params) })
export const codexRequest = z.discriminatedUnion('method', [
  ask('item/tool/requestUserInput', {
    itemId: s,
    questions: list(
      obj({
        id: s,
        question: s,
        header: s.nullish(),
        isOther: b.nullish(),
        isSecret: b.nullish(),
        options: list(obj({ label: s, description: s.optional() })).nullish(),
      }),
    ),
  }),
  ask('mcpServer/elicitation/request', {
    serverName: s.nullish(),
    mode: s.nullish(),
    message: s.nullish(),
    requestedSchema: z.unknown().optional(),
    _meta: obj({
      codex_approval_kind: z.unknown().optional(),
      tool_name: z.unknown().optional(),
      tool_params: z.unknown().optional(),
    }).nullish(),
  }),
  ask('item/commandExecution/requestApproval', {
    itemId: s,
    approvalId: s.nullish(),
    // writeStdin: input to a running terminal; humanCommand needs a capability duckdock does not declare.
    kind: oneOf(['command', 'writeStdin', 'humanCommand']).nullish(),
    command: s.nullish(),
    cwd: z.unknown().optional(),
    reason: z.unknown().optional(),
    networkApprovalContext: obj({ host: s }).nullish(),
    proposedExecpolicyAmendment: list(s).nullish(), // a rule's prefix codex proposes: the command's leading words
    // the answers codex takes (experimental API): strings, and objects for amendments; absent: every one
    availableDecisions: list(z.unknown()).nullish(),
  }),
  ask('item/fileChange/requestApproval', { itemId: s, reason: z.unknown().optional(), grantRoot: s.nullish() }),
  // Extra file or network access for the rest of the turn; the grant echoes it whole (codex intersects).
  ask('item/permissions/requestApproval', {
    itemId: s,
    cwd: z.unknown().optional(),
    reason: z.unknown().optional(),
    permissions: z.record(z.string(), z.unknown(), { error: 'an object' }),
  }),
])
export type CodexRequest = z.infer<typeof codexRequest>
export const CODEX_REQUESTS: ReadonlySet<unknown> = new Set(codexRequest.options.map((o) => o.shape.method.value))
// Its answers to duckdock's calls, by method. A thread's items go through codexNotification's item/completed (a
// userMessage, which it does not read, through userMessage).
const codexModel = obj({
  model: s,
  displayName: s,
  supportedReasoningEfforts: list(obj({ reasoningEffort: s })),
  defaultReasoningEffort: s,
  isDefault: b,
  serviceTiers: list(id).nullish(),
  defaultServiceTier: s.nullish(),
})
export type CodexModel = z.infer<typeof codexModel>
const codexAccount = obj({ account: obj({ type: s, email: s.nullish(), planType: s.nullish() }).nullable() })
export type CodexAccount = z.infer<typeof codexAccount>
export const codexResult = {
  config: obj({
    config: obj({
      mcp_servers: z.record(z.string(), z.unknown()).nullish(),
      forced_login_method: oneOf(['chatgpt', 'api']).nullish(),
      forced_chatgpt_workspace_id: z.union([s, list(s)]).nullish(),
      sandbox_workspace_write: obj({
        writable_roots: list(s).nullish(),
        network_access: z.boolean().nullish(),
        exclude_tmpdir_env_var: z.boolean().nullish(),
        exclude_slash_tmp: z.boolean().nullish(),
      }).nullish(),
    }),
  }),
  models: obj({ data: list(codexModel), nextCursor: s.nullish() }),
  account: codexAccount,
  rateLimits: obj({ rateLimits }),
  // mcpServerStatus/list of one server on a thread: its connection now (authenticationRequired: a sign-in)
  mcpStatus: obj({ data: list(obj({ name: s, runtimeStatus: s.nullish(), toolsError: s.nullish() })) }),
  // account/login/start: a browser login's page, or a device code's page and code
  login: obj({ loginId: s, authUrl: s.nullish(), verificationUrl: s.nullish(), userCode: s.nullish() }),
  loginDone: obj({ loginId: s.nullish(), success: b, error: s.nullish() }), // account/login/completed
  // thread/start, thread/resume and thread/fork
  thread: obj({
    thread: id,
    model: s.nullish(),
    reasoningEffort: s.nullish(),
    collaborationMode: obj({ mode: s.nullish() }).nullish(),
  }),
  titleThread: obj({
    thread: obj({ id: s, ephemeral: z.literal(true) }),
    approvalPolicy: z.literal('never'),
    activePermissionProfile: obj({ id: z.literal(':read-only') }),
    sandbox: obj({ type: z.literal('readOnly'), networkAccess: z.literal(false) }),
  }),
  turn: obj({ turn: id }), // turn/start and review/start
  // thread/sample: one response on an ephemeral fork of the thread; text null when it tried a tool or said nothing
  sample: obj({
    text: s.nullable(),
    inputTokens: n.nullable(),
    cachedInputTokens: n.nullable(),
    outputTokens: n.nullable(),
  }),
  // hooks/list of a thread: its hooks, sessionFlags those of thread/start's config, trusted once state names their hash
  hooks: obj({
    data: list(obj({ hooks: list(obj({ key: s, source: s, eventName: s, currentHash: s, trustStatus: s })) })),
  }),
  terminated: obj({ terminated: b }), // thread/backgroundTerminals/terminate
  skills: obj({
    data: list(
      obj({
        skills: list(
          obj({
            name: s,
            description: s,
            path: s,
            enabled: b,
            scope: s,
            shortDescription: s.nullish(),
            interface: obj({ shortDescription: s.nullish() }).nullish(),
          }),
        ),
      }),
    ),
  }),
  read: obj({
    thread: obj({
      cwd: s,
      name: s.nullish(),
      model: s.nullish(),
      turns: list(obj({ items: list(obj({ type: z.unknown().optional() })) })),
    }),
  }),
  userMessage: obj({ content: list(obj({ type: z.unknown().optional(), text: s.nullish() })) }),
  list: obj({ data: list(obj({ id: s, name: s.nullish(), preview: s, updatedAt: n })) }),
}
export type CodexThread = z.infer<typeof codexResult.read>['thread']
export const codexTitleReply = z.strictObject({ title: s, branch: s })

// An MCP tool's result that is text alone, as the agent reads it.
export const McpText = obj({ content: z.array(obj({ type: z.literal('text'), text: s })) }).transform((r) =>
  r.content.map((c) => c.text).join('\n'),
)
