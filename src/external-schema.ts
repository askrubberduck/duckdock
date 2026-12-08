// External responses (D6): Linear GraphQL, Jira REST, gh's JSON, agent CLIs' events. Only the fields the code reads;
// one read with ?. or ?? is nullish here; objects are not strict, so a vendor's extra fields pass.
import { z } from 'zod'

import { IMAGE_MIMES } from './protocol/session.ts'
import { bool as b, isNum, isStr, oneOf, rule, str as s } from './settings-schema.ts'

const n = rule<number>('a number', isNum)
const obj = <S extends z.ZodRawShape>(shape: S) => z.object(shape, { error: 'an object' })
const list = <T extends z.ZodType>(t: T) => z.array(t, { error: 'a list' })
const nodes = <T extends z.ZodType>(t: T) => obj({ nodes: list(t) })
const named = obj({ name: s.nullish() }).nullish()

// Linear (GraphQL data) and Jira (REST).
export const trackerError = obj({
  errors: z.union([list(obj({ message: s.optional() })), z.record(z.string(), z.unknown())]).optional(),
  errorMessages: list(z.unknown()).optional(),
})
export type TrackerError = z.infer<typeof trackerError>
const linearNode = obj({
  identifier: s,
  title: s,
  url: s,
  branchName: s.nullish(),
  priority: n.nullish(),
  updatedAt: s,
  createdAt: s.nullish(),
  state: obj({ name: s.nullish(), type: s.nullish() }).nullish(),
  assignee: named,
})
export type LinearNode = z.infer<typeof linearNode>
const linearRelations = obj({
  relations: nodes(obj({ id: s, type: s, relatedIssue: linearNode.nullish() })).nullish(),
  inverseRelations: nodes(obj({ id: s, type: s, issue: linearNode.nullish() })).nullish(),
})
export type LinearRelations = z.infer<typeof linearRelations>
const issue = <S extends z.ZodRawShape>(shape: S) => obj({ issue: obj(shape).nullish() })
// A mutation's {<name>: {success}}.
export const linearOk = z.record(z.string(), obj({ success: b.nullish() }).nullish())
export const linear = {
  data: <S extends z.ZodType>(data: S) => obj({ data }),
  viewer: obj({ viewer: obj({ name: s }) }),
  id: issue({ id: s }),
  issues: obj({ issues: nodes(linearNode) }),
  assigned: obj({ viewer: obj({ assignedIssues: nodes(linearNode) }) }),
  teams: obj({ teams: nodes(obj({ id: s })) }),
  team: issue({ id: s, team: obj({ id: s }) }),
  states: issue({ id: s, team: obj({ states: nodes(obj({ id: s, name: s, type: s, position: n })) }) }),
  labels: obj({
    issue: obj({ id: s, team: obj({ id: s }), labels: nodes(obj({ name: s })) }).nullish(),
    issueLabels: nodes(obj({ id: s, team: obj({ id: s }).nullish() })),
  }),
  relations: issue({ id: s, ...linearRelations.shape }),
  view: obj({
    issue: linearNode
      .extend({
        description: s.nullish(),
        priorityLabel: s.nullish(),
        creator: named,
        labels: nodes(obj({ name: s })).nullish(),
        parent: obj({ identifier: s, title: s.nullish() }).nullish(),
        children: nodes(linearNode).nullish(),
        comments: nodes(obj({ body: s.nullish(), createdAt: s, user: named })),
        ...linearRelations.shape,
      })
      .nullish(),
  }),
  commentCreate: obj({ commentCreate: obj({ success: b.nullish(), comment: obj({ id: s }).nullish() }).nullish() }),
  issueCreate: obj({
    issueCreate: obj({ success: b.nullish(), issue: obj({ id: s, identifier: s, url: s }).nullish() }).nullish(),
  }),
  labelCreate: obj({ issueLabelCreate: obj({ success: b.nullish(), issueLabel: obj({ id: s }).nullish() }).nullish() }),
}

// Atlassian Document Format: a node's attrs are read per node type (tickets-jira.ts adfToMd).
const adf = z.object(
  {
    type: s.optional(),
    text: s.optional(),
    attrs: z.record(z.string(), z.unknown()).nullish(),
    marks: list(obj({ type: s, attrs: z.record(z.string(), z.unknown()).nullish() })).optional(),
    get content(): z.ZodOptional<z.ZodArray<typeof adf>> {
      return z.array(adf, { error: 'a list' }).optional()
    },
  },
  { error: 'an object' },
)
export type Adf = z.infer<typeof adf>
const jiraFields = obj({
  summary: s.nullish(),
  updated: s.nullish(),
  created: s.nullish(),
  assignee: obj({ displayName: s.nullish() }).nullish(),
  status: obj({ name: s.nullish(), statusCategory: obj({ key: s.nullish() }).nullish() }).nullish(),
  priority: named,
})
const jiraIssue = obj({ key: s, fields: jiraFields.nullish() })
export type JiraIssue = z.infer<typeof jiraIssue>
const issuelinks = list(
  obj({
    id: s,
    type: obj({ name: s.nullish(), outward: s.nullish() }).nullish(),
    outwardIssue: jiraIssue.nullish(),
    inwardIssue: jiraIssue.nullish(),
  }),
).nullish()
const jiraLinks = obj({ fields: obj({ issuelinks }).nullish() })
export type JiraLinks = z.infer<typeof jiraLinks>
const jiraType = obj({ id: s, name: s.nullish(), hierarchyLevel: n.nullish(), subtask: b.nullish() })
export type JiraType = z.infer<typeof jiraType>
export const jira = {
  // Jira answers some writes with nothing (or null): what they answer is not read.
  unread: z.unknown().optional(),
  myself: obj({ displayName: s }),
  id: obj({ id: s.nullish() }),
  key: obj({ key: s }),
  search: obj({ issues: list(jiraIssue) }),
  children: obj({ issues: list(jiraIssue).nullish() }),
  transitions: obj({
    transitions: list(
      obj({
        id: s,
        name: s,
        to: obj({ name: s.nullish(), statusCategory: obj({ key: s.nullish() }).nullish() }).nullish(),
      }),
    ).nullish(),
  }),
  release: obj({
    fields: obj({ fixVersions: list(named).nullish(), project: obj({ id: s.nullish() }).nullish() }).nullish(),
  }),
  versions: list(obj({ name: s.nullish() })),
  links: jiraLinks,
  types: obj({ issueTypes: list(jiraType).nullish(), createMetaIssueType: list(jiraType).nullish() }),
  issuetype: obj({ fields: obj({ issuetype: jiraType.partial().nullish() }).nullish() }),
  view: jiraIssue.extend({
    fields: jiraFields
      .extend({
        description: adf.nullish(),
        comment: obj({
          comments: list(
            obj({ author: obj({ displayName: s.nullish() }).nullish(), body: adf.nullish(), created: s.nullish() }),
          ).nullish(),
        }).nullish(),
        parent: obj({ key: s.nullish(), fields: obj({ summary: s.nullish() }).nullish() }).nullish(),
        labels: list(s).nullish(),
        reporter: obj({ displayName: s.nullish() }).nullish(),
        issuelinks,
      })
      .nullish(),
  }),
}

// gh's --json and api graphql output.
const ghCheck = obj({
  name: s.nullish(),
  context: s.nullish(),
  state: s.nullish(),
  status: s.nullish(),
  conclusion: s.nullish(),
  startedAt: s.nullish(),
  completedAt: s.nullish(),
  detailsUrl: z.unknown().optional(),
  targetUrl: z.unknown().optional(),
})
export type GhCheck = z.infer<typeof ghCheck>
const rollup = list(ghCheck).nullish()
const author = obj({ login: s.nullish() }).nullish()
const ghPullRequest = <S extends z.ZodRawShape>(shape: S) =>
  obj({ data: obj({ repository: obj({ pullRequest: obj(shape).nullish() }).nullish() }).nullish() })
const ghReviews = ghPullRequest({
  reviews: nodes(
    obj({
      id: s.nullish(),
      url: z.unknown().optional(),
      state: s.nullish(),
      submittedAt: s.nullish(),
      author,
      commit: obj({ oid: z.unknown().optional() }).nullish(),
    }),
  ).nullish(),
  reviewThreads: nodes(
    obj({
      isResolved: b.nullish(),
      isOutdated: b.nullish(),
      path: s.nullish(),
      line: z.unknown().optional(),
      originalLine: z.unknown().optional(),
      comments: nodes(
        obj({ body: s.nullish(), url: z.unknown().optional(), pullRequestReview: obj({ id: s.nullish() }).nullish() }),
      ).nullish(),
    }),
  ).nullish(),
})
export type GhReviews = z.infer<typeof ghReviews>
const ghPr = obj({
  number: n,
  title: s.nullish(),
  url: z.unknown().optional(),
  author,
  headRefName: s,
  baseRefName: s,
  isDraft: b.nullish(),
  isCrossRepository: b.nullish(),
  reviewDecision: s.nullish(),
  statusCheckRollup: rollup,
  mergeStateStatus: s.nullish(),
  updatedAt: s.nullish(),
  mergedAt: s.nullish(),
})
export type GhPr = z.infer<typeof ghPr>
export const gh = {
  view: obj({
    title: s.nullish(),
    author,
    createdAt: s.nullish(),
    body: s.nullish(),
    labels: list(obj({ name: s, color: s.nullish() })).nullish(),
    // a User has login, a Team name
    reviewRequests: list(obj({ login: s.nullish(), name: s.nullish() })).nullish(),
    latestReviews: list(obj({ author, state: s.nullish() })).nullish(),
    statusCheckRollup: rollup,
    comments: list(obj({ id: s.nullish(), author, body: s.nullish(), createdAt: s.nullish() })).nullish(),
    reviews: list(
      obj({ id: s.nullish(), author, body: s.nullish(), state: s.nullish(), submittedAt: s.nullish() }),
    ).nullish(),
    commits: list(
      obj({
        oid: s,
        messageHeadline: s.nullish(),
        committedDate: s.nullish(),
        authors: list(obj({ login: s.nullish(), name: s.nullish() })).nullish(),
      }),
    ).nullish(),
    files: list(obj({ path: s, additions: n.nullish(), deletions: n.nullish() })).nullish(),
  }),
  // pr.view's review threads and gh's own login (gh.ts THREADS)
  threads: obj({
    data: obj({
      viewer: obj({ login: s.nullish() }).nullish(),
      repository: obj({
        pullRequest: obj({
          reviewThreads: nodes(
            obj({
              id: s,
              isResolved: b.nullish(),
              isOutdated: b.nullish(),
              path: s.nullish(),
              line: n.nullish(),
              comments: nodes(
                obj({ id: s, author, createdAt: s.nullish(), body: s.nullish(), diffHunk: s.nullish() }),
              ).nullish(),
            }),
          ).nullish(),
        }).nullish(),
      }).nullish(),
    }).nullish(),
  }),
  reviews: ghReviews,
  openReview: ghPullRequest({
    reviews: nodes(obj({ commit: obj({ oid: s.nullish() }).nullish() })).nullish(),
    reviewThreads: nodes(obj({ isResolved: b.nullish() })).nullish(),
  }),
  prs: list(ghPr),
  // gh pr view: the factory's poll and merge facts, a merged PR's diff, a PR's checkout (forge-github.ts pr).
  merged: obj({
    state: s,
    headRefOid: z.unknown().optional(),
    mergeCommit: obj({ oid: z.unknown().optional() }).nullish(),
    baseRefName: z.unknown().optional(),
    headRefName: s.nullish(),
    mergedAt: s.nullish(),
    isDraft: b.nullish(),
    mergeable: s.nullish(),
    statusCheckRollup: rollup,
    isCrossRepository: b.nullish(),
  }),
  // gh pr list --head <branch> --state merged: the factory's landed check (factory-release.ts landedOf).
  landed: list(
    obj({
      number: n,
      mergeCommit: obj({ oid: s.nullish() }).nullish(),
      mergedAt: s.nullish(),
      baseRefName: s.nullish(),
      isCrossRepository: b.nullish(),
    }),
  ),
  // gh repo list --json nameWithOwner,isPrivate,updatedAt,description; gh api user; gh api user/orgs (gh.repos).
  repos: list(obj({ nameWithOwner: s, isPrivate: b, updatedAt: s.nullish(), description: s.nullish() })),
  user: obj({ login: s }),
  orgs: list(obj({ login: s })),
}
export type GhView = z.infer<typeof gh.view>

// codex app-server's notification and request params, by method. An item of a type not listed here is never read.
const id = obj({ id: s })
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
  note('error', { error: obj({ message: s, additionalDetails: s.nullish() }), willRetry: b.nullish() }),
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
// A subagent tool's input as a PreToolUse hook gets it (claude's Agent, Task, Workflow; codex's spawn_agent): what the
// bounds' check reads (AdapterStart.subagent).
// agent_type: codex's role, which may set its own model. description, prompt (claude), task_name (codex): what the
// start is for, as duckdock routes it (spawn.native duckdock). fork_turns ("none" or "all", the default), fork_context
// (v1): codex's fork, which runs the chat's model and takes no override. Loose: a routed start's input goes back whole,
// its model swapped.
export const subagentInput = z.looseObject(
  {
    model: s.nullish(),
    subagent_type: s.nullish(),
    agent_type: s.nullish(),
    description: s.nullish(),
    prompt: s.nullish(),
    task_name: s.nullish(),
    fork_turns: s.nullish(),
    fork_context: z.boolean().nullish(),
  },
  { error: 'an object' },
)
// A claude settings file's env (user, project, local, managed): where the human may set the default subagent model.
export const claudeSettingsEnv = obj({ env: z.record(z.string(), z.unknown()).nullish() })
// claude's AskUserQuestion input as canUseTool gets it: what the question the human answers reads.
export const claudeAskInput = obj({
  questions: list(
    obj({
      question: s,
      header: s.optional(),
      options: list(obj({ label: s, description: s.optional() })),
      multiSelect: b.optional(),
    }),
  ),
})
// codex's PreToolUse hook's stdin (`duckdock hook`, mcp.ts hook).
export const codexHookInput = obj({ tool_name: s, tool_use_id: s.nullish(), tool_input: subagentInput.nullish() })

// ACP's messages (Agent Client Protocol, adapters/acp.ts): session/update's updates by sessionUpdate (another is never
// read), the tool call its updates and session/request_permission carry, and the results the adapter reads.
const acpText = obj({ type: s.nullish(), text: s.nullish() })
const acpToolCall = obj({
  toolCallId: s,
  name: s.nullish(), // agy's own field: the tool's name (title is a label: "File a.txt", "ls -1")
  title: s.nullish(),
  kind: s.nullish(),
  status: s.nullish(),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(), // grok's own shape (grokResult.output)
  locations: list(obj({ path: s, line: n.nullish() })).nullish(),
  content: list(
    obj({
      type: s,
      path: s.nullish(),
      oldText: s.nullish(),
      newText: s.nullish(),
      content: acpText.nullish(),
      // grok's own: an edit's texts are only the part it replaced, each place by its line
      _meta: obj({
        details: list(obj({ old_string: s, new_string: s, old_line: n.nullish() })).nullish(),
      }).nullish(),
    }),
  ).nullish(),
  _meta: obj({ 'x.ai/tool': obj({ name: s.nullish(), namespace: s.nullish() }).nullish() }).nullish(), // grok's own: the tool's name
})
const update = <U extends string, S extends z.ZodRawShape>(u: U, shape: S) =>
  obj({ sessionUpdate: z.literal(u), ...shape })
const acpUpdate = z.discriminatedUnion('sessionUpdate', [
  update('agent_message_chunk', { content: acpText }),
  update('agent_thought_chunk', { content: acpText }),
  update('user_message_chunk', {}),
  update('tool_call', acpToolCall.shape),
  update('tool_call_update', acpToolCall.shape),
  update('plan', { entries: list(obj({ content: s, status: s })) }),
  update('usage_update', { used: n, size: n }),
  update('session_info_update', { title: s.nullish() }),
  update('current_mode_update', { currentModeId: s }),
  update('available_commands_update', {
    availableCommands: list(obj({ name: s, description: s.nullish(), input: obj({ hint: s.nullish() }).nullish() })),
  }),
])
export type AcpUpdate = z.infer<typeof acpUpdate>
export const acpUpdateParams = obj({ update: acpUpdate })
export const ACP_UPDATES: ReadonlySet<unknown> = new Set(acpUpdate.options.map((o) => o.shape.sessionUpdate.value))
export const acpPeek = obj({ update: obj({ sessionUpdate: z.unknown().optional() }).nullish() })
// grok's usage of a turn, by model; the input counts the cached, cost is in 1e-10 USD ticks
const grokModels = z.record(
  s,
  obj({ inputTokens: n, outputTokens: n, cachedReadTokens: n.nullish(), costUsdTicks: n.nullish() }),
)
export type GrokModels = z.infer<typeof grokModels>
export const acpResult = {
  // session/new's (sessionId) and session/resume's
  session: obj({ sessionId: s.nullish(), models: obj({ currentModelId: s.nullish() }).nullish() }),
  permission: obj({ toolCall: acpToolCall, options: list(obj({ optionId: s, kind: s })) }),
  prompt: obj({
    stopReason: s.nullish(),
    usage: obj({
      inputTokens: n,
      outputTokens: n,
      cachedReadTokens: n.nullish(),
      cachedWriteTokens: n.nullish(),
    }).nullish(),
    _meta: obj({
      // grok's own: the context's fill, and the turn's usage
      modelId: s.nullish(),
      totalTokens: n.nullish(),
      usage: obj({ modelUsage: grokModels, costUsdTicks: n.nullish() }).nullish(),
    }).nullish(),
  }),
}
export type AcpPromptResult = z.infer<typeof acpResult.prompt>
// grok's own: what its requests beyond ACP carry (x.ai/exit_plan_mode, x.ai/ask_user_question), what initialize lists (its
// models) and its files.
export const grokResult = {
  editInput: obj({ file_path: s }), // an edit's input
  // todo_write: merge true patches by id; false replaces the list. A status update omits content.
  todos: obj({
    merge: b.nullish(),
    todos: list(obj({ id: s, content: s.nullish(), status: s.nullish() })),
  }),
  useTool: obj({ tool_name: s, tool_input: z.unknown().optional() }), // its use_tool's input: an MCP tool's call
  // a result that comes with no content: an MCP tool's, a listing
  output: obj({
    output: obj({ OkayOutput: z.unknown().optional() }).nullish(),
    Content: obj({ content: s }).nullish(),
  }),
  exitPlan: obj({ planContent: s.nullish() }),
  questions: obj({
    questions: list(
      obj({
        question: s,
        options: list(obj({ label: s, description: s.nullish() })),
        multiSelect: b.nullish(),
      }),
    ),
  }),
  initialize: obj({
    _meta: obj({
      modelState: obj({
        currentModelId: s.nullish(),
        availableModels: list(
          obj({
            modelId: s,
            name: s,
            _meta: obj({
              totalContextTokens: n.nullish(),
              reasoningEfforts: list(obj({ id: s, default: b.nullish() })).nullish(),
            }).nullish(),
          }),
        ),
      }).nullish(),
    }).nullish(),
  }),
  auth: z.record(s, obj({ email: s.nullish(), user_id: s.nullish() }).nullable().catch(null)), // its auth.json: a login each
  // a session's summary.json, and its updates.jsonl's lines that end a turn (usage-scan.ts)
  summary: obj({ info: obj({ id: s, cwd: s }) }),
  turnEnd: obj({
    timestamp_us: n,
    params: obj({
      update: obj({
        sessionUpdate: z.literal('turn_completed'),
        prompt_id: s.nullish(),
        elapsed_ms: n.nullish(),
        usage: obj({ modelUsage: grokModels, costUsdTicks: n.nullish() }).nullish(),
      }),
    }),
  }),
  billing: obj({
    config: obj({
      creditUsagePercent: n.nullish(),
      currentPeriod: obj({
        type: s.nullish(),
        start: s.nullish(),
        end: s.nullish(),
      }).nullish(),
      billingPeriodEnd: s.nullish(),
    }).nullish(),
    subscription_tier: s.nullish(),
  }),
}
export type GrokInitialize = z.infer<typeof grokResult.initialize>
export type GrokBilling = z.infer<typeof grokResult.billing>
// agy's own: a plan artifact's write (its tool input), and its print commands' JSON.
export const agyArtifactInput = obj({
  Path: s.nullish(),
  Content: s.nullish(),
  ArtifactMetadata: obj({
    RequestFeedback: b.nullish(),
    UserFacing: b.nullish(),
    Summary: s.nullish(),
  }).nullish(),
})
export const agyResult = {
  // `agy -p /usage --output-format json` and `/credits` (no model call, num_turns 0).
  usage: obj({
    status: s.nullish(),
    command: obj({
      data: obj({
        groups: list(
          obj({
            name: s,
            buckets: list(
              obj({
                id: s.nullish(),
                name: s.nullish(),
                window: s.nullish(),
                remaining_fraction: n.nullish(),
                reset_time: s.nullish(),
                disabled: b.nullish(),
              }),
            ),
          }),
        ).nullish(),
      }).nullish(),
    }).nullish(),
  }),
  credits: obj({
    status: s.nullish(),
    command: obj({
      data: obj({
        remaining_credits: n.nullish(),
      }).nullish(),
    }).nullish(),
  }),
}
export type AgyUsageResult = z.infer<typeof agyResult.usage>
export type AgyCreditsResult = z.infer<typeof agyResult.credits>

// opencode serve's SSE events ({type, id, data}), by type; another type is never read. One serve per session: every
// event is this session's.
const ocModel = obj({ providerID: s, id: s })
const ocTokens = obj({ input: n, output: n, reasoning: n, cache: obj({ read: n, write: n }) })
const ocFailure = obj({ message: s.nullish(), statusCode: n.nullish() }).nullish()
const ocFormField = obj({
  key: s,
  type: s,
  title: s.optional(),
  description: s.optional(),
  hidden: b.optional(),
  custom: b.optional(),
  options: list(obj({ value: s, label: s, description: s.optional() })).optional(),
})
export type OcFormField = z.infer<typeof ocFormField>
const ocEv = <T extends string, S extends z.ZodRawShape>(type: T, data: S) =>
  obj({ type: z.literal(type), id: s.nullish(), data: obj({ sessionID: s.nullish(), ...data }) })
const ocText = { text: s.nullish(), assistantMessageID: s.nullish(), ordinal: n.nullish() }
const ocSpent = { cost: n.nullish(), tokens: ocTokens.nullish(), assistantMessageID: s.nullish() }
export const ocEvent = z.discriminatedUnion('type', [
  ocEv('session.execution.started', {}),
  ocEv('session.step.started', { model: ocModel.nullish() }),
  ocEv('session.tool.input.started', { id: s, name: s }),
  ocEv('session.tool.called', { id: s, input: z.record(z.string(), z.unknown()).nullish() }),
  // metadata: each tool's own (a shell's exit, an edit's files, …)
  ocEv('session.tool.success', {
    id: s,
    content: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  }),
  ocEv('session.tool.failed', { id: s, error: ocFailure }),
  // a running call's metadata: a subagent call's names its sub-agent's session (sessionID)
  ocEv('session.tool.progress', { id: s, metadata: z.record(z.string(), z.unknown()).nullish() }),
  ocEv('session.text.ended', ocText),
  ocEv('session.text.delta', { ...ocText, delta: s.nullish() }),
  ocEv('session.reasoning.delta', { ...ocText, delta: s.nullish() }),
  ocEv('session.reasoning.ended', ocText),
  ocEv('session.step.ended', ocSpent),
  ocEv('session.step.failed', ocSpent),
  ocEv('session.compaction.ended', { ...ocSpent, model: ocModel.nullish() }),
  ocEv('session.compaction.started', { reason: s.nullish() }),
  ocEv('session.renamed', { title: s.nullish() }),
  ocEv('session.execution.succeeded', {}),
  ocEv('session.execution.failed', { error: ocFailure }),
  ocEv('session.execution.interrupted', {}),
  // a model request it sends again: attempt counts from 1, error says why
  ocEv('session.retry.scheduled', { attempt: n.nullish(), error: ocFailure }),
  // a shell the agent's shell tool runs (whose session: its metadata's); its end names it alone (status: exited,
  // timeout, killed)
  ocEv('shell.created', {
    info: obj({ id: s, command: s.nullish(), file: s.nullish(), metadata: obj({ sessionID: s.nullish() }).nullish() }),
  }),
  ocEv('shell.exited', { id: s, exit: n.nullish(), status: s.nullish() }),
  ocEv('form.created', { form: obj({ id: s, sessionID: s.nullish(), fields: list(ocFormField) }) }),
  // an ask's end, whoever answered it: duckdock, opencode's own TUI, or opencode itself (an interrupt rejects its asks)
  ocEv('form.replied', { id: s }),
  ocEv('form.cancelled', { id: s }),
  ocEv('permission.replied', { requestID: s, reply: z.enum(['once', 'always', 'reject']) }),
  ocEv('mcp.status.changed', { server: s }), // its serve's own servers: no session; /api/mcp tells the state
  ocEv('permission.asked', {
    id: s,
    action: s,
    resources: list(s).nullish(),
    save: list(s).nullish(),
    metadata: z.unknown().optional(),
    source: obj({ id: s.nullish() }).nullish(),
  }),
])
export type OcEvent = z.infer<typeof ocEvent>
export const OC_EVENTS: ReadonlySet<unknown> = new Set(ocEvent.options.map((o) => o.shape.type.value))
// What says whose an event is (a form's session is its form's), and the ask to answer when the event is not of its shape.
export const ocPeek = obj({
  type: z.unknown().optional(),
  data: obj({
    sessionID: z.unknown().optional(),
    id: z.unknown().optional(),
    form: obj({ id: z.unknown().optional(), sessionID: z.unknown().optional() }).nullish(),
    info: obj({ metadata: obj({ sessionID: z.unknown().optional() }).nullish() }).nullish(),
  }).nullish(),
})

// Its answers to duckdock's calls (/api/...), `opencode auth list --format json`, and the config layer duckdock
// adds to (OPENCODE_CONFIG_CONTENT, kept whole). A message part of a type not listed here is never read.
const ocModelInfo = obj({
  providerID: s,
  id: s,
  name: s,
  enabled: b.nullish(),
  variants: list(obj({ id: s })).nullish(),
  limit: obj({ context: n.nullish() }).nullish(),
})
export type OcModelInfo = z.infer<typeof ocModelInfo>
const ocAgent = obj({ id: s, name: s.nullish(), description: s.nullish(), mode: s.nullish(), hidden: b.nullish() })
export type OcAgent = z.infer<typeof ocAgent>
const ocCommand = obj({ name: s, description: s.nullish() })
export type OcCommand = z.infer<typeof ocCommand>
const ocPart = z.discriminatedUnion('type', [
  obj({ type: z.literal('text'), text: s.nullish() }),
  obj({ type: z.literal('reasoning'), text: s.nullish() }),
  obj({
    type: z.literal('tool'),
    id: s,
    name: s,
    state: obj({
      status: s.nullish(),
      input: z.record(z.string(), z.unknown()).nullish(),
      content: z.unknown().optional(),
      error: ocFailure,
      metadata: z.record(z.string(), z.unknown()).nullish(),
    }).nullish(),
  }),
])
export const OC_PARTS: ReadonlySet<unknown> = new Set(ocPart.options.map((o) => o.shape.type.value))
const ocMessage = obj({
  id: s.nullish(),
  type: z.unknown().optional(),
  text: s.nullish(),
  model: obj({ providerID: s.nullish(), id: s.nullish() }).nullish(),
  content: list(obj({ type: z.unknown().optional() })).nullish(),
})
export type OcMessage = z.infer<typeof ocMessage>
export const oc = {
  // /api/mcp: each server's state (connected, pending, failed, needs_auth…) and a failure's error
  mcp: obj({ data: list(obj({ name: s, status: obj({ status: s, error: s.nullish() }) })) }),
  models: obj({ data: list(ocModelInfo) }),
  default: obj({ data: ocModel.nullish() }),
  providers: obj({ data: list(obj({ id: s, name: s })) }),
  agents: obj({ data: list(ocAgent).nullish() }),
  commands: obj({ data: list(ocCommand) }),
  created: obj({ data: obj({ id: s }) }),
  // GET /api/shell/:id/output?cursor=: what the shell wrote from that byte on, and the cursor after it
  shellOutput: obj({ data: obj({ output: s, cursor: n }) }),
  // null: an empty answer
  session: obj({
    data: obj({ title: s.nullish(), location: obj({ directory: s.nullish() }).nullish() }).nullish(),
  }).nullable(),
  messages: obj({ data: list(ocMessage), cursor: obj({ next: s.nullish() }).nullish() }),
  part: ocPart,
  auth: list(obj({ name: s, connections: list(obj({ type: s })).nullish() })),
  // GET /api/integration: the provider catalog, each with its sign-in methods (env: the variables it reads a key from)
  // and the connections it found (env: in which variable).
  integrations: obj({
    data: list(
      obj({
        id: s,
        name: s,
        methods: list(obj({ type: s, names: list(s).nullish() })),
        connections: list(obj({ type: s, name: s.nullish() })).nullish(),
      }),
    ),
  }),
  config: z.looseObject({ mcp: z.record(z.string(), z.unknown()).nullish() }, { error: 'an object' }),
  // OpenRouter's GET /api/v1/key, for a key in duckdock's env
  openrouter: obj({ data: obj({ limit: n.nullable(), limit_remaining: n.nullable(), usage: n }) }),
}
export type OpenrouterKey = z.infer<typeof oc.openrouter>
export type OcIntegration = z.infer<typeof oc.integrations>['data'][number]

// `claude auth status --json` (hostd/accounts.ts, host-status.ts claudeAuth); codex's auth.json and its id_token's claims.
export const claudeAuthStatus = obj({
  loggedIn: b.nullish(),
  authMethod: s.nullish(),
  subscriptionType: s.nullish(),
  email: s.nullish(),
  orgName: s.nullish(),
  apiProvider: s.nullish(),
  configDirectory: s.nullish(),
})
export type ClaudeAuthStatus = z.infer<typeof claudeAuthStatus>
// Claude Code's plugins/installed_plugins.json (host-status.ts findTools): each plugin's installs, by "name@marketplace".
export const claudePlugins = obj({
  plugins: z.record(z.string(), list(obj({ installPath: s, version: s.nullish() }))).nullish(),
})
// Plugin marketplaces (hostd/marketplaces.ts). `claude plugin marketplace list --json`: source github (repo) or git (url).
export const claudeMarkets = list(obj({ name: s, repo: s.nullish(), url: s.nullish(), installLocation: s.nullish() }))
// `codex plugin marketplace list --json`: marketplaceSource git (a URL) or local (a path); none: codex's own.
export const codexMarkets = obj({
  marketplaces: list(obj({ name: s, root: s.nullish(), marketplaceSource: obj({ source: s.nullish() }).nullish() })),
})
// `codex plugin list --json`: what codex has installed (its config.toml lacks the remote ones).
export const codexPluginList = obj({
  installed: list(obj({ pluginId: s, installed: b.nullish() })).nullish(),
})
// codex's config.toml: its [plugins."name@marketplace"] tables, one per plugin it installed.
export const codexConfigPlugins = obj({ plugins: z.record(z.string(), z.unknown()).nullish() })
// `agy plugin list --json`: the plugins agy has, by name ([] none).
export const agyPluginList = list(obj({ name: s }))
// A marketplace's own marketplace.json (.claude-plugin/ or .agents/plugins/): a plugin's source is a path in it
// ("./x", or {source: local, path}) or elsewhere (url, git-subdir, github).
export const marketManifest = obj({
  name: s.nullish(), // the name its CLIs register it by
  plugins: list(
    obj({
      name: s,
      description: s.nullish(),
      source: z.union([s, obj({ source: s.nullish(), path: s.nullish() })]).nullish(),
    }),
  ),
})
export type MarketManifest = z.infer<typeof marketManifest>
export const codexAuthFile = obj({
  OPENAI_API_KEY: s.nullish(),
  auth_mode: s.nullish(),
  tokens: obj({ account_id: s.nullish(), id_token: s.nullish() }).nullish(),
})
// Claude Code's global config (<CLAUDE_CONFIG_DIR or home>/.claude.json): its login's profile, as the CLI cached it.
export const claudeConfig = obj({
  oauthAccount: obj({
    planDisplayName: s.nullish(),
    organizationType: s.nullish(),
    organizationRateLimitTier: s.nullish(),
    organizationRole: s.nullish(),
    organizationName: s.nullish(),
    billingType: s.nullish(),
    subscriptionCreatedAt: s.nullish(),
  }).nullish(),
})
// The id_token's claims; ChatGPT's plan and subscription dates under its auth namespace.
export const jwtClaims = obj({
  email: s.nullish(),
  'https://api.openai.com/auth': obj({
    chatgpt_plan_type: s.nullish(),
    chatgpt_subscription_active_start: s.nullish(),
    chatgpt_subscription_active_until: s.nullish(),
  }).nullish(),
})

// Agent transcripts on disk (hostd/usage-scan.ts): a line (a row's data) each, one not of its shape skipped as one
// not JSON. codex's by its type, an event_msg by its payload's: another one is never read.
const claudeUsage = obj({
  input_tokens: n.nullish(),
  output_tokens: n.nullish(),
  cache_read_input_tokens: n.nullish(),
  cache_creation_input_tokens: n.nullish(),
  cache_creation: obj({ ephemeral_1h_input_tokens: n.nullish() }).nullish(),
  server_tool_use: obj({ web_search_requests: n.nullish() }).nullish(),
})
export type ClaudeUsage = z.infer<typeof claudeUsage>
export const claudeLine = obj({
  type: s.nullish(),
  uuid: s.nullish(),
  sessionId: s.nullish(),
  cwd: s.nullish(),
  timestamp: s.nullish(),
  gitBranch: s.nullish(),
  isMeta: b.nullish(),
  isSidechain: b.nullish(),
  isCompactSummary: b.nullish(),
  message: obj({
    id: s.nullish(),
    model: s.nullish(),
    content: z.unknown().optional(),
    usage: claudeUsage.nullish(),
  }).nullish(),
})
const codexTokens = obj({
  input_tokens: n.nullish(),
  cached_input_tokens: n.nullish(),
  output_tokens: n.nullish(),
  cache_write_input_tokens: n.nullish(),
})
export type CodexTokens = z.infer<typeof codexTokens>
const codexMeta = obj({
  id: s.nullish(),
  cwd: s.nullish(),
  creator_account_id: s.nullish(),
  git: obj({ branch: s.nullish() }).nullish(),
})
export type CodexMeta = z.infer<typeof codexMeta>
const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) => obj({ type: z.literal(type), ...shape })
export const codexLine = z.discriminatedUnion('type', [
  event('session_meta', { payload: codexMeta }),
  event('turn_context', { payload: obj({ model: s.nullish() }) }),
  event('event_msg', {
    timestamp: s.nullish(),
    payload: z.discriminatedUnion('type', [
      event('task_started', {}),
      event('thread_settings_applied', { thread_settings: obj({ model: s.nullish() }).nullish() }),
      event('token_count', {
        info: obj({ total_token_usage: codexTokens.nullish(), last_token_usage: codexTokens.nullish() }).nullish(),
      }),
    ]),
  }),
])
export const opencodeRow = obj({
  time: obj({ created: n.nullish() }).nullish(),
  cost: n.nullish(),
  model: obj({ providerID: s.nullish(), id: s.nullish() }).nullish(),
  tokens: obj({
    input: n.nullish(),
    output: n.nullish(),
    reasoning: n.nullish(),
    cache: obj({ read: n.nullish(), write: n.nullish() }).nullish(),
  }).nullish(),
})
export type OpencodeRow = z.infer<typeof opencodeRow>

// TypeSafe's System One answers (hostd/decide.ts), one per question id, each parsed on its own (systemoneAnswer): a
// bad one leaves only its question unanswered. sure() checks each p.
export const systemone = obj({
  model: s.nullish(),
  usage: obj({ input_tokens: n.nullish(), output_tokens: n.nullish() }).nullish(),
  answers: z.record(z.string(), z.unknown()).nullish(),
})
export const systemoneAnswer = obj({
  noul: n.nullish(),
  choice: s.nullish(),
  probabilities: z.record(z.string(), n.nullable()).nullish(),
})
export type Systemone = z.infer<typeof systemone>
// GET <base>/models (with the key): the model ids typesafe:<model> takes (fixtures/systemone-models.json).
export const systemoneModels = obj({ models: list(obj({ name: s })) })

// nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits, a line a GPU
// split at its commas: util a share (1 full), memory in bytes. [N/A] fails the line.
const csvNum = z.coerce.number({ error: 'a number' })
export const nvidiaSmiGpu = z
  .tuple([s, csvNum, csvNum, csvNum], { error: 'name, util, used, total' })
  .transform(([model, util, used, total]) => ({
    model,
    util: util / 100,
    memUsed: used * 2 ** 20,
    memTotal: total * 2 ** 20,
  }))
export type HostGpu = z.output<typeof nvidiaSmiGpu>

// duckdock.dev's /latest.json, the update check's first source (client/self-update.ts). The site may add
// fields; only version is read.
export const siteLatest = obj({
  version: rule<string>('a version X.Y.Z', (v) => isStr(v) && /^\d+\.\d+\.\d+$/.test(v)),
})

// A claude.ai message's content (hostd/remote.ts): a string, or blocks. A pasted image is taken as session.send takes
// it; any other block (a URL or file image, a tool block, junk) reads as null.
export const claudeAiContent = z.union([
  s,
  list(
    z.union([
      obj({ type: z.literal('text'), text: s }),
      obj({
        type: z.literal('image'),
        source: obj({ type: z.literal('base64'), media_type: z.enum(IMAGE_MIMES), data: s }),
      }),
      z.unknown().transform(() => null),
    ]),
  ),
])
