import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import {
  forkSession,
  getSessionInfo,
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
  type SDKUserMessage,
  type SlashCommand as SdkCommand,
} from '@anthropic-ai/claude-agent-sdk'

import { claudeMcpConfig, claudeMcpjsonUse, claudeProjectMcp } from '../external-plugin-schema.ts'
import {
  claudeAskInput,
  claudeAskWhy,
  claudeChannel,
  claudeSettingsEnv,
  claudeSettingsFile,
  subagentInput,
} from '../external-schema.ts'
import { agentHome, claudeJson, which } from '../hostd/proc.ts'
import { newer } from '../hostd/updates.ts'
import {
  MCP_UNASKED,
  MCP_CALL_SEC,
  type AdapterEvent,
  type AgentOption,
  type AdapterFactory,
  type AdapterImage,
  type AdapterStart,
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
  type AgentChannel,
  type AgentModule,
} from '../protocol.ts'
import { isObj } from '../settings-schema.ts'
import { words } from '../shell-words.ts'
import { readConfig, stdioOf } from './agent-mcp.ts'
import { savedCall, taskCalls } from './claude-agents.ts'
import { mapClaudeMessage, windowOf } from './claude-events.ts'
import { importer } from './claude-import.ts'
import { login } from './claude-login.ts'
import { schemaContent, schemaQuestions } from './questions.ts'
import { claudeAcc } from './turn-usage.ts'
import { usageLimit } from './usage-limit.ts'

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
// Each settings file that parses with schema, in the order given; a file not there, not JSON or not of the schema: none,
// as the CLI reads none either.
function settingsOf<T>(files: string[], schema: { safeParse: (x: unknown) => { data?: T } }): T[] {
  return files.flatMap((f) => {
    try {
      const d = schema.safeParse(JSON.parse(readFileSync(f, 'utf8'))).data
      return d ? [d] : []
    } catch {
      return []
    }
  })
}
// The CLI's default subagent model, as it reads it: CLAUDE_CODE_SUBAGENT_MODEL in the chat's env or in the env of a
// settings file it loads (user, the repo's when trusted, managed: the later wins). FORCE (on): it runs every start
// but a fork, whatever model the start or its type names. ponytail: a model mix the server sets in the CLI is not
// seen here; read it when the SDK reports the effective subagent model.
function subagentDefault(o: Pick<AdapterStart, 'env' | 'cwd' | 'trusted'>) {
  const env: Record<string, unknown> = { ...process.env, ...o.env }
  // Not managed-settings.d, unlike channel: its files are not read here yet.
  for (const s of settingsOf(
    [
      join(configDir({ ...process.env, ...o.env }), 'settings.json'),
      ...(o.trusted ? [join(o.cwd, '.claude/settings.json'), join(o.cwd, '.claude/settings.local.json')] : []),
      MANAGED,
    ],
    claudeSettingsEnv,
  ))
    Object.assign(env, s.env)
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
// its type nor FORCE sets is open: hostd may pick one (spawn.native duckdock), an alias the Agent tool takes
// (AGENT_TRAITS subagentTakes).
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
    open = { open: true, ...(about && { about }) }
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
  inPlan: () => boolean = () => true, // plan mode now, switched in a running session too; not told: as in plan, it asks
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
    // A bypass chat's asks are those of its plan mode, of the human's own ask rules and hooks, and of the CLI's check for
    // a dangerous removal, which is refused unasked below. AskUserQuestion comes here in bypass too (CLI 2.1, despite
    // the SDK's warning that bypass shadows this callback).
    // suppressAlwaysAllowRule: the rule "always" would write grants more than this ask, so none is offered
    // and an "always" answer counts as allow.
    canUseTool: async (tool, toolInput, askOpts): Promise<PermissionResult> => {
      const { suggestions, suppressAlwaysAllowRule, toolUseID, signal, blockedPath, decisionReason } = askOpts
      // duckdock's ticket reads, unasked (not allowedTools: the SDK warns that it shadows this callback), the writes hostd
      // asks the human itself (MCP_HOSTD_ASKS)
      // and a factory role's answer and its step's outcome, a product's decision and revision (its chat asks: plan mode, never bypass; hostd takes it from that chat alone)
      if (
        opts.mcp
        && [
          ...MCP_UNASKED,
          'factory_answer',
          'factory_outcome',
          'factory_plan',
          'factory_decide',
          'factory_revise',
        ].some((t) => tool === `mcp__duckdock__${t}`)
      )
        return { behavior: 'allow', updatedInput: toolInput }
      const id = toolUseID ?? crypto.randomUUID()
      // The CLI adds "Other" itself, so any typed answer goes; a multi-select's answers are comma-separated.
      if (tool === 'AskUserQuestion') {
        // A malformed input throws; before, only a missing questions or options did.
        const qs = claudeAskInput.parse(toolInput).questions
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
      // The CLI's check for a dangerous removal: an rm of a target it cannot resolve or of the working directory, or a
      // command it cannot parse, rm or not. Bypass: the human chose no asks, so the agent rewrites the command (the
      // human, 2026-12-19). matchedAskRule: the human's own rule wants them asked. A hook's ask on such a command comes as
      // the CLI's check alone, so it is refused too.
      if (
        opts.permission === 'bypass'
        && !inPlan()
        && tool === 'Bash'
        && decisionReason
        && !askOpts.matchedAskRule
        && claudeAskWhy.safeParse(askOpts).data?.decisionReasonType === 'safetyCheck'
      )
        return {
          behavior: 'deny',
          message: `Not run, no part of it: Claude Code's safety check stopped this command, and this chat does not ask the human. ${decisionReason}
If it removes nothing, send it again in plain syntax that bash and zsh both read. If it removes files, name each target as a literal absolute path or "\${VAR:?}"/name, with no cd, command substitution or sh -c around the rm. If the target is already a literal path, the path itself is refused: do not send it again. Do not delete the files another way. If you cannot rewrite it, leave the files and tell the human.`,
        }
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
const configDir = (env: Record<string, string | undefined>) => agentHome('claude', env)
export const fork: NonNullable<AdapterFactory['fork']> = async (src, o) => {
  if (configDir({ ...process.env, ...o.env }) !== configDir(process.env))
    throw new Error('claude: a fork under another config dir')
  return { resume: (await forkSession(src.resume, { upToMessageId: src.at })).sessionId }
}

// The chat's own options (claudeOptions), so the request's prefix is the chat's cached one: its tools stay listed (a
// changed tool list would miss the cache), and a hook and canUseTool deny each call, bypass or not. A fork of the
// session, not saved: the chat's transcript stays as it was. No suggestion: it would be a second request. The human's
// settings hooks (SessionStart, UserPromptSubmit, Stop) run for none: hooks are not in the prompt, so the prefix stays.
// It ends after WARM_MS, or with o.signal: a stalled CLI holds no chat's renewals.
const denyAll = { behavior: 'deny', message: 'duckdock: a keep-warm request runs no tool' } as const
const WARM_MS = 2 * 60_000
export const warm: NonNullable<AdapterFactory['warm']> = async (o) => {
  const base = claudeOptions({ ...o, emit: () => {}, beforeTool: async () => {} }, mustExe(o), new Map())
  const abortController = new AbortController(),
    timer = setTimeout(() => abortController.abort(), WARM_MS),
    stop = () => abortController.abort()
  o.signal?.addEventListener('abort', stop, { once: true })
  const q = query({
    prompt: 'Reply with one word: ok.',
    options: {
      ...base,
      abortController,
      settings: { ...(typeof base.settings === 'object' && base.settings), disableAllHooks: true },
      forkSession: true,
      persistSession: false,
      maxTurns: 1,
      promptSuggestions: false,
      includePartialMessages: false,
      canUseTool: async () => denyAll,
      hooks: {
        PreToolUse: [
          {
            hooks: [
              async () => ({
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse' as const,
                  permissionDecision: 'deny' as const,
                  permissionDecisionReason: denyAll.message,
                },
              }),
            ],
          },
        ],
      },
    },
  })
  const acc = claudeAcc()
  let session = ''
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') session = m.session_id
      if (m.type === 'assistant' && !m.parent_tool_use_id) acc.add(m)
      if (m.type !== 'result') continue
      if (m.subtype === 'success' && m.is_error) throw new Error(`claude: ${m.result}`)
      if (m.subtype !== 'success' && m.subtype !== 'error_max_turns') throw new Error(`claude: ${m.errors.join('; ')}`)
      return { session: session || m.session_id, usage: acc.sum() }
    }
    throw new Error('claude exited without an answer')
  } finally {
    clearTimeout(timer)
    o.signal?.removeEventListener('abort', stop)
    q.close()
  }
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
      () => plan,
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

  const home = configDir({ ...process.env, ...opts.env })
  const cost: Parameters<typeof mapClaudeMessage>[1] = {
    total: opts.resume ? (opts.costUsd ?? 0) : 0,
    callOf: taskCalls((task) => (opts.resume && agentSessionId ? savedCall(home, agentSessionId, task) : undefined)),
  }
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

// Its MCP servers: the user's and each project's (local scope) in .claude.json, and each trusted project's .mcp.json
// servers the human approved there (enabledMcpjsonServers, enableAllProjectMcpServers; disabledMcpjsonServers wins).
const mcpServers: NonNullable<AgentModule['mcpServers']> = async (o) => {
  const file = claudeJson(o.env),
    c = await readConfig(file, JSON.parse, claudeMcpConfig)
  const own = await Promise.all(
    o.projects.map(async (p) => {
      const f = join(p, '.mcp.json')
      const uses = [
        c?.projects?.[p],
        ...(await Promise.all(
          ['settings.json', 'settings.local.json'].map((x) =>
            readConfig(join(p, '.claude', x), JSON.parse, claudeMcpjsonUse),
          ),
        )),
      ]
      const all = uses.some((u) => u?.enableAllProjectMcpServers),
        on = new Set(uses.flatMap((u) => u?.enabledMcpjsonServers ?? [])),
        off = new Set(uses.flatMap((u) => u?.disabledMcpjsonServers ?? []))
      const servers = (await readConfig(f, JSON.parse, claudeProjectMcp))?.mcpServers
      return stdioOf(f, servers, (n) => !off.has(n) && (all || on.has(n)))
    }),
  )
  return [
    ...stdioOf(file, c?.mcpServers),
    ...Object.entries(c?.projects ?? {}).flatMap(([p, x]) => stdioOf(p, x.mcpServers)),
    ...own.flat(),
  ]
}

// The release channel that `claude update` and its auto-update follow (autoUpdatesChannel, latest when unset): the user
// settings, then the managed file and its managed-settings.d/*.json in name order; the later wins. hostd runs the update
// from the home dir, so no project's file counts. ponytail: server-managed and MDM policies are not read; read them if
// an organization sets the channel there.
export const channel = (env: Record<string, string | undefined>, managed = MANAGED): AgentChannel => {
  const dir = `${managed.slice(0, -'.json'.length)}.d`
  let drop: string[] = []
  try {
    drop = readdirSync(dir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('.'))
      .sort()
      .map((f) => join(dir, f))
  } catch {} // no drop-in dir
  const last = (files: string[]) =>
    settingsOf(files, claudeChannel)
      .map((s) => s.autoUpdatesChannel)
      .findLast((c) => !!c)
  const m = last([managed, ...drop])
  return m ? { channel: m, managed: true } : { channel: last([join(configDir(env), 'settings.json')]) ?? 'latest' }
}

// The human's channel into the user settings (autoUpdatesChannel): one key set, every other key, their order and the
// file's indent kept. A switch to stable sets minimumVersion to the installed version (pin), never lower than one set
// there: Claude Code would else go back to the older stable one. null: the key goes, if it still is what duckdock wrote
// (was); the human's own value stays. The new text goes beside the real file and a rename puts it in place: a reader never sees half a
// file, and a linked settings.json (a dangling one too) stays a link, its target's mode kept. A file that is not a JSON
// object stays as it is: an error.
// ponytail: a write of Claude Code's own (/config) between the read and the rename is lost; Claude Code takes no lock
// to share. ponytail: the new file is hostd's user's, as Claude Code's own is: one user runs both.
export const setChannel: NonNullable<AgentModule['setChannel']> = (env, c, { was, pin }) => {
  const f = join(configDir(env), 'settings.json')
  let link = false
  try {
    link = lstatSync(f).isSymbolicLink()
  } catch {} // none there yet
  let real = f
  try {
    real = realpathSync(f)
  } catch {
    if (link) real = resolve(dirname(f), readlinkSync(f)) // a dangling link: its target is made
  }
  let text = '',
    mode = 0o600
  try {
    text = readFileSync(real, 'utf8')
    mode = statSync(real).mode & 0o777
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  let json: unknown = {}
  try {
    if (text.trim()) json = JSON.parse(text)
  } catch {
    throw new Error(`${f} is not JSON: Claude Code's channel not set`)
  }
  const r = claudeSettingsFile.safeParse(json)
  if (!r.success) throw new Error(`${f} is not a JSON object: Claude Code's channel not set`)
  const now = r.data.autoUpdatesChannel,
    min = r.data.minimumVersion
  if (c === null ? !was || now !== was : now === c) return false
  const next = {
    ...r.data,
    ...(c && { autoUpdatesChannel: c }),
    ...(c === 'stable' && pin && !(typeof min === 'string' && !newer(pin, min)) && { minimumVersion: pin }),
  }
  if (c === null) delete next.autoUpdatesChannel
  mkdirSync(dirname(real), { recursive: true })
  const tmp = `${real}.duckdock-${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(next, null, /^[ \t]+(?=")/m.exec(text)?.[0] ?? 2)}\n`, { mode })
  try {
    renameSync(tmp, real)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  return true
}

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: claude,
  mcpServers,
  // --mcp-config adds them to the human's own servers
  nativeMcp: (mcp, servers) => ({
    args: ['--mcp-config', JSON.stringify({ mcpServers: { ...servers, duckdock: mcp } })],
  }),
  fork,
  warm,
  listModels,
  listCommands,
  usage: listUsage,
  login,
  importer,
  channel,
  setChannel,
}
