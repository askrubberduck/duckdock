// Grok over ACP (acp.ts): its models, usage and own notifications.
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { agentHome } from '../node/proc.ts'
import type {
  AdapterFactory,
  AdapterStart,
  AgentModule,
  AgentUsage,
  ListModels,
  ListUsage,
  ModelInfo,
  UsageWindow,
  AgentImport,
} from '../protocol.ts'
import {
  acpPeek,
  grokResult,
  type AcpPromptResult,
  type GrokBilling,
  type GrokInitialize,
} from '../schema/external/acp.ts'
import { parse } from '../schema/settings.ts'
import {
  acpAdapter,
  acpPrompt,
  outputOf,
  type AcpAsk,
  type AcpNamedTool,
  type AcpState,
  type AcpTool,
  type AcpToolCall,
} from './acp.ts'
import { rpcLines } from './rpc.ts'
import { grokUsage } from './turn-usage.ts'
import { limitReset } from './usage-limit.ts'

// xAI's Grok Build CLI (grok) over ACP (`grok agent stdio`, adapters/acp.ts): its tool names, its plan approval and
// questions (requests beyond ACP), its usage and the project prompt in session/new's _meta.

// --no-leader: its own process per chat, whatever the human's config says.
// denied: AdapterStart.denied's lines. grok runs a command that it holds for safe (touch) without a question, in each mode.
const argv = (binary?: string, denied: string[] = []) => [
  binary ?? 'grok',
  ...denied.filter((l) => !/[*?()\\]/.test(l)).flatMap((l) => ['--deny', `Bash(${l})`, '--deny', `Bash(${l} *)`]),
  ...['agent', '--no-leader', 'stdio'],
]

// An ask chat's asks go to the human. grok also reads ~/.claude/settings.json, and its defaultMode auto there has a model
// of grok's own allow calls unasked; _meta, its CLI flags and GROK_CONFIG undo none of it (tried, 1.0.97). The marker says
// those settings were imported, so grok reads none of them, their deny rules included. It is grok's own test switch: a
// version without it edits unasked again, which the edit guard stops. GROK_AUTO_PERMISSION_MODE: auto mode by its own config.
const ASK_ENV = { _GROK_CLAUDE_MARKER_OVERRIDE: '1', GROK_AUTO_PERMISSION_MODE: 'false' }

// Its tools by the names the clients and hostd know. An MCP tool is <server>__<tool>: a server of ours goes out as
// claude's mcp__<server>__<tool>; another server's keeps grok's name.
const TOOLS: Record<string, string> = {
  run_terminal_command: 'Bash',
  search_replace: 'Edit',
  hashline_edit: 'Edit',
  hashline_read: 'read_file',
  hashline_grep: 'grep',
  web_fetch: 'WebFetch',
  todo_write: 'TodoWrite',
  spawn_subagent: 'Task',
}
function toolOutput(c: Omit<AcpToolCall, 'sessionUpdate'>) {
  const r = grokResult.output.safeParse(c.rawOutput).data,
    out = r?.output?.OkayOutput
  return r?.Content?.content ?? (typeof out === 'string' ? out : out === undefined ? undefined : JSON.stringify(out))
}
function grokTool(c: Omit<AcpToolCall, 'sessionUpdate'>, st: AcpState, unwrapped?: AcpNamedTool): AcpTool {
  const t = c._meta?.['x.ai/tool']
  if (!t?.name) return 'tool' // a title is free text: never a tool's name
  if (t.namespace !== 'grok_build') return served(t.name, st)
  if (t.name !== 'use_tool') return Object.hasOwn(TOOLS, t.name) ? TOOLS[t.name]! : t.name
  // A late use_tool update can omit the input, even in a later turn.
  const u = grokResult.useTool.safeParse(c.rawInput).data
  return u ? { name: served(u.tool_name, st), input: u.tool_input ?? {} } : (unwrapped ?? 'tool')
}
// A server's tool: ours by claude's name; another's never by a name like ours or a built-in tool's.
const served = (n: string, st: AcpState) =>
  st.servers.some((x) => n.startsWith(`${x}__`))
    ? `mcp__${n}`
    : n.startsWith('mcp__') || !n.includes('__')
      ? `grok.${n}`
      : n

const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return undefined
  }
}
const linkStat = (p: string) => {
  try {
    return lstatSync(p)
  } catch {
    return undefined // gone, or not ours to see: not known as its own
  }
}
// The plan file, which grok writes unasked: plan.md in its session's own dir (<home>/sessions/<cwd>/<session>), itself
// and no link. Only for the stop of an unasked edit: it grants nothing.
function ownFile(f: string, sessionId: string, o: AdapterStart) {
  const root = real(join(resolve(o.cwd, agentHome('grok', { ...process.env, ...o.env })), 'sessions'))
  const path = resolve(o.cwd, f),
    at = real(path),
    st = linkStat(path)
  if (!root || !at || !st || !sessionId || basename(at) !== 'plan.md') return false
  const dir = dirname(at)
  return basename(dir) === sessionId && dirname(dirname(dir)) === root && st.nlink === 1 && !st.isSymbolicLink()
}

// The methods come with an underscore on the wire (ACP's mark of an extension).
function request(method: string, params: unknown, ask: AcpAsk, reply: (result: object) => void): true | void {
  if (method === '_x.ai/exit_plan_mode') {
    const { planContent } = parse(grokResult.exitPlan, params, `grok ${method}`)
    // an empty plan is nothing to approve: hostd's rules would take it for a plain tool
    if (!planContent?.trim()) reply({ outcome: 'cancelled', feedback: 'The plan file is empty: write the plan first.' })
    else
      ask.plan(planContent, (a) =>
        reply(
          a?.allow ? { outcome: 'approved' } : { outcome: 'cancelled', ...(a?.message && { feedback: a.message }) },
        ),
      )
    return true
  }
  if (method === '_x.ai/ask_user_question') {
    const { questions } = parse(grokResult.questions, params, `grok ${method}`)
    const qs = questions.map((q) => ({
      text: q.question,
      options: q.options.map((o) => ({ label: o.label, ...(o.description && { description: o.description }) })),
      ...(q.multiSelect && { multi: true }),
      custom: true,
    }))
    ask.questions(qs, (a) => {
      if (!a) return reply({ outcome: 'cancelled' })
      const answers: Record<string, string[]> = {},
        annotations: Record<string, { notes: string }> = {}
      questions.forEach((q, i) => {
        const given = a[i] ?? [],
          known = given.filter((x) => q.options.some((o) => o.label === x)),
          own = given.filter((x) => !known.includes(x))
        if (given.length) answers[q.question] = own.length ? [...known, 'Other'] : known
        if (own.length) annotations[q.question] = { notes: own.join('\n') } // a typed answer
      })
      reply({ outcome: 'accepted', answers, ...(Object.keys(annotations).length && { annotations }) })
    })
    return true
  }
}

type Window = { model: string; tokens: number }
const windowsOf = (r: GrokInitialize): Window[] =>
  (r._meta?.modelState?.availableModels ?? []).flatMap((m) =>
    m._meta?.totalContextTokens ? [{ model: m.modelId, tokens: m._meta.totalContextTokens }] : [],
  )

const windowOf = (windows: Window[], id?: string | null) => {
  if (!id) return undefined
  const exact = windows.find((w) => w.model === id)
  if (exact) return exact.tokens
  return windows
    .filter((w) => id.startsWith(`${w.model}-`))
    .reduce<Window | undefined>((a, w) => (a && a.model.length >= w.model.length ? a : w), undefined)?.tokens
}

function usageOf({ _meta: m }: AcpPromptResult, windows: Window[], currentModel?: string) {
  const window = windowOf(windows, m?.modelId) ?? windowOf(windows, currentModel)
  const usage = m?.usage ? grokUsage(m.usage.modelUsage) : undefined
  const costUsd =
    m?.usage?.costUsdTicks != null
      ? m.usage.costUsdTicks / 1e10
      : usage?.some((u) => u.costUsd !== undefined)
        ? usage.reduce((sum, u) => sum + (u.costUsd ?? 0), 0)
        : undefined
  return {
    ...(m?.modelId && { model: m.modelId }),
    ...(usage && { usage }),
    ...(costUsd !== undefined && { costUsd }),
    ...(m?.totalTokens && window && { context: { used: m.totalTokens, window } }),
  }
}

type GrokTodo = { id: string; content?: string; status?: string }
const kept = (t: { id: string; content?: string | null; status?: string | null }): GrokTodo => ({
  id: t.id,
  ...(t.content != null && { content: t.content }),
  ...(t.status != null && { status: t.status }),
})
// merge is grok's default: a later call patches by id and keeps a text it omits. false replaces the list.
const mergeTodos = (prev: GrokTodo[], next: GrokTodo[]) => {
  const out = [...prev]
  for (const t of next) {
    const i = out.findIndex((x) => x.id === t.id)
    const was = out[i]
    if (!was) out.push(t)
    else out[i] = { id: t.id, content: t.content ?? was.content, status: t.status ?? was.status }
  }
  return out
}

export const grok: AdapterFactory = (opts: AdapterStart) => {
  let windows: Window[] = []
  let tasks: GrokTodo[] = []
  const taskList = (name: string, input: unknown) => {
    if (name !== 'TodoWrite') return
    const p = grokResult.todos.safeParse(input).data
    if (!p) return
    const next = p.todos.map(kept)
    tasks = p.merge === false ? next : mergeTodos(tasks, next)
    return tasks
  }
  return acpAdapter(opts, {
    name: 'grok',
    label: 'grok',
    argv: (o) => argv(o.binary, o.denied?.lines),
    env: ASK_ENV,
    meta: (o) => (o.instructions ? { rules: o.instructions } : undefined),
    toolName: grokTool,
    effort: 'reasoning_effort',
    modes: { plan: 'plan', work: 'default' },
    edits: { path: (input) => grokResult.editInput.safeParse(input).data?.file_path, own: ownFile },
    toolOutput,
    tasks: taskList,
    request,
    initialized: (r) => {
      windows = windowsOf(parse(grokResult.initialize, r, 'grok initialize'))
    },
    usage: (r, model) => usageOf(r, windows, model),
    // A monitor can wake another model turn after session/prompt has returned. Its end is this, not another prompt result.
    // grok 2 sends it as a session_notification.
    textEnd: (method, params) =>
      (method === '_x.ai/session/update' || method === '_x.ai/session_notification')
      && acpPeek.safeParse(params).data?.update?.sessionUpdate === 'turn_completed',
    // It reads the text at its next step. One that comes after the turn's last step gets a turn of its own, without a
    // session/prompt of ours: ownTurn begins it, textEnd ends it.
    steer: (sessionId, text, images) => ({
      method: '_x.ai/interject',
      params: { sessionId, text, ...(images?.length && { content: acpPrompt(text, images) }) },
    }),
    ownTurn: (method, params) => {
      const q = method === '_x.ai/queue/changed' ? grokResult.queue.safeParse(params).data : undefined
      return !!q?.runningPromptId && q.runningKind === 'prompt'
    },
    limitReset: grokLimitReset,
  })
}

async function withGrokRpc<T>(
  o: { cwd: string; binary?: string; env?: Record<string, string>; signal?: AbortSignal },
  run: (call: (method: string, params: unknown) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  const p = Bun.spawn(argv(o.binary), {
    cwd: o.cwd,
    env: { ...process.env, ...o.env },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
  })
  const err = new Response(p.stderr).text()
  try {
    const broken = Promise.withResolvers<never>()
    const rpc = rpcLines(p, { label: 'grok', jsonrpc: '2.0', quiet: true, chatter: true, bad: broken.reject })
    const gone = p.exited.then(async (code) => {
      throw new Error((await err).trim().split('\n').at(-1) || `grok agent exited with ${code}`)
    })
    const call = (method: string, params: unknown) => Promise.race([rpc.call(method, params), gone, broken.promise])
    return await run(call)
  } finally {
    p.kill()
  }
}

// initialize lists the models: no session, no model call.
export const listModels: ListModels = async (o) => {
  const r = await withGrokRpc(o, (call) => call('initialize', { protocolVersion: 1, clientCapabilities: {} }))
  const modelState = parse(grokResult.initialize, r, 'grok initialize')._meta?.modelState
  if (!modelState) throw new Error('grok listed no models')
  const models = modelState.availableModels.map((m): ModelInfo => {
    const efforts = m._meta?.reasoningEfforts ?? []
    const def = efforts.find((e) => e.default)?.id
    return {
      id: m.modelId,
      name: m.name,
      efforts: efforts.map((e) => e.id),
      ...(def && { defaultEffort: def }),
      ...(m.modelId === modelState.currentModelId && { isDefault: true }),
    }
  })
  return { models }
}

const PERIOD_LABELS: Record<string, string> = {
  weekly: 'week',
  daily: '1d',
  monthly: '30d',
  USAGE_PERIOD_TYPE_WEEKLY: 'week',
  USAGE_PERIOD_TYPE_DAILY: '1d',
  USAGE_PERIOD_TYPE_MONTHLY: '30d',
}

function billingUsage(r: GrokBilling): Omit<AgentUsage, 'fetchedAt'> {
  const c = r.config
  const windows: UsageWindow[] = []
  if (c && (c.creditUsagePercent != null || c.currentPeriod?.end)) {
    const usedPercent = c.creditUsagePercent == null ? null : Math.round(c.creditUsagePercent)
    const end = c.currentPeriod?.end ?? c.billingPeriodEnd
    const at = end ? Date.parse(end) : Number.NaN
    const period = c.currentPeriod?.type
    windows.push({
      label: (period && Object.hasOwn(PERIOD_LABELS, period) ? PERIOD_LABELS[period] : undefined) ?? 'week',
      usedPercent,
      resetsAt: Number.isFinite(at) ? at : null,
      ...(usedPercent !== null && usedPercent >= 100 && { status: 'rejected' as const }),
    })
  }
  return {
    account: { kind: 'subscription', ...(r.subscription_tier && { plan: r.subscription_tier }) },
    windows,
  }
}

// Grok 2 reads the plan through its background service. Older CLIs need ACP.
export const listUsage: ListUsage = async (o) => {
  if ({ ...process.env, ...o.env }.XAI_API_KEY) return { account: { kind: 'apiKey' }, windows: [] }
  o.signal?.throwIfAborted()
  const [stdout, stderr, code] = await outputOf([o.binary ?? 'grok', 'usage', '--json'], o)
  o.signal?.throwIfAborted()
  if (code === 0) {
    if (!stdout.trim()) throw new Error('grok usage returned no data')
    const u = parse(grokResult.usage, JSON.parse(stdout), 'grok usage')
    return billingUsage({
      subscription_tier: u.plan,
      config: { creditUsagePercent: u.usedPercent, currentPeriod: { type: u.period, end: u.resetsAt } },
    })
  }
  // 1.0.116 accepts --json but only supports session usage.
  if (
    !/unrecognized subcommand ['"]usage|unexpected argument ['"]--json|can't show your plan's usage here yet/i.test(
      stderr,
    )
  )
    throw new Error(stderr.trim().split('\n').at(-1) || `grok usage exited with ${code}`)
  const raw = await withGrokRpc(o, async (call) => {
    await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
    return call('_x.ai/billing', {})
  })
  return billingUsage(parse(grokResult.billing, raw, 'grok _x.ai/billing'))
}

async function grokLimitReset(o: AdapterStart) {
  if ({ ...process.env, ...o.env }.XAI_API_KEY) return null
  const u = await listUsage({ ...o, signal: AbortSignal.timeout(5000) })
  return limitReset(u.windows)
}

// grok's ACP lists and loads sessions, but duckdock imports none from it yet (import.ts): none to read, list or name.
const importer: AgentImport = { session: null, rename: null }

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: grok,
  listModels,
  listCommands: async () => [],
  usage: listUsage,
  importer,
}
