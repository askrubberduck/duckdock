import { grokResult, type AcpPromptResult, type GrokInitialize } from '../external-schema.ts'
import type { AdapterFactory, AdapterStart, AgentModule, ListModels, ModelInfo } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { acpAdapter, type AcpAsk, type AcpState, type AcpToolCall } from './acp.ts'
import type { AgentImport } from './import.ts'
import { rpcLines } from './rpc.ts'
import { grokUsage } from './turn-usage.ts'

// xAI's Grok Build CLI (grok) over ACP (`grok agent stdio`, adapters/acp.ts): its tool names, its plan approval and
// questions (requests beyond ACP), its usage and the project prompt in session/new's _meta.

// --no-leader: its own process per chat, whatever the human's config says.
const argv = (binary?: string) => [binary ?? 'grok', 'agent', '--no-leader', 'stdio']

// An ask chat's asks go to the human. grok also reads ~/.claude/settings.json, and its defaultMode auto there has a model
// of grok's own allow calls unasked; _meta, its CLI flags and GROK_CONFIG undo none of it (tried, 1.0.97). The marker says
// those settings were imported, so grok reads none of them, their deny rules included. It is grok's own test switch: a
// version without it edits unasked again, which asksEdits stops. GROK_AUTO_PERMISSION_MODE: auto mode by its own config.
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
// An MCP tool is called through the built-in use_tool, whose input names it.
const useTool = (c: Omit<AcpToolCall, 'sessionUpdate'>) => {
  const t = c._meta?.['x.ai/tool']
  return t?.namespace === 'grok_build' && t.name === 'use_tool'
    ? parse(grokResult.useTool, c.rawInput, 'grok use_tool')
    : undefined
}
function toolOutput(c: Omit<AcpToolCall, 'sessionUpdate'>) {
  const r = grokResult.output.safeParse(c.rawOutput).data,
    out = r?.output?.OkayOutput
  return r?.Content?.content ?? (typeof out === 'string' ? out : out === undefined ? undefined : JSON.stringify(out))
}
function grokTool(c: Omit<AcpToolCall, 'sessionUpdate'>, st: AcpState) {
  const t = c._meta?.['x.ai/tool'],
    mcp = useTool(c),
    n = mcp?.tool_name ?? t?.name
  if (!n || !t) return 'tool' // a title is free text: never a tool's name
  if ((mcp || t.namespace !== 'grok_build') && st.servers.some((x) => n.startsWith(`${x}__`))) return `mcp__${n}`
  if (!mcp && t.namespace === 'grok_build') return Object.hasOwn(TOOLS, n) ? TOOLS[n]! : n
  // another server's: never a name like ours or a built-in tool's
  return n.startsWith('mcp__') || !n.includes('__') ? `grok.${n}` : n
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

function usageOf({ _meta: m }: AcpPromptResult, windows: Window[]) {
  const window = windows.find((w) => w.model === m?.modelId)?.tokens
  return {
    ...(m?.modelId && { model: m.modelId }),
    ...(m?.usage && { usage: grokUsage(m.usage.modelUsage) }),
    ...(m?.totalTokens && window && { context: { used: m.totalTokens, window } }),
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
    planEdits: true,
    asksEdits: true,
    // grok writes its plan file unasked: plan.md in its session's dir
    ownFile: (f, id) => !!id && f.endsWith(`/${id}/plan.md`),
    toolInput: (c) => useTool(c)?.tool_input,
    toolOutput,
    request,
    initialized: (r) => {
      windows = windowsOf(parse(grokResult.initialize, r, 'grok initialize'))
    },
    usage: (r) => usageOf(r, windows),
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
    const broken = Promise.withResolvers<never>()
    const rpc = rpcLines(p, { label: 'grok', jsonrpc: '2.0', quiet: true, chatter: true, bad: broken.reject })
    const gone = p.exited.then(async (code) => {
      throw new Error((await err).trim().split('\n').at(-1) || `grok agent exited with ${code}`)
    })
    const r = await Promise.race([
      rpc.call('initialize', { protocolVersion: 1, clientCapabilities: {} }),
      gone,
      broken.promise,
    ])
    const modelState = parse(grokResult.initialize, r, 'grok initialize')._meta?.modelState
    if (!modelState) throw new Error('grok listed no models')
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
const importer: AgentImport = { session: null, rename: null }

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: grok,
  listModels,
  listCommands: async () => [],
  usage: async () => ({ windows: [] }), // it names no limits (AGENT_TRAITS.grok.usage)
  importer,
}
