// Claude Code through its SDK: a chat's process, models, usage, sign-in and MCP. claude-events.ts maps its messages.
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import {
  forkSession,
  getSessionInfo,
  query,
  renameSession,
  type AccountInfo,
  type EffortLevel,
  type McpSdkServerConfigWithInstance,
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

import { compactText } from '../agents.ts'
import { words } from '../lib/shell-words.ts'
import { Duration } from '../lib/time.ts'
import { mcpServer } from '../mcp/server.ts'
import { gitDirs } from '../node/git.ts'
import { claudeJson } from '../node/proc.ts'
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
  type ContextPart,
  type ContextUsage,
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
  type AgentMcp,
  type AgentModule,
} from '../protocol.ts'
import { claudeAskInput, claudeAskWhy, claudeSettingsEnv, subagentInput } from '../schema/external/external.ts'
import { claudeMcpConfig, claudeMcpjsonUse, claudeProjectMcp } from '../schema/external/plugin.ts'
import { isObj } from '../schema/settings.ts'
import { readConfig, stdioOf } from './agent-mcp.ts'
import { savedCall, taskCalls, taskFile } from './claude-agents.ts'
import { channel, configDir, MANAGED, setChannel, settingsOf } from './claude-channel.ts'
import { claudeOutdated, mapClaudeMessage, windowOf } from './claude-events.ts'
import { mustExe } from './claude-exe.ts'
import { importer } from './claude-import.ts'
import { login } from './claude-login.ts'
import { claudeRemote } from './claude-remote.ts'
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

// The CLI's own auto-compact threshold and what fills the window, by the rows' ids (a CLI that gives none: no parts).
type Category = SDKControlGetContextUsageResponse['categories'][number]
const PART: Partial<Record<NonNullable<Category['id']>, ContextPart>> = {
  messages: 'chat',
  mcp_tools: 'mcp',
  mcp_instructions: 'mcp',
  system_prompt: 'system',
  system_tools: 'system',
  memory_files: 'memory',
  skills: 'skills',
  custom_agents: 'skills',
}
const PARTS: ContextPart[] = ['chat', 'mcp', 'system', 'memory', 'skills']
export function claudeContext(
  c: Partial<Pick<SDKControlGetContextUsageResponse, 'isAutoCompactEnabled' | 'autoCompactThreshold' | 'categories'>>,
): Pick<ContextUsage, 'compactAt' | 'parts'> {
  const parts = PARTS.map((id) => ({
    id,
    tokens: (c.categories ?? []).reduce(
      (n, x) => n + (x.kind === 'used' && x.id && PART[x.id] === id ? x.tokens : 0),
      0,
    ),
  })).filter((x) => x.tokens)
  return {
    ...(c.isAutoCompactEnabled && c.autoCompactThreshold && { compactAt: c.autoCompactThreshold }),
    ...(parts.length && { parts }),
  }
}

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
const listModels: ListModels = (o) =>
  idle(o, async (q) => {
    const [ms, init] = await Promise.all([q.supportedModels(), q.initializationResult()])
    return { models: claudeModels(ms), options: claudeAgentOptions(init) }
  })
const listCommands: ListCommands = (o) => idle(o, async (q) => claudeCommands(await q.supportedCommands()))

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
const listUsage: ListUsage = (o) =>
  idle({ ...o, untrusted: true }, async (q) => {
    const a = await q.accountInfo()
    const u = await q
      .usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
      .catch(() => null)
    return claudeUsage(a, u)
  })

// skips: the CLI started in bypass. Only such a one takes the mode later: another chat's stays in default, and canUseTool
// allows its asks. So claude.ai (Remote Control) can never put a chat that started in ask into bypass.
const workMode = (p: PermissionMode, skips = true): SdkPermissionMode =>
  p === 'bypass' && skips ? 'bypassPermissions' : 'default'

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

// The PreToolUse hook's no to a call.
const refusal = (why: string) => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse' as const,
    permissionDecision: 'deny' as const,
    permissionDecisionReason: why,
  },
})
const SHELL_TOOLS = ['Bash', 'PowerShell', 'Monitor'] // those that run a command (AdapterStart.noShell)
// claude's tools that start its own subagents (Task: the Agent tool's older name).
const SUBAGENT_TOOLS = new Set(['Agent', 'Task', 'Workflow'])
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
type McpWire = { send: (m: object) => Promise<void>; onmessage?: (m: unknown) => void; onclose?: () => void }
// A server of duckdock's inside hostd: as a process each would cost every chat 35 MB. The SDK's type asks for the MCP
// SDK's whole class, but it calls connect alone.
const inProcess = (name: string, { args, env }: NonNullable<AdapterStart['mcp']>): McpSdkServerConfigWithInstance => ({
  type: 'sdk',
  name,
  instance: {
    async connect(t: McpWire) {
      const server = mcpServer(args, env, (m) => void t.send({ jsonrpc: '2.0', ...m }).catch(() => {}))
      t.onmessage = (m) => void server.take(m)
      t.onclose = server.close
    },
  } as unknown as McpSdkServerConfigWithInstance['instance'],
})

// The commands of the human's own stdio servers that the chat's relayed ones (AdapterStart.servers) stand for. claude
// starts its own of a name and drops the one given beside it, so each chat had a process of its own. Denied by command: a
// name would deny the relayed one too. A command that a server of another name runs as well stays: denied, both would go.
type Start = AdapterStart & { twins?: [string, ...string[]][] }
async function withTwins<T extends AdapterStart>(o: T): Promise<T & Start> {
  const { servers } = o
  if (!servers) return o
  const c = await readConfig(claudeJson({ ...process.env, ...o.env }), JSON.parse, claudeMcpConfig),
    git = gitDirs(o.cwd)?.common
  const own = [
    c?.mcpServers,
    // its local scope: a worktree has its repo's
    ...[...new Set([o.cwd, ...(git ? [dirname(git)] : [])])].map((p) => c?.projects?.[p]?.mcpServers),
    // approved or not: claude asks nobody here, and runs them
    o.trusted ? (await readConfig(join(o.cwd, '.mcp.json'), JSON.parse, claudeProjectMcp))?.mcpServers : null,
  ].flatMap((x) => stdioOf('', x))
  const argv = (x: AgentMcp): [string, ...string[]] => [x.command, ...(x.args ?? [])],
    relayed = (x: AgentMcp) => Object.hasOwn(servers, x.name),
    kept = new Set(own.filter((x) => !relayed(x)).map((x) => JSON.stringify(argv(x))))
  return {
    ...o,
    twins: own
      .filter(relayed)
      .map(argv)
      .filter((x) => !kept.has(JSON.stringify(x))),
  }
}

// query()'s options for an agent session. pending: approval resolvers by id, which approve() answers; asked: question
// resolvers by id, which answer() answers (null: declined, as an abort). deny: takes a "never" answer's deny rules
// (a deny result carries no updatedPermissions; the adapter adds them to the session's flag settings).
export function claudeOptions(
  opts: Start,
  exe: string,
  pending: Map<string, (d: ApprovalDecision, message?: string, stop?: boolean) => void>,
  asked = new Map<string, (a: string[][] | null) => void>(),
  deny: (rules: string[]) => void = () => {},
  sdk?: SubagentSdk, // the session's query: its agent types and its models
  inPlan: () => boolean = () => true, // plan mode now, switched in a running session too; not told: as in plan, it asks
  // Remote Control (claude-remote.ts): an ask the CLI withdrew, a mode an "always" grants, a mode only claude.ai set
  remote: {
    withdrawn(id: string, plan: boolean): void
    grant(mode: string): void
    foreign(mode?: string): boolean
  } = {
    withdrawn: (id) => opts.emit({ type: 'ask_closed', id }),
    grant: () => {},
    foreign: () => false,
  },
): Options {
  // "never" answers: the same tool and input again, and, for a directory grant, any later ask for a path under one
  // are refused unasked (the CLI has no deny for directories).
  const neverDirs: string[] = [],
    never = new Set<string>(),
    skips = opts.permission === 'bypass'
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
          if (a) (a(null), remote.withdrawn(id, false))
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
    env: {
      CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'true',
      ...process.env,
      ...opts.env,
      ...(opts.heavy && { CLAUDE_ENV_FILE: opts.heavy.envFile }), // read before each command of its shell
    },
    model: opts.model,
    effort: opts.effort as EffortLevel | undefined, // validated by the CLI
    ...(opts.options?.agent && { agent: opts.options.agent }),
    ...((opts.fast || opts.options?.outputStyle || opts.compactAt || opts.noShell || opts.twins?.length) && {
      settings: {
        ...(opts.noShell && { disableSkillShellExecution: true }),
        ...(opts.fast && { fastMode: true }),
        ...(opts.options?.outputStyle && { outputStyle: opts.options.outputStyle }),
        ...(opts.compactAt && { autoCompactWindow: opts.compactAt }),
        ...(opts.twins?.length && { deniedMcpServers: opts.twins.map((serverCommand) => ({ serverCommand })) }),
      },
    }),
    // An untrusted repo's own settings carry hooks and allow rules: only the user's (as agent.models' listing).
    settingSources: opts.trusted ? ['user', 'project', 'local'] : ['user'],
    // duckdock's MCP server beside the user's own (theirs still load); its writes go through canUseTool.
    ...(opts.mcp && {
      mcpServers: {
        ...Object.fromEntries(Object.entries(opts.servers ?? {}).map(([n, x]) => [n, inProcess(n, x)])),
        // claude's own default outlasts session_wait (AGENT_TRAITS longMcp): a timeout only over an MCP_TOOL_TIMEOUT
        // in the chat's env that is shorter
        duckdock: {
          ...inProcess('duckdock', opts.mcp),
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
    ...((opts.disallowedTools || opts.noShell) && {
      disallowedTools: [...(opts.disallowedTools ?? []), ...(opts.noShell ? SHELL_TOOLS : [])],
    }),
    // a read-only chat: duckdock's MCP server alone, as the user's could write; without a shell: as they could run commands
    ...((opts.readOnly || opts.noShell) && { strictMcpConfig: true }),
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
      if (opts.mcp && MCP_UNASKED.some((t) => tool === `mcp__duckdock__${t}`))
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
      const why = claudeAskWhy.safeParse(askOpts).data?.decisionReasonType,
        unasked = opts.permission === 'bypass' && !inPlan() && !askOpts.matchedAskRule
      if (unasked && tool === 'Bash' && decisionReason && why === 'safetyCheck')
        return {
          behavior: 'deny',
          message: `Not run, no part of it: Claude Code's safety check stopped this command, and this chat does not ask the human. ${decisionReason}
If it removes nothing, send it again in plain syntax that bash and zsh both read. If it removes files, name each target as a literal absolute path or "\${VAR:?}"/name, with no cd, command substitution or sh -c around the rm. If the target is already a literal path, the path itself is refused: do not send it again. Do not delete the files another way. If you cannot rewrite it, leave the files and tell the human.`,
        }
      if (unasked && !skips && !exit && why !== 'hook') return { behavior: 'allow', updatedInput: toolInput }
      const grant = suppressAlwaysAllowRule || exit ? undefined : suggestions?.length ? suggestions : undefined
      const always = grant && alwaysOf(grant)
      const decision = new Promise<{ d: ApprovalDecision; m?: string; stop?: boolean }>((r) => {
        pending.set(id, (d, m, stop) => r({ d, m, stop }))
        signal.addEventListener(
          'abort',
          () => {
            if (pending.delete(id)) remote.withdrawn(id, exit)
            r({ d: 'deny' })
          },
          { once: true },
        )
      })
      // reason: why the CLI asks (a bypass chat asks rarely), shown as codex's input.reason, unless the tool has its own;
      // the tool gets toolInput alone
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
          updatedPermissions: [{ type: 'setMode', mode: workMode(opts.permission, skips), destination: 'session' }],
        }
      if (d === 'always') for (const u of grant ?? []) if (u.type === 'setMode') remote.grant(u.mode)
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
              // A wider mode set on claude.ai goes back at once (claude-remote.ts); a call that comes before that waits
              // for its next try. A subagent's mode is its own type's.
              if (h.hook_event_name === 'PreToolUse' && !h.agent_id && remote.foreign(h.permission_mode))
                return refusal(
                  "Not run: claude.ai changed this chat's permission mode, and duckdock set it back. Send the same call again.",
                )
              await opts.beforeTool()
              const why =
                h.hook_event_name === 'PreToolUse'
                  ? opts.denied?.check({ id: h.tool_use_id, tool: h.tool_name, input: h.tool_input })
                  : undefined
              if (why) return refusal(why)
              // A subagent start, while hostd checks them (AdapterStart.subagent).
              const sub = opts.subagent,
                at = h.hook_event_name === 'PreToolUse' && SUBAGENT_TOOLS.has(h.tool_name) ? h : undefined
              if (!sub || !at) return { continue: true }
              // fails open, as codex's hook: a check that throws lets the start run as the agent chose
              const r = await subagentOf(at.tool_name, at.tool_input, at.tool_use_id, opts, sdk)
                .then(sub.check)
                .catch((): SubagentAnswer => ({}))
              if (r.deny) return refusal(r.deny)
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
const fork: NonNullable<AdapterFactory['fork']> = async (src, o) => {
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
const WARM_MS = 2 * Duration.Minute
const warm: NonNullable<AdapterFactory['warm']> = async (o) => {
  const base = claudeOptions(
    await withTwins({ ...o, emit: () => {}, beforeTool: async () => {} }),
    mustExe(o),
    new Map(),
  )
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

export const claude: AdapterFactory = async (from) => {
  const opts = await withTwins({ ...from }), // configure changes its permission
    skips = opts.permission === 'bypass',
    work = () => workMode(opts.permission, skips)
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

  const remote = claudeRemote({
    q: () => q,
    emit: (e) => void (closed || opts.emit(e)),
    work,
    inPlan: () => plan,
    planDone: () => {
      if (!plan) return
      plan = false
      opts.emit({ type: 'plan', on: false })
    },
    idleSaid: () => {
      if (!cost.inTurn) cost.stopped = false // as send
    },
    model: opts.model,
  })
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
      {
        withdrawn: (id, exit) => remote.withdrawn(id, exit, !!cost.stopped),
        grant: remote.grant,
        foreign: remote.foreign,
      },
    ),
  })
  // The CLI runs its auto classifier in a plan entered from default, none in one entered from bypass (every write
  // tool asks): a bypass chat steps through default. Plan mode's exit returns to bypass (canUseTool's setMode).
  const enterPlan = async () => {
    if (skips) await q.setPermissionMode('default')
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
    asked: opts.model, // a refusal can come before the init
    callOf: taskCalls((task) => (opts.resume && agentSessionId ? savedCall(home, agentSessionId, task) : undefined)),
    outFile: (session, task) => taskFile({ ...process.env, ...opts.env }, session, task),
  }
  // The CLI names the session in its transcript (an ai-title from the first prompt, a custom-title from /rename), not
  // on the stream: read at the agent's messages until it has one, then at each turn's end. A resumed session's name is
  // told too: a hostd restart in the first turn may have come before it was. A forked one's is not: the SDK made it from
  // the source's ("… (fork)"), and the chat has its own.
  let named =
    opts.resume && opts.forked
      ? getSessionInfo(opts.resume).then(
          (i) => i?.customTitle,
          () => undefined,
        )
      : Promise.resolve(undefined as string | undefined)
  const title = (id: string, ended: boolean) => {
    named = named.then(async (was) => {
      if (was && !ended) return was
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
          && !m.errors.some(claudeOutdated)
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
        const setBack = remote.read(m)
        if (
          !setBack
          && m.type === 'system'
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
          // The CLI's threshold and parts: answered from local state ("summary"), no model call.
          if (e.type === 'context')
            void q.getContextUsage({ detail: 'summary' }).then(
              (c) => opts.emit({ ...e, ...claudeContext(c) }),
              () => opts.emit(e),
            )
          else opts.emit(e)
        }
        // A query's first turn has no result to size the window yet: the CLI says it, once. With compactAt it says that
        // size, not the model's window: the turn's result sizes it.
        if (
          m.type === 'assistant'
          && !m.parent_tool_use_id
          && cost.window === undefined
          && !sizing
          && !opts.compactAt
        ) {
          sizing = true
          void q.getContextUsage({ detail: 'summary' }).then(
            (c) => {
              cost.window ??= c.rawMaxTokens
              opts.emit({
                type: 'context',
                used: (cost.sent = cost.used ?? c.totalTokens),
                window: cost.window,
                ...claudeContext(c),
              })
            },
            () => {},
          )
        }
        // A compaction without post_tokens: the CLI's own estimate of what's left.
        const window = cost.window
        if (unsized && window)
          void q.getContextUsage({ detail: 'summary' }).then(
            (c) => opts.emit({ type: 'context', used: c.totalTokens, window, ...claudeContext(c) }),
            () => {},
          )
        if (agentSessionId && (m.type === 'result' || (m.type === 'assistant' && !m.parent_tool_use_id)))
          title(agentSessionId, m.type === 'result')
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
    compact(note) {
      queue.push({ content: compactText(note) })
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
      remote.model(c.model)
      await q.setModel(c.model)
      cost.asked = c.model // none: the default, which the next init names
      await q.applyFlagSettings({
        effortLevel: (c.effort as EffortLevel | undefined) ?? null,
        fastMode: c.fast ? true : null,
      })
      // Last: a refused model leaves the permission as the chat shows it. Set before the CLI reports the mode, or
      // Remote Control takes it for claude.ai's.
      const was = opts.permission,
        from = work()
      opts.permission = c.permission ?? was
      try {
        if (c.plan ? !plan : plan || from !== work()) await (c.plan ? enterPlan() : q.setPermissionMode(work()))
      } catch (e) {
        opts.permission = was
        throw e
      }
      plan = !!c.plan
      // agent and outputStyle are start options only.
      const old = opts.options ?? {},
        now = c.options ?? {}
      if (['agent', 'outputStyle'].some((k) => old[k] !== now[k])) return 'restart'
    },
    async remoteOn(o) {
      const r = await remote.link(o)
      heard = cost.remote = true // the CLI runs, with its session: a later exit is no failed resume
      return r
    },
    async remoteOff() {
      cost.remote = false
      await remote.unlink()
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
