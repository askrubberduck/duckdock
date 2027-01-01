// Codex through its app-server: a chat's process, models, usage and policy. codex-app-server.ts holds the connection,
// codex-events.ts maps its notifications, codex-approvals.ts its requests.
import os from 'node:os'
import { join } from 'node:path'

import { ttlCache } from '../lib/cache.ts'
import { longContext } from '../lib/prices.ts'
import { shownCommand } from '../lib/shell-words.ts'
import { agentHome, quiet } from '../node/proc.ts'
import { UA } from '../node/versions.ts'
import {
  bareToolName,
  MCP_HOSTD_ASKS,
  type Adapter,
  type AdapterFactory,
  type AdapterStart,
  type AdapterImage,
  type AgentUsage,
  type ApprovalDecision,
  type BgTask,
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
  type AgentImport,
  type Found,
  type Step,
} from '../protocol.ts'
import {
  codexResult as CX,
  codexModelNeeds,
  type CodexAccount,
  type CodexItem,
  type CodexModel,
  type CodexNotification,
  type CodexRateLimits,
  type CodexRequest,
  type CodexThread,
  type CodexUsage,
} from '../schema/external/codex.ts'
import { codexConfigMcp } from '../schema/external/plugin.ts'
import { parse } from '../schema/settings.ts'
import { readConfig, stdioOf } from './agent-mcp.ts'
import { appServer, connect, noteOf } from './codex-app-server.ts'
import { approvalOfRequest, decisionReply, neverKey, requestOf } from './codex-approvals.ts'
import { codexConfig } from './codex-config.ts'
import { codexFailure, codexTurnTokens, mapCodexNotification, mapNote, pathName, rateLimitsOf } from './codex-events.ts'
import { isStep } from './import.ts'
import { schemaContent, schemaQuestions } from './questions.ts'
import { RpcReplyError } from './rpc.ts'
import { SUGGEST, suggestionOf } from './suggest.ts'
import { addTokens, zeroTokens } from './turn-usage.ts'
import { limitReset } from './usage-limit.ts'

// The MCP servers codex would start in cwd, by name, but duckdock's own; fails when it cannot tell, or a name would not
// make a dotted key. only: these of them, and one that makes no key is left out (it starts).
async function userServers(call: (method: string, params: unknown) => Promise<unknown>, cwd: string, only?: string[]) {
  const r = parse(CX.config, await call('config/read', { cwd }), 'codex config/read')
  const names = Object.keys(r.config.mcp_servers ?? {}).filter((n) => n !== 'duckdock')
  const key = (n: string) => /^[\w-]+$/.test(n)
  if (only) return names.filter((n) => key(n) && only.includes(n))
  const bad = names.find((n) => !key(n))
  if (bad) throw new Error(`codex MCP server name ${JSON.stringify(bad)} cannot be turned off for a read-only chat`)
  return names
}

// The PreToolUse hook that asks hostd about a sub-agent start (AdapterStart.subagent.hook), or about each call (all:
// AdapterStart.denied). codex names the tool collaborationspawn_agent, and a matcher must match the whole name: a
// substring one never fires (checked live, 0.173).
type Hook = { command: string; all: boolean }
const hooksOf = ({ command, all }: Hook) => ({
  PreToolUse: [{ matcher: all ? '.*' : '^(collaboration)?spawn_agent$', hooks: [{ type: 'command', command }] }],
})
const hookKey = (pid: number, h: Hook) => `${pid}\0${h.all}\0${h.command}`
const flagHook = (r: unknown) =>
  parse(CX.hooks, r, 'codex hooks/list')
    .data.flatMap((e) => e.hooks)
    .find((h) => h.source === 'sessionFlags' && h.eventName === 'preToolUse')
// codex runs a hook of thread/start's config only once it is trusted: hooks.state names its key and hash, both codex's
// own, so the human's config stays as it is. An ephemeral thread with the hook (the human's MCP servers off) learns
// them from hooks/list, then goes. Once per app-server process and command: a reused pid fails the check after the
// start, and is learnt again.
const hookTrusts = ttlCache<Promise<{ key: string; hash: string }>>(Infinity, 100)
const hookTrust = (call: (method: string, params: unknown) => Promise<unknown>, pid: number, hook: Hook, cwd: string) =>
  hookTrusts.once(hookKey(pid, hook), false, async () => {
    const off = await userServers(call, cwd).catch(() => [])
    const config = {
      hooks: hooksOf(hook),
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

// GPT-6.2-Sol and GPT-6.1 Terra → Sol 6.2 and Terra 6.1, as Claude lists Opus 5.5. A name of another shape stays.
const codexName = (display: string) => {
  const m = /^GPT-(\d+(?:\.\d+)*)[- ](.+)$/.exec(display)
  return m ? `${m[2]} ${m[1]}` : display
}
const codexModels = (ms: CodexModel[]): ModelInfo[] =>
  ms.map((m) => ({
    id: m.model,
    name: codexName(m.displayName),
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

export function codexUsage(a: CodexAccount, r: { rateLimits: CodexRateLimits } | null): Omit<AgentUsage, 'fetchedAt'> {
  const x = a.account
  if (!x) return { windows: [], error: 'not signed in' }
  const limits = r ? rateLimitsOf(r.rateLimits) : { windows: [] }
  if (x.type !== 'chatgpt') return { account: { kind: x.type === 'apiKey' ? 'apiKey' : 'other' }, ...limits }
  return {
    account: { kind: 'subscription', ...(x.planType && { plan: x.planType }), ...(x.email && { email: x.email }) },
    ...limits,
  }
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
const login: AgentLogin = async (o, how) => {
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
const loginPolicy: ReadLoginPolicy = (o) => withAppServer(o, async (call) => codexPolicy(await call('config/read', {})))

// account/read only reads the stored login; it never logs in (account/login/start would replace it).
// A chat on the human's key has no plan limits: its account is the key.
export const listUsage: ListUsage = (o) =>
  o.env?.CODEX_API_KEY
    ? Promise.resolve({ account: { kind: 'apiKey' }, windows: [] })
    : withAppServer(o, async (call) => {
        const a = parse(CX.account, await call('account/read', {}), 'codex account/read')
        // Another account's provider may answer too (a gateway's spend); an API key's is refused (codex 0.177).
        const r = call('account/rateLimits/read', undefined).then((x) =>
          parse(CX.rateLimits, x, 'codex account/rateLimits/read'),
        )
        return codexUsage(a, a.account?.type === 'chatgpt' ? await r : await r.catch(() => null))
      })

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

// The policies of a thread. Each takes them in its own shape: thread/start a sandbox's name, turn/start its policy.
const policies = (o: Pick<AdapterStart, 'permission' | 'readOnly'>) => ({
  approvalPolicy: o.permission === 'bypass' || o.readOnly ? ('never' as const) : ('untrusted' as const),
  sandbox: o.readOnly
    ? ('read-only' as const)
    : o.permission === 'bypass'
      ? ('danger-full-access' as const)
      : ('workspace-write' as const),
})
// A sandbox's name as turn/start's policy. thread/start fills workspace-write from the human's config, turn/start does not.
async function sandboxPolicy(name: ReturnType<typeof policies>['sandbox'], config: () => Promise<unknown>) {
  if (name === 'read-only') return { type: 'readOnly' }
  if (name === 'danger-full-access') return { type: 'dangerFullAccess' }
  const w = parse(CX.config, await config(), 'codex config/read').config.sandbox_workspace_write
  return {
    type: 'workspaceWrite',
    writableRoots: w?.writable_roots ?? [],
    networkAccess: !!w?.network_access,
    excludeTmpdirEnvVar: !!w?.exclude_tmpdir_env_var,
    excludeSlashTmp: !!w?.exclude_slash_tmp,
  }
}

export const codex: AdapterFactory = async (from) => {
  const opts = { ...from } // configure changes its permission
  let applied = opts.permission // the thread's: a turn/start brings it to opts.permission, a review/start cannot
  let stopped = false
  let threadId = ''
  let turn: Promise<string> | null = null // resolves to the active turn id
  let steered: Promise<unknown> = Promise.resolve() // the last steer's turn/steer, once it is called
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
    // a write hostd asks the human itself: asked once, there
    else if (opts.permission === 'ask' && !MCP_HOSTD_ASKS.some((t) => t === bareToolName(a.tool))) {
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
  // The next-message suggestion (opts.suggest): one thread/sample after a completed turn, on an ephemeral fork that keeps
  // the thread's model and prompt cache. A turn that starts meanwhile cancels it. Its tokens go on the next turn's
  // usage, on the model it ran (the turn's, if the thread's is not known yet). ponytail: a cancelled sample's tokens, and
  // those of a chat stopped before its next turn, are lost.
  let sampling: number | null = null // the running sample's request id
  let sampled = new Map<string, TokenCounts>()
  const unsample = () => {
    if (sampling === null) return
    void call('thread/sample/cancel', { requestId: sampling }).catch(() => {})
    sampling = null
  }
  function suggest(turnId: string) {
    const m = model
    let id = 0
    call(
      'thread/sample',
      { threadId, expectedTurnId: turnId, prompt: SUGGEST, stream: false, effort: 'low' },
      (x) => (sampling = id = x),
    ).then(
      (r) => {
        const x = parse(CX.sample, r, 'codex thread/sample')
        const cached = x.cachedInputTokens ?? 0
        const req = { in: (x.inputTokens ?? 0) - cached, out: x.outputTokens ?? 0, cacheRead: cached, cacheWrite: 0 }
        sampled.set(m ?? '', addTokens(sampled.get(m ?? '') ?? zeroTokens(), req))
        if (sampling !== id) return // a turn began
        sampling = null
        const text = suggestionOf(x.text)
        if (text) opts.emit({ type: 'suggestion', text })
      },
      () => void (sampling === id && (sampling = null)),
    )
  }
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
      tokens?: number // its thread's total as last sent, by the thousand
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
    // its tokens, by the thousand: each report is stored and sent to every client
    if (n.method === 'thread/tokenUsage/updated') {
      const all = n.params.tokenUsage.total.totalTokens
      if (Math.floor(all / 1000) === sub.tokens) return
      sub.tokens = Math.floor(all / 1000)
      return opts.emit({ type: 'progress', text: '', tokens: all, parent: sub.call })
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
  // the turn's terminal error, a refusal (codexFailure): said at the turn's end, unless the end says it too
  let refused: ReturnType<typeof codexFailure> | undefined
  // The MCP servers by name, as their starts and restarts said: each change goes out whole (AdapterEvent mcp).
  const mcps = new Map<string, McpServer>()
  const mcpSet = (x: McpServer) => {
    const was = mcps.get(x.name)
    if (was?.state === x.state && was.error === x.error) return
    mcps.set(x.name, x)
    opts.emit({ type: 'mcp', servers: [...mcps.values()] })
  }
  function onNotification(n: CodexNotification) {
    // The turn to suggest after: plan mode, a read-only chat and a turn that did not complete get no suggestion.
    const suggests =
      n.method === 'turn/completed'
      && n.params.turn.status === 'completed'
      && !plan
      && !planned
      && !opts.readOnly
      && opts.suggest?.()
        ? n.params.turn.id
        : undefined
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
      unsample()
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
      if (sampled.size) {
        usage ??= []
        for (const [x, t] of sampled) {
          const k = x || m
          if (!k) continue
          const i = usage.findIndex((u) => u.model === k) // one row a model (usage.ts's conflict key)
          if (i < 0) usage.push({ model: k, tokens: t })
          else usage[i] = { ...usage[i]!, tokens: addTokens(usage[i]!.tokens, t) }
        }
        sampled = new Map()
      }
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
    if (method === 'error' && !params.willRetry) {
      const x = codexFailure(params.error.message, {}, params.error.codexErrorInfo)
      if (x.type === 'error' && x.outdated) refused = x
    }
    let out = mapNote(n, started, method === 'turn/completed' ? limitReset(limitWindows) : undefined)
    if (method === 'turn/completed' && refused) {
      if (!params.turn.error?.message) out = out.filter((e) => e.type !== 'error') // the end names no cause
      if (!out.some((e) => e.type === 'error' && e.outdated)) out.unshift(refused)
      refused = undefined
    }
    for (const e of out) {
      if (e.type === 'error' && e.outdated) retire()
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
    // the main thread's turn (another's returned above), none begun since: a queued send's starts as it ends
    if (suggests && !turn) suggest(suggests)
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
  const { call, leave, exited, retire, p } = await server.catch((e) => {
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
    // Without a trusted hook a chat outside a sandbox still starts: its calls then run outside the human's rules and bounds (said below).
    const command = opts.denied?.hook ?? opts.subagent?.hook,
      hook = command !== undefined && { command, all: !!opts.denied }
    const trust = hook && (await hookTrust(call, p.pid, hook, opts.cwd).catch(() => undefined))
    const off = opts.mcpOff?.filter((n) => !Object.hasOwn(opts.servers ?? {}, n)) // a relayed one is in its place already
    const config = codexConfig(
      opts,
      opts.readOnly || opts.noShell
        ? await userServers(call, opts.cwd)
        : off?.length
          ? await userServers(call, opts.cwd, off).catch(() => [])
          : [],
    )
    const settings = {
      model: opts.model ?? null,
      ...(tier && { serviceTier: tier }),
      developerInstructions: opts.instructions ?? null,
      config:
        hook && trust
          ? { ...config, hooks: { ...hooksOf(hook), state: { [trust.key]: { trusted_hash: trust.hash } } } }
          : config,
      ...policies(opts),
      // Without it the thread takes the reviewer of the human's config, and codex may answer in place of duckdock.
      approvalsReviewer: 'user',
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
      hook
      && !(
        trust
        && (await call('hooks/list', { threadId }).then(
          (x) => flagHook(x)?.trustStatus === 'trusted',
          () => false,
        ))
      )
    ) {
      hookTrusts.delete(hookKey(p.pid, hook))
      // nothing else keeps its edits out of a git folder
      if (opts.noShell) throw new Error('duckdock could not set its hook in codex. A chat in a sandbox needs it.')
      // a notice, not an error: the chat works on, and an error would hold its queue
      opts.emit({
        type: 'notice',
        kind: 'warning',
        text: hook.all
          ? 'duckdock could not set its hook in codex. Your deny rules do not hold for the calls that codex does not ask about.'
          : 'duckdock could not set its subagent hook in codex. Subagents of this chat run outside your bounds.',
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
    unsample()
    turn = opts
      .beforeTool()
      .then(run)
      .then((r) => parse(CX.turn, r, 'codex turn').turn.id)
    turn.catch((e) => {
      undo()
      turn = null
      proposal = undefined
      const failed = codexFailure(e.message, {
        resetAt: limitReset(limitWindows),
        ...(e instanceof RpcReplyError && { retry: true, confirmed: e.code === 429 }),
      })
      if (failed.type === 'error' && failed.outdated) retire()
      opts.emit(failed)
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
        const was = planned,
          had = applied
        planned = plan
        applied = opts.permission
        const { approvalPolicy, sandbox } = policies(opts)
        const moved = had !== applied
        const policy = async () =>
          moved && {
            approvalPolicy,
            sandboxPolicy: await sandboxPolicy(sandbox, () => call('config/read', { cwd: opts.cwd })),
          }
        return begin(
          async () =>
            call('turn/start', { threadId, input: await input(text, images), ...o, ...mode, ...(await policy()) }),
          () => {
            next ??= o // not applied: the next turn tries again
            planned = was
            applied = had
            sent = undefined
          },
        )
      }
      // The turn never started: its failure is reported (begin); the text is not sent as a turn of its own. Steers are
      // called in the order sent: one whose input takes longer (a /skill's list) lets no later one pass it.
      const into = turn
      const ready = Promise.all([into, input(text, images), steered])
      const steer = ready.then(([expectedTurnId, inp]) =>
        call('turn/steer', { threadId, input: inp, expectedTurnId }).then(
          () => {},
          // The turn finished between our check and the steer: sent again, it starts a new one or steers the one an
          // earlier steer started meanwhile. Only the same turn's refusal fails.
          (e): Promise<void> | void => (turn === into ? (fail(e), Promise.reject(e)) : adapter.send(text, images)),
        ),
      )
      steered = ready.catch(() => {})
      return quiet(steer)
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
    async configure(c: Parameters<NonNullable<Adapter['configure']>>[0]) {
      next = nextTurn(await allModels(call), c)
      plan = !!c.plan
      if (c.permission) opts.permission = c.permission // the running turn's asks too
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
      unsample()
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
const importer: AgentImport = {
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

// Its MCP servers: config.toml's [mcp_servers.*] (codex has no project scope of its own).
const mcpServers: NonNullable<AgentModule['mcpServers']> = async (o) => {
  const f = join(agentHome('codex', o.env), 'config.toml')
  return stdioOf(f, (await readConfig(f, Bun.TOML.parse, codexConfigMcp))?.mcp_servers)
}

// A value as TOML inline: JSON's strings, numbers and booleans read as TOML's.
const toml = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(toml).join(', ')}]`
    : v && typeof v === 'object'
      ? `{ ${Object.entries(v)
          .map(([k, x]) => `${JSON.stringify(k)} = ${toml(x)}`)
          .join(', ')} }`
      : JSON.stringify(v)

// codex's own list of its models. Its refusal names no version.
const MODELS = 'https://raw.githubusercontent.com/openai/codex/main/codex-rs/models-manager/models.json'
async function needs(get: typeof fetch) {
  const r = await get(MODELS, { headers: UA, signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw new Error(`models: HTTP ${r.status}`)
  const { models } = parse(codexModelNeeds, await r.json(), 'codex models')
  return Object.fromEntries(
    models.flatMap((m) => (m.minimal_client_version ? [[m.slug, m.minimal_client_version]] : [])),
  )
}

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: codex,
  mcpServers,
  // the chat's config keys, each a -c
  nativeMcp: (mcp, servers) => ({
    args: Object.entries(codexConfig({ mcp, servers }) ?? {}).flatMap(([k, v]) => ['-c', `${k}=${toml(v)}`]),
  }),
  fork,
  listModels,
  listCommands,
  usage: listUsage,
  login,
  loginPolicy,
  importer,
  needs,
}
