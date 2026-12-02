import { grokResult } from '../external-schema.ts'
import type { AdapterFactory, AdapterStart, AgentModule, ContextUsage, ListModels, ModelInfo } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { acpAdapter, type AcpAsk, type AcpState, type AcpToolCall } from './acp.ts'
import type { AgentImport } from './import.ts'
import { rpcLines } from './rpc.ts'

// xAI's Grok Build CLI (grok) over ACP (`grok agent stdio`, adapters/acp.ts): its tool names, its plan approval and
// questions (requests beyond ACP), its usage and the project prompt in session/new's _meta.

// --no-leader: its own process per chat, whatever the human's config says.
const argv = (binary?: string) => [binary ?? 'grok', 'agent', '--no-leader', 'stdio']

// Auto mode has a model of grok's own allow calls unasked, and the human's ~/.claude/settings.json can turn it on: an ask
// chat's asks go to the human.
const ASK_ENV = { GROK_AUTO_PERMISSION_MODE: 'false' }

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
export function grokTool(c: Omit<AcpToolCall, 'sessionUpdate'>, st: AcpState) {
  const n = c._meta?.['x.ai/tool']?.name ?? c.name ?? c.title ?? 'tool'
  return st.servers.some((x) => n.startsWith(`${x}__`)) ? `mcp__${n}` : (TOOLS[n] ?? n)
}

// Plan mode's one writable file: plan.md in its session's own dir (<home>/sessions/<cwd>/<session>/plan.md).
const planFile = (c: Omit<AcpToolCall, 'sessionUpdate'>, sessionId: string) => {
  const paths = [...(c.locations ?? []), ...(c.content ?? [])].flatMap((x) => ('path' in x && x.path ? [x.path] : []))
  return (
    !!sessionId
    && paths.length > 0
    && paths.every((p) => p.endsWith(`/${sessionId}/plan.md`) && p.includes('/sessions/') && !p.includes('/../'))
  )
}

// The methods come with an underscore on the wire (ACP's mark of an extension).
function request(method: string, params: unknown, ask: AcpAsk): Promise<object> | undefined {
  if (method === '_x.ai/exit_plan_mode') {
    const r = parse(grokResult.exitPlan, params, `grok ${method}`)
    return ask.plan(r.toolCallId, r.planContent ?? '').then((a) => {
      if (a?.allow) return { outcome: 'approved' }
      return { outcome: 'cancelled', ...(a?.message && { feedback: a.message }) }
    })
  }
  if (method === '_x.ai/ask_user_question') {
    const r = parse(grokResult.questions, params, `grok ${method}`)
    const qs = r.questions.map((q) => ({
      text: q.question,
      options: q.options.map((o) => ({ label: o.label, ...(o.description && { description: o.description }) })),
      ...(q.multiSelect && { multi: true }),
      custom: true,
    }))
    return ask.questions(r.toolCallId, qs).then((a) => {
      if (!a) return { outcome: 'cancelled' }
      const answers: Record<string, string[]> = {},
        annotations: Record<string, { notes: string }> = {}
      r.questions.forEach((q, i) => {
        const given = a[i] ?? [],
          known = given.filter((x) => q.options.some((o) => o.label === x)),
          own = given.filter((x) => !known.includes(x))
        if (given.length) answers[q.question] = own.length ? [...known, 'Other'] : known
        if (own.length) annotations[q.question] = { notes: own.join('\n') } // a typed answer
      })
      return { outcome: 'accepted', answers, ...(Object.keys(annotations).length && { annotations }) }
    })
  }
}

type Window = { model: string; tokens: number }
const windowsOf = (models: { modelId: string; _meta?: { totalContextTokens?: number | null } | null }[]): Window[] =>
  models.flatMap((m) => (m._meta?.totalContextTokens ? [{ model: m.modelId, tokens: m._meta.totalContextTokens }] : []))

// A prompt's result: its input tokens count the cached ones too.
export function grokUsage(result: unknown, windows: Window[]) {
  const m = parse(grokResult.prompt, result, 'grok session/prompt')._meta,
    u = m?.usage,
    cached = u?.cachedReadTokens ?? 0,
    window = windows.find((w) => w.model === m?.modelId)?.tokens
  const context: ContextUsage | undefined = m?.totalTokens && window ? { used: m.totalTokens, window } : undefined
  return {
    ...(u && {
      tokens: { in: Math.max(0, u.inputTokens - cached), out: u.outputTokens, cacheRead: cached, cacheWrite: 0 },
    }),
    ...(context && { context }),
  }
}

export const grok: AdapterFactory = (opts: AdapterStart) => {
  let windows: Window[] = []
  return acpAdapter(opts, {
    name: 'grok',
    label: 'grok',
    argv: (o) => argv(o.binary),
    env: ASK_ENV,
    meta: (o) => (o.instructions ? { rules: o.instructions } : undefined),
    toolName: grokTool,
    effort: 'reasoning_effort',
    modes: { plan: 'plan', work: 'default' },
    planFile,
    request,
    initialized: (r) => {
      windows = windowsOf(parse(grokResult.initialize, r, 'grok initialize')._meta.modelState.availableModels)
    },
    usage: (r) => grokUsage(r, windows),
    limitReset: async () => null, // grok has no usage to ask
  })
}

// initialize lists the models: no session, no model call.
export const listModels: ListModels = async (o) => {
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
    const rpc = rpcLines(p, { label: 'grok', jsonrpc: '2.0', quiet: true, chatter: true })
    const gone = p.exited.then(async (code) => {
      throw new Error((await err).trim().split('\n').at(-1) || `grok agent exited with ${code}`)
    })
    const r = await Promise.race([rpc.call('initialize', { protocolVersion: 1, clientCapabilities: {} }), gone])
    const { modelState } = parse(grokResult.initialize, r, 'grok initialize')._meta
    const models = modelState.availableModels.map((m): ModelInfo => {
      const efforts = m._meta?.reasoningEfforts ?? []
      const def = efforts.find((e) => e.default)?.id
      return {
        id: m.modelId,
        name: m.name,
        efforts: efforts.map((e) => e.id).reverse(), // grok lists the highest first
        ...(def && { defaultEffort: def }),
        ...(m.modelId === modelState.currentModelId && { isDefault: true }),
      }
    })
    return { models }
  } finally {
    p.kill()
  }
}

// grok's ACP lists and loads sessions, but duckdock imports none from it yet (import.ts): none to read, list or name.
export const importer: AgentImport = { session: null, rename: null }

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: grok,
  listModels,
  listCommands: async () => [],
  usage: async () => {
    throw new Error('grok reports no usage') // AGENT_TRAITS.grok.usage: never asked
  },
  importer,
}
