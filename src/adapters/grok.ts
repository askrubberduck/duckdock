import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { grokResult, type AcpPromptResult, type GrokInitialize } from '../external-schema.ts'
import { agentHome } from '../hostd/proc.ts'
import type { AdapterFactory, AdapterStart, AgentModule, ListModels, ModelInfo } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { acpAdapter, type AcpAsk, type AcpState, type AcpTool, type AcpToolCall } from './acp.ts'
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
// uses: the open use_tool calls, as a late update may leave the input out, also in a later turn.
function grokTool(c: Omit<AcpToolCall, 'sessionUpdate'>, st: AcpState, uses: Map<string, AcpTool>): AcpTool {
  const t = c._meta?.['x.ai/tool']
  if (!t?.name) return 'tool' // a title is free text: never a tool's name
  if (t.namespace !== 'grok_build') return served(t.name, st)
  if (t.name !== 'use_tool') return Object.hasOwn(TOOLS, t.name) ? TOOLS[t.name]! : t.name
  // an MCP tool is called through the built-in use_tool, whose input names it
  const u = grokResult.useTool.safeParse(c.rawInput).data
  if (!u) return uses.get(c.toolCallId) ?? 'tool'
  const call = { name: served(u.tool_name, st), input: u.tool_input ?? {} }
  uses.set(c.toolCallId, call)
  return call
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
  const uses = new Map<string, AcpTool>()
  return acpAdapter(opts, {
    name: 'grok',
    label: 'grok',
    argv: (o) => argv(o.binary),
    env: ASK_ENV,
    meta: (o) => (o.instructions ? { rules: o.instructions } : undefined),
    toolName: (c, st) => grokTool(c, st, uses),
    effort: 'reasoning_effort',
    modes: { plan: 'plan', work: 'default' },
    edits: { path: (input) => grokResult.editInput.safeParse(input).data?.file_path, own: ownFile },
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
