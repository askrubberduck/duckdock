import os from 'node:os'

import { applyPatch, capDiff, content, hunk, unified } from '../diff.ts'
import {
  oc as OC,
  OC_EVENTS,
  OC_PARTS,
  ocEvent,
  ocPeek,
  type OcAgent,
  type OcCommand,
  type OcEvent,
  type OcFormField,
  type OcIntegration,
  type OcMessage,
  type OcModelInfo,
  type OpenrouterKey,
} from '../external-schema.ts'
// One `opencode serve` (v2) per session, bound to loopback with a random Basic-auth password; JSON under /api + SSE.
import { exitOf, quiet, runFile } from '../hostd/proc.ts'
import {
  isV1,
  MCP_READ_TOOLS,
  NEEDS_V2,
  type Adapter,
  type AdapterEvent,
  type BgTask,
  type AdapterFactory,
  type AdapterImage,
  type AdapterStart,
  type AgentAuth,
  type AgentOption,
  type AgentProvider,
  type AgentUsage,
  type ApprovalDecision,
  type FileDiff,
  kindOf,
  type ListCommands,
  type ListModels,
  type ListProviders,
  type ListUsage,
  type McpServer,
  type ModelInfo,
  type PermissionMode,
  type Question,
  type SlashCommand,
  type TokenCounts,
  type AgentModule,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { shownCommand, words } from '../shell-words.ts'
import { type AgentImport, type Found, type Step } from './import.ts'
import { fieldContent, fieldQuestion, type Field } from './questions.ts'
import { todosOf } from './todos.ts'
import { addTokens, ocTokens, zeroTokens } from './turn-usage.ts'
import { limitOrError } from './usage-limit.ts'

// Session rules come after the agent's own (build's) and the last match wins, so each set starts with `*`.
// Subagents run under their own agent's rules, so ask denies them. readOnly: what ask would ask is denied.
interface OpencodeRule {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}
export function opencodeRules(p: PermissionMode, readOnly = false): OpencodeRule[] {
  const r = (action: string, effect: OpencodeRule['effect']): OpencodeRule => ({ action, resource: '*', effect })
  if (p === 'bypass' && !readOnly) return [r('*', 'allow')]
  // duckdock_<tool>: how opencode names the duckdock MCP server's tools as permission actions (every MCP call asks).
  // question: the question tool's own form is the ask.
  return [
    r('*', readOnly ? 'deny' : 'ask'),
    ...['read', 'glob', 'grep', 'skill', 'question', ...MCP_READ_TOOLS.map((t) => `duckdock_${t}`)].map((x) =>
      r(x, 'allow'),
    ),
    r('subagent', 'deny'),
  ]
}
// A form (form.created; its question tool's, 2.2.5) as questions, its hidden fields left out; `when` conditions are not
// followed (every field is asked). formAnswer: the answers as its reply's answer, by field key; unanswered left out.
const shown = (f: { fields: OcFormField[] }) => f.fields.filter((x) => !x.hidden)
const YES_NO: NonNullable<OcFormField['options']> = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
]
const fieldsOf = (f: { fields: OcFormField[] }) =>
  shown(f).map((x): Field => {
    const options = x.type === 'boolean' ? YES_NO : (x.options ?? [])
    return {
      key: x.key,
      title: x.title,
      description: x.description,
      options,
      multi: x.type === 'multiselect',
      custom: !!x.custom || !options.length,
      value: (s) =>
        x.type === 'boolean'
          ? s === 'Yes'
          : x.type === 'number' || x.type === 'integer'
            ? Number(s)
            : (x.options?.find((o) => o.label === s)?.value ?? s),
    }
  })
const formQuestions = (f: { fields: OcFormField[] }): Question[] => fieldsOf(f).map(fieldQuestion)
const formAnswer = (f: { fields: OcFormField[] }, answers: string[][]) => fieldContent(fieldsOf(f), answers)
// duckdock's MCP server as a config layer (OPENCODE_CONFIG_CONTENT, merged over the user's config files), added to
// one the env already has; one that is not a JSON object is left alone, without it.
export function opencodeEnv(
  env: Record<string, string> | undefined,
  mcp: AdapterStart['mcp'],
  servers: AdapterStart['servers'] = {},
) {
  if (!mcp) return env
  let cfg
  try {
    cfg = parse(
      OC.config,
      JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT ?? '{}'),
      'OPENCODE_CONFIG_CONTENT',
    )
  } catch {
    return env
  }
  const local = (x: NonNullable<AdapterStart['mcp']>) => ({
    type: 'local',
    command: [x.command, ...x.args],
    environment: x.env,
  })
  const ours = Object.fromEntries(Object.entries(servers).map(([n, x]) => [n, local(x)]))
  return {
    ...env,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...cfg, mcp: { ...cfg.mcp, ...ours, duckdock: local(mcp) } }),
  }
}
// A prompt's images: data URIs (opencode v2's prompt takes files by URI).
export const opencodeFiles = (images?: AdapterImage[]) =>
  (images ?? []).map((i) => ({
    uri: `data:${i.mime};base64,${i.data}`,
    name: i.path.slice(i.path.lastIndexOf('/') + 1),
  }))
// "always" is never sent: opencode v2 would save it for the project for good, also for the user's own sessions.
// duckdock grants it to this session only (until its agent stops) and answers "once".
export const replyOf = (d: ApprovalDecision) => (d === 'deny' || d === 'never' ? 'reject' : 'once')
// opencode's own wildcard (util/wildcard.ts): * any run, ? one character, a trailing " *" also matches nothing after.
export function wildcard(pattern: string, s: string) {
  let re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  if (re.endsWith(' .*')) re = re.slice(0, -3) + '( .*)?'
  return new RegExp(`^${re}$`, 's').test(s)
}
// The command words a shell ask's saved prefix pattern names ("git push *"): "Always…"'s first cut. An exact pattern
// or one with another wildcard proposes nothing.
export const shellPrefix = (save: string[] | null | undefined) => {
  const p = save?.[0]?.endsWith(' *') ? save[0].slice(0, -2) : ''
  const ws = p && !/[*?]/.test(p) ? words(p) : null
  return ws?.length ? ws : undefined
}
// An MCP server's state as /api/mcp names it: needs_auth and needs_client_registration wait for a sign-in.
export const opencodeMcp = (d: { name: string; status: { status: string; error?: string | null } }[]): McpServer[] =>
  d.map(({ name, status: { status, error } }) => {
    const state = status.startsWith('needs_')
      ? 'auth'
      : status === 'failed'
        ? 'failed'
        : status === 'pending'
          ? 'starting'
          : 'ok'
    return { name, state, ...(state === 'failed' && error && { error }) }
  })
// An ask that "always" (or "never", deny) already answered: every resource it asks for matches a saved pattern of the
// same action, of that kind.
interface Grant {
  action: string
  pattern: string
  deny?: true
}
export const granted = (grants: Grant[], q: { action: string; resources?: string[] | null }, deny = false) =>
  !!q.resources?.length
  && q.resources.every((r) => grants.some((g) => !g.deny === !deny && g.action === q.action && wildcard(g.pattern, r)))

interface OpencodeState {
  sid: string
  seen: Set<string> // tool call ids / text parts already emitted
  tools: Map<string, string> // tool call id -> tool name (session.tool.input.started)
  todos?: Map<string, unknown> // todowrite call id -> its todos, applied once it succeeds
  inputs?: Map<string, Record<string, unknown> | null | undefined> // edit/write/apply_patch call id -> its input, for its diff when the result has none; ticket_edit's for its ask
  cost: number // this turn
  by: Map<string, { tokens: TokenCounts; cost: number }> // this turn's, per model of each billed step and compaction
  busy: boolean
  compactions: number // automatic ones since the last tool call this turn
  model?: string // provider/model of the last step
  limits: Record<string, number> // provider/model -> context window, from /api/model
  at?: string // this turn's last assistant message
  agentIn?: Map<string, Record<string, unknown> | null | undefined> // subagent call id -> its input (description, agent)
  // sub-agents by their session: a subagent call's (a background one: it runs past the call's result and the turn)
  subs?: Map<string, { call: string; st: OpencodeState; task: BgTask }>
  // the chat's own shells by id (a sub-agent's are not tracked), till they exit: its command and output file, and its
  // task once its call moved it to the background
  shells?: Map<string, { command?: string | null; file?: string | null; task?: BgTask }>
}
// A prompt near the model's input limit (often MCP tool definitions) compacts, continues and compacts again forever.
export const COMPACTION_LOOP = 'opencode: compaction loop (prompt too large for the model; check MCP servers)'
export const newState = (sid = '', limits: Record<string, number> = {}): OpencodeState => ({
  sid,
  seen: new Set(),
  tools: new Map(),
  cost: 0,
  by: new Map(),
  busy: false,
  compactions: 0,
  limits,
})
const once = (st: OpencodeState, key: string) => !st.seen.has(key) && !!st.seen.add(key)
const toolText = (content: unknown) =>
  Array.isArray(content)
    ? content
        .map((c: any) => (c?.type === 'text' ? c.text : ''))
        .filter(Boolean)
        .join('\n')
    : ''
// A tool call that failed by its metadata: a shell's exit status, codemode's execute's metadata.error.
const toolFailed = (meta: Record<string, unknown> | null | undefined) => (meta?.exit ?? 0) !== 0 || meta?.error === true

// To the model that event billed: a turn may switch models (a compaction runs its own).
function spent(
  st: OpencodeState,
  d: {
    cost?: number | null
    tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } } | null
  },
  model = st.model,
) {
  st.cost += d.cost ?? 0
  if (!model) return
  const s = st.by.get(model) ?? { tokens: zeroTokens(), cost: 0 },
    t = d.tokens
  s.cost += d.cost ?? 0
  if (t) s.tokens = addTokens(s.tokens, ocTokens(t))
  st.by.delete(model) // the last billed model last: the turn's model
  st.by.set(model, s)
}

// An edit's files: the result's metadata.files [{ file, patch, status }] (2.2's edit and apply_patch: a unified diff
// each, its file relative: one file is the call's own path), else worked out from the input: edit's
// oldString/newString, write's content, apply_patch's patchText.
function diffOf(
  name: string,
  input: Record<string, unknown>,
  meta: Record<string, unknown> | null | undefined,
): FileDiff[] {
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined),
    path = str(input.filePath) ?? str(input.path) ?? ''
  // metadata is each tool's own: files read as tolerantly as before, an entry not an object reading as one without fields
  const files: { file?: unknown; patch?: unknown; status?: unknown }[] = Array.isArray(meta?.files) ? meta.files : []
  if (files.some((f) => typeof f?.patch === 'string'))
    return files.map((f) => ({
      path: (files.length === 1 && path) || String(f.file ?? ''),
      ...(f.status === 'added' && { write: true }),
      hunks: unified(String(f.patch ?? '')).flatMap((x) => x.hunks),
    }))
  if (typeof input.patchText === 'string') return applyPatch(input.patchText)
  const text = str(input.content),
    old = str(input.oldString)
  if (name === 'write' && text !== undefined) return [{ path, write: true, hunks: content(text, '+') }]
  if (old !== undefined) return [{ path, hunks: [hunk(old, str(input.newString) ?? '')] }]
  return []
}

// SSE event ({type, data}) -> adapter events. Permissions are handled by the adapter.
// sid's event parsed (a bad one throws "opencode event.<path> must be <what>"); null: another session's, a type
// duckdock does not read, or no event at all, never parsed.
function eventOf(ev: unknown, st: OpencodeState): OcEvent | null {
  const p = ocPeek.safeParse(ev).data,
    own = sessionOf(p)
  // the chat's own shells alone; a shell's end names no session: one of the chat's is known by its id
  const mine =
    p?.type === 'shell.created'
      ? own === st.sid
      : p?.type === 'shell.exited'
        ? typeof p.data?.id === 'string' && !!st.shells?.has(p.data.id)
        : p?.type === 'mcp.status.changed' || (typeof own === 'string' && ours(st, own))
  return p && OC_EVENTS.has(p.type) && mine ? parse(ocEvent, ev, 'opencode event') : null
}
const sessionOf = (p?: {
  type?: unknown
  data?: {
    sessionID?: unknown
    form?: { sessionID?: unknown } | null
    info?: { metadata?: { sessionID?: unknown } | null } | null
  } | null
}) =>
  p?.type === 'form.created'
    ? p.data?.form?.sessionID
    : p?.type === 'shell.created'
      ? p.data?.info?.metadata?.sessionID
      : p?.data?.sessionID
// the chat's session, or one of its sub-agents'
const ours = (st: OpencodeState, sid: string) => sid === st.sid || !!st.subs?.has(sid)
export function mapOpencodeEvent(ev: unknown, st: OpencodeState): AdapterEvent[] {
  const e = eventOf(ev, st)
  return e ? mapped(e, st) : []
}
// A sub-agent's events go under its call (parent): its steps, text and reasoning; its runs are its task's.
const SUB: ReadonlySet<AdapterEvent['type']> = new Set([
  'tool_call',
  'tool_result',
  'assistant_text',
  'thinking',
  'delta',
])
function mapped(ev: OcEvent, st: OpencodeState): AdapterEvent[] {
  const sub = st.subs?.get(sessionOf(ev) as string)
  if (!sub || sessionOf(ev) === st.sid) return mapEvent(ev, st)
  const run = (status: BgTask['status']) => {
    const { endedAt: _, ...t } = sub.task
    sub.task = status === 'running' ? { ...t, status } : { ...t, status, endedAt: Date.now() }
    return { type: 'task' as const, task: { ...sub.task } }
  }
  const end =
    ev.type === 'session.execution.started' && sub.task.status !== 'running'
      ? [run('running')] // another round of its work
      : ev.type === 'session.execution.succeeded'
        ? [run('completed')]
        : ev.type === 'session.execution.failed'
          ? [run('failed')]
          : ev.type === 'session.execution.interrupted'
            ? [run('stopped')]
            : []
  return [
    ...mapEvent(ev, sub.st)
      .filter((e) => SUB.has(e.type))
      .map((e) => ({ ...e, parent: sub.call }) as AdapterEvent),
    ...end,
  ]
}
// A subagent call's sub-agent, once its metadata names its session: a background task of the chat, under the call.
function subOf(st: OpencodeState, call: string, metadata?: Record<string, unknown> | null): AdapterEvent[] {
  const sid = metadata?.sessionID
  if (typeof sid !== 'string' || !st.agentIn?.has(call) || st.subs?.has(sid)) return []
  const input = st.agentIn.get(call),
    agent = typeof input?.agent === 'string' ? input.agent : undefined
  const task: BgTask = {
    id: sid,
    kind: 'agent',
    description: typeof input?.description === 'string' ? input.description : '',
    ...(agent && { agentType: agent }),
    tool: call,
    status: 'running',
    startedAt: Date.now(),
  }
  ;(st.subs ??= new Map()).set(sid, { call, st: newState(sid, st.limits), task })
  return [{ type: 'task', task: { ...task } }]
}
function mapEvent(ev: OcEvent, st: OpencodeState): AdapterEvent[] {
  const { type, data: d } = ev
  switch (type) {
    // one hostd did not prompt (a background shell's or sub-agent's end wakes the agent) opens a turn
    case 'session.execution.started': {
      const opened = !st.busy
      st.busy = true
      return opened ? [{ type: 'turn_started' }] : []
    }
    case 'session.step.started':
      if (d.model) st.model = ocModelId(d.model)
      return []
    case 'session.tool.input.started':
      st.tools.set(d.id, d.name)
      return [{ type: 'pending', id: d.id, name: d.name }]
    case 'session.tool.called': {
      if (!once(st, d.id)) return []
      st.compactions = 0
      const name = st.tools.get(d.id) ?? 'tool'
      if (name === 'todowrite') (st.todos ??= new Map()).set(d.id, d.input?.todos)
      if (kindOf(name) === 'agent') (st.agentIn ??= new Map()).set(d.id, d.input)
      const kind = kindOf(name),
        path = d.input?.filePath ?? d.input?.path // filePath before 2.2
      if (kind === 'edit' || name === 'duckdock_ticket_edit') (st.inputs ??= new Map()).set(d.id, d.input)
      return [
        {
          type: 'tool_call',
          id: d.id,
          name,
          input: d.input,
          kind,
          ...(typeof path === 'string' && path && { locations: [{ path }] }),
        },
      ]
    }
    case 'session.tool.progress':
      return subOf(st, d.id, d.metadata)
    // once per call: a re-sent end must not read as a second result
    case 'session.tool.success': {
      const sub = subOf(st, d.id, d.metadata)
      if (!once(st, `${d.id}:end`)) return sub
      const isError = toolFailed(d.metadata),
        todos = st.todos?.get(d.id),
        input = st.inputs?.get(d.id)
      ;(st.todos?.delete(d.id), st.inputs?.delete(d.id))
      // a shell call that returns with its shell running: moved to the background, a task till the shell exits
      const id = d.metadata?.shellID,
        shell = d.metadata?.status === 'running' && typeof id === 'string' ? st.shells?.get(id) : undefined
      const bg: AdapterEvent[] = []
      if (typeof id === 'string' && shell && !shell.task) {
        const command = shell.command ?? ''
        shell.task = {
          id,
          kind: 'bash',
          description: shownCommand(command),
          ...(command && { command }),
          tool: d.id,
          status: 'running',
          startedAt: Date.now(),
        }
        bg.push({ type: 'task', task: { ...shell.task }, ...(shell.file && { outputFile: shell.file }) })
      }
      const diff = input && !isError ? capDiff(diffOf(st.tools.get(d.id) ?? '', input, d.metadata)) : {}
      return [
        ...sub,
        ...bg,
        { type: 'tool_result', id: d.id, output: toolText(d.content), isError, ...diff },
        ...(todos && !isError ? todosOf(todos) : []),
      ]
    }
    case 'session.tool.failed':
      ;(st.todos?.delete(d.id), st.inputs?.delete(d.id))
      return once(st, `${d.id}:end`)
        ? [{ type: 'tool_result', id: d.id, output: d.error?.message ?? '', isError: true }]
        : []
    // the answer and its reasoning as the model writes them, a block by its message and ordinal (as their ends key them)
    case 'session.text.delta':
    case 'session.reasoning.delta': {
      const thinking = ev.type === 'session.reasoning.delta'
      const id = `${thinking ? 'r:' : ''}${d.assistantMessageID}:${d.ordinal}`
      return d.delta ? [{ type: 'delta', kind: thinking ? 'thinking' : 'text', id, chunk: d.delta }] : []
    }
    case 'session.text.ended':
      if (d.assistantMessageID) st.at = d.assistantMessageID
      return d.text && once(st, `${d.assistantMessageID}:${d.ordinal}`)
        ? [{ type: 'assistant_text', text: d.text }]
        : []
    case 'session.reasoning.ended':
      return d.text && once(st, `r:${d.assistantMessageID}:${d.ordinal}`) ? [{ type: 'thinking', text: d.text }] : []
    case 'session.step.ended':
    case 'session.step.failed': {
      // A failed step was billed too. Once per step: a re-sent end must not count twice.
      if (ev.id && !once(st, `end:${ev.id}`)) return []
      if (d.assistantMessageID) st.at = d.assistantMessageID
      spent(st, d)
      // The step's whole exchange stays in context (opencode's own context meter adds the same).
      const k = d.tokens,
        window = st.model && st.limits[st.model]
      return type === 'session.step.ended' && k && window
        ? [{ type: 'context', used: k.input + k.output + k.reasoning + k.cache.read + k.cache.write, window }]
        : []
    }
    case 'session.compaction.ended': // the summary is a model call of its own
      if (ev.id && !once(st, `end:${ev.id}`)) return []
      spent(st, d, d.model ? ocModelId(d.model) : st.model)
      return []
    case 'shell.created':
      ;(st.shells ??= new Map()).set(d.info.id, { command: d.info.command, file: d.info.file })
      return []
    case 'shell.exited': {
      const task = st.shells?.get(d.id)?.task
      st.shells?.delete(d.id)
      if (!task) return []
      const status = d.status === 'killed' ? 'stopped' : d.status === 'exited' && !d.exit ? 'completed' : 'failed'
      // its end in the chat too, as claude's notification: a second result of its call
      const end: AdapterEvent[] = task.tool
        ? [
            {
              type: 'tool_result',
              id: task.tool,
              output: status === 'stopped' ? 'killed' : d.exit == null ? status : `exit code ${d.exit}`,
              isError: status !== 'completed',
            },
          ]
        : []
      return [{ type: 'task', task: { ...task, status, endedAt: Date.now() } }, ...end]
    }
    case 'session.retry.scheduled':
      return [{ type: 'notice', kind: 'retry', text: d.error?.message ?? '', ...(d.attempt && { n: d.attempt }) }]
    case 'session.renamed': // its own title for the session (opencode names it after the first prompt), or a rename
      return d.title ? [{ type: 'title', title: d.title }] : []
    case 'session.compaction.started': {
      const said: AdapterEvent = { type: 'notice', kind: 'compact', text: '' }
      if (d.reason === 'manual') return [said]
      return ++st.compactions === 3 ? [said, { type: 'error', message: COMPACTION_LOOP }] : [said]
    }
    case 'session.execution.succeeded':
    case 'session.execution.failed':
    case 'session.execution.interrupted': {
      const out: AdapterEvent[] =
        type === 'session.execution.failed'
          ? [limitOrError(`opencode: ${d.error?.message ?? 'failed'}`, { confirmed: d.error?.statusCode === 429 })]
          : []
      if (!st.busy) return out
      const usage = [...st.by].map(([model, { tokens, cost }]) => ({ model, tokens, costUsd: cost }))
      const model = [...st.by.keys()].at(-1) ?? st.model
      out.push({
        type: 'turn_complete',
        costUsd: st.cost,
        ...(model && { model }),
        ...(usage.length && { usage }),
        ...(st.at && { native: { resume: st.sid, at: st.at } }),
      })
      st.busy = false
      st.at = undefined
      st.cost = 0
      st.by = new Map()
      st.compactions = 0
      return out
    }
  }
  return []
}

// `opencode auth list --format json`: its integrations, each with its connections (a stored credential, an env key).
export function opencodeAuthOf(out: string): AgentAuth {
  let list
  try {
    list = parse(OC.auth, JSON.parse(out), 'opencode auth list')
  } catch {
    return { auth: 'unknown', detail: out.trim().split('\n')[0] || 'opencode auth list failed' }
  }
  const conns = list.flatMap((i) => (i.connections ?? []).map((c) => ({ ...c, of: i.name })))
  const envs = conns.filter((c) => c.type === 'env').length
  const info: [string, string][] = [
    ['credentials', String(conns.length - envs)],
    ['envKeys', String(envs)],
  ]
  if (!conns.length)
    return {
      auth: 'missing',
      detail: 'no providers: add one in Settings › Agents › opencode, or run `opencode auth login` on this host',
      info,
    }
  const providers = [...new Set(conns.map((c) => c.of))].join(', ')
  return { auth: 'ok', detail: providers, info: [...info, ['provider', providers]] }
}

// GET /api/model (enabled models; settings can carry a provider's key: only these fields are kept), its default, and
// provider names from GET /api/provider. Efforts are the model's variants.
export const opencodeLimits = (models: OcModelInfo[]): Record<string, number> =>
  Object.fromEntries(models.flatMap((m) => (m.limit?.context ? [[ocModelId(m), m.limit.context]] : [])))
export function opencodeModels(
  models: OcModelInfo[],
  def: { providerID: string; id: string } | null | undefined,
  providers: { id: string; name: string }[],
): ModelInfo[] {
  const names = new Map(providers.map((p) => [p.id, p.name]))
  return models
    .filter((m) => m.enabled !== false)
    .map((m) => ({
      id: ocModelId(m),
      name: m.name,
      provider: names.get(m.providerID) ?? m.providerID,
      efforts: (m.variants ?? []).map((v) => v.id),
      ...(def && def.providerID === m.providerID && def.id === m.id && { isDefault: true }),
    }))
}
// GET /api/agent: the primary agents a session can run as (subagents and hidden internal ones dropped). opencode lists
// its default one (config default_agent, else build) first.
class OpenCodeHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

function opencodeAgentOptions(agents: OcAgent[]): AgentOption[] {
  const values = agents
    .filter((a) => a.mode !== 'subagent' && !a.hidden)
    .map((a) => ({ id: a.id, name: a.name ?? a.id, ...(a.description && { description: a.description }) }))
  return values.length ? [{ id: 'agent', name: 'Agent', values, default: values[0]!.id }] : []
}

// GET /api/command: its commands, skills and MCP prompts. Listed once the location has loaded (after a session).
export const opencodeCommands = (cs: OcCommand[]): SlashCommand[] =>
  cs.map((c) => ({ name: c.name, description: c.description ?? '' }))
// A location lists nothing until it has loaded (then always its built-ins, init and review): asked again every
// stepMs for up to readyMs, then an error, never an empty answer to keep. Both the listing (agent.commands) and
// the chat's own (its slash menu and a slash command's dispatch) wait this way.
export const commandLimits = { readyMs: 5000, stepMs: 250 }
export const STILL_LOADING = 'opencode is still loading its commands; try again'
export async function readyCommands(get: () => Promise<unknown>): Promise<SlashCommand[]> {
  for (const end = Date.now() + commandLimits.readyMs; ; await Bun.sleep(commandLimits.stepMs)) {
    const cs = opencodeCommands(parse(OC.commands, await get(), 'opencode commands').data)
    if (cs.length) return cs
    if (Date.now() >= end) throw new Error(STILL_LOADING)
  }
}

// OpenCode has no account API. With an OpenRouter key in duckdock's env, the key's own credits are known;
// a key stored by `opencode auth login` is never read.
export function openrouterUsage(j: OpenrouterKey): Omit<AgentUsage, 'fetchedAt'> {
  const d = j.data
  return {
    windows: [],
    credits: {
      used: d.usage,
      limit: d.limit,
      ...(d.limit_remaining !== null && { balance: d.limit_remaining.toFixed(2) }),
      currency: 'USD',
      source: 'openrouter',
    },
  }
}
export const listUsage: ListUsage = async (o) => {
  const key = o.env?.OPENROUTER_API_KEY
  if (!key) return { windows: [], error: 'no usage API for opencode' }
  const r = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(o.signal ? [o.signal] : [])]),
  })
  if (!r.ok) throw new Error(`openrouter: ${r.status}`)
  return openrouterUsage(parse(OC.openrouter, await r.json(), 'openrouter key'))
}

async function listening(stdout: ReadableStream<Uint8Array>): Promise<string> {
  const dec = new TextDecoder()
  let buf = ''
  const reader = stdout.getReader()
  const timer = setTimeout(() => reader.cancel(), 30000)
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new Error('opencode serve did not start')
      buf += dec.decode(value, { stream: true })
      const m = /listening on (http:\/\/\S+)/.exec(buf)
      if (m) return m[1]!
    }
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}

// Serves starting at once can fail on opencode.db ("database is locked"); one serve per session makes that likely.
async function retryLocked<T>(f: () => Promise<T>): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await f()
    } catch (e) {
      if (i === 3 || !/database is locked/i.test(String(e))) throw e
      await Bun.sleep(300 * i + Math.random() * 500)
    }
  }
}
export const opencode: AdapterFactory = (opts) => retryLocked(() => start(opts))

const splitModel = (m?: string) => {
  const x = m?.match(/^([^/]+)\/(.+)$/)
  if (m && !x) throw new Error(`opencode model must be provider/model, got ${m}`)
  return x ? { providerID: x[1]!, id: x[2]! } : undefined
}
// opencode's model id as duckdock names it: provider/model, splitModel's inverse.
export const ocModelId = (m: { providerID?: string | null; id?: string | null }) => `${m.providerID}/${m.id}`
const modelRef = (m: { providerID: string; id: string }, effort?: string) => ({
  ...m,
  ...(effort && { variant: effort }),
})

// The binary's version, when it says: a v1 one is refused before its serve starts. Async and capped: hostd's loop
// keeps running meanwhile.
async function versionOf(o: { binary?: string; env?: Record<string, string> }) {
  const r = await runFile([o.binary ?? 'opencode', '--version'], { env: o.env, timeoutMs: 10_000 }).catch(() => null)
  return r?.code === 0 ? r.stdout.trim() : '' // not found or silent: serve's own start says so
}

// `opencode serve` on loopback with a random password: a private server, not the user's background service. url is
// set once it listens. spawned: its own process group, recorded so a hostd crash does not leave it running (it reads
// no stdin to notice). untrusted: OPENCODE_DISABLE_PROJECT_CONFIG skips the repo's opencode.json(c), .opencode,
// .claude and .agents and its AGENTS.md (checked in 2.0.32's source and against a real serve); the user's own config
// still loads.
async function serve(o: {
  binary?: string
  cwd: string
  env?: Record<string, string>
  signal?: AbortSignal
  spawned?: (pid: number) => () => void
  untrusted?: boolean
}) {
  const version = await versionOf(o)
  if (isV1(version)) throw new Error(NEEDS_V2(version))
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex')
  const p = Bun.spawn([o.binary ?? 'opencode', 'serve', '--port', '0', '--hostname', '127.0.0.1'], {
    cwd: o.cwd,
    env: {
      ...process.env,
      ...o.env,
      OPENCODE_SERVER_PASSWORD: password,
      ...(o.untrusted && { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }),
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
    detached: !!o.spawned,
  })
  const gone = o.spawned?.(p.pid)
  if (gone) void exitOf(p).then(gone)
  const s = {
    p,
    url: '',
    stderr: [] as string[], // the last lines, for start errors
    auth: { authorization: `Basic ${btoa(`opencode:${password}`)}` },
    loc: `location%5Bdirectory%5D=${encodeURIComponent(o.cwd)}`, // for the location-scoped GETs
    api: async (method: string, path: string, body?: unknown): Promise<unknown> => {
      const r = await fetch(`${s.url}${path}`, {
        method,
        headers: { ...s.auth, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!r.ok) throw new OpenCodeHttpError(`${method} ${path.split('?')[0]}: ${r.status} ${await r.text()}`, r.status) // whole: hostd cuts it once redacted
      const t = await r.text()
      return t ? JSON.parse(t) : null
    },
    // Kills serve; the error gains stderr's tail.
    async failed(e: unknown): Promise<never> {
      p.kill()
      await Promise.race([drained, Bun.sleep(1000)])
      const tail = s.stderr.join('\n')
      throw Object.assign(
        new Error(`${(e as Error).message}${tail ? `\n${tail}` : ''}`),
        (e as { resume?: true }).resume && { resume: true },
      )
    },
  }
  const drained = (async () => {
    const dec = new TextDecoder()
    // The last 5 non-blank lines, whole and untrimmed: hostd redacts them, and a cut or trim could split a secret.
    // ponytail: a line over 64 KB is dropped whole, to its newline, rather than cut.
    let part = '',
      skip = false
    const keep = (ls: string[]) => (s.stderr = [...s.stderr, ...ls.filter((l) => l.trim())].slice(-5))
    for await (const c of p.stderr) {
      const ls = (part + dec.decode(c, { stream: true })).split('\n')
      part = ls.pop()!
      if (skip && ls.length) ((skip = false), ls.shift()) // the dropped line's end
      if (skip || part.length > 64 << 10) ((part = ''), (skip = true))
      keep(ls)
    }
    keep([part])
  })()
  return s
}

// f with a short-lived serve, once it listens; killed once f settles, a failure with stderr's tail.
async function withServe<T>(o: Parameters<typeof serve>[0], f: (s: Awaited<ReturnType<typeof serve>>) => Promise<T>) {
  const s = await serve(o)
  try {
    s.url = await listening(s.p.stdout)
    return await f(s)
  } catch (e) {
    return s.failed(e)
  } finally {
    s.p.kill()
  }
}

export const listCommands: ListCommands = (o) =>
  retryLocked(() => withServe(o, (s) => readyCommands(() => s.api('GET', `/api/command?${s.loc}`))))

// GET /api/integration's providers: the env a key goes in, whether it has a login of its own (oauth, external), and
// what this env and opencode's own store connect.
export const opencodeProviders = (xs: OcIntegration[]): AgentProvider[] =>
  xs.map((x) => {
    const via = x.connections?.find((c) => c.type === 'env')?.name
    return {
      id: x.id,
      name: x.name,
      env: x.methods.flatMap((m) => (m.type === 'env' ? (m.names ?? []) : [])),
      login: x.methods.some((m) => m.type === 'oauth' || m.type === 'external'),
      ...(via && { via }),
      ...(x.connections?.some((c) => c.type !== 'env') && { saved: true }),
    }
  })
export const listProviders: ListProviders = (o) =>
  retryLocked(() =>
    withServe(o, async (s) =>
      opencodeProviders(
        parse(OC.integrations, await s.api('GET', `/api/integration?${s.loc}`), 'opencode integrations').data,
      ),
    ),
  )

export const listModels: ListModels = (o) =>
  retryLocked(() =>
    withServe(o, async (s) => {
      const [models, def, providers, agents] = await Promise.all([
        s.api('GET', `/api/model?${s.loc}`).then((j) => parse(OC.models, j, 'opencode models')),
        s.api('GET', `/api/model/default?${s.loc}`).then((j) => parse(OC.default, j, 'opencode default model')),
        s.api('GET', `/api/provider?${s.loc}`).then((j) => parse(OC.providers, j, 'opencode providers')),
        s
          .api('GET', `/api/agent?${s.loc}`)
          .then((j) => parse(OC.agents, j, 'opencode agents'))
          .catch(() => ({ data: [] })), // an agent list missing lists the models still
      ])
      return {
        models: opencodeModels(models.data, def.data, providers.data),
        options: opencodeAgentOptions(agents.data ?? []),
      }
    }),
  )

async function start(opts: AdapterStart): Promise<Adapter> {
  let model = splitModel(opts.model)
  let effort = opts.effort
  let agent = opts.options?.agent
  const srv = await serve({ ...opts, env: opencodeEnv(opts.env, opts.mcp, opts.servers), untrusted: !opts.trusted })
  const { p, auth, api } = srv
  let stopped = false
  const st = newState()
  const pending = new Map<string, Extract<OcEvent, { type: 'permission.asked' }>['data']>() // permission id -> the permission request
  const rules = opencodeRules(opts.permission, opts.readOnly)
  // "always" and "never" answers, never sent to opencode (it would store them in the session's rules, kept past a stop
  // and seen by a native resume): this adapter answers matching asks "once" or "reject" itself, until it stops.
  const grants: Grant[] = []
  // A session keeps the model it was last given, so "default" is sent as the model it stands for now.
  const setModel = async () => {
    const m =
      model ?? parse(OC.default, await api('GET', `/api/model/default?${srv.loc}`), 'opencode default model').data
    if (m)
      await api('POST', `/api/session/${st.sid}/model`, {
        model: modelRef({ providerID: m.providerID, id: m.id }, effort),
      })
  }
  const fail = (e: Error) => opts.emit({ type: 'error', message: `opencode: ${e.message}` })
  // back to the default: the one opencode lists first
  const defaultAgent = async () =>
    opencodeAgentOptions(parse(OC.agents, await api('GET', `/api/agent?${srv.loc}`), 'opencode agents').data ?? [])[0]
      ?.default ?? 'build'
  // an ask or a form goes back to its session: the chat's, or a sub-agent's
  const reply = (q: { id: string; sessionID?: string | null }, decision: 'once' | 'reject') =>
    api('POST', `/api/session/${q.sessionID ?? st.sid}/permission/${q.id}/reply`, { decision }).catch(fail)
  type Form = { fields: OcFormField[]; sessionID?: string | null }
  const forms = new Map<string, Form>() // asked forms by id
  const formAt = (id: string, f?: Form) => `/api/session/${f?.sessionID ?? st.sid}/form/${id}`
  const cancelForm = (id: string, f?: Form) => api('DELETE', formAt(id, f)).catch(fail)

  // Its MCP servers, read whole at the start and at each change serve announces. A failed read says nothing: the state
  // is a hint, not the chat's work.
  const mcpNow = () =>
    api('GET', `/api/mcp?${srv.loc}`)
      .then((j) => !stopped && opts.emit({ type: 'mcp', servers: opencodeMcp(parse(OC.mcp, j, 'opencode mcp').data) }))
      .catch(() => {})
  function onEvent(ev: OcEvent) {
    if (ev.type === 'mcp.status.changed') return void mcpNow()
    // Asked in bypass too: no permission prompt. A field duckdock cannot show (external: a url to open) cancels it.
    if (ev.type === 'form.created') {
      const f = ev.data.form
      if (!f.sessionID || !ours(st, f.sessionID)) return
      if (f.fields.some((x) => x.type === 'external')) return void cancelForm(f.id, f)
      forms.set(f.id, f)
      return opts.emit({ type: 'question', id: f.id, questions: formQuestions(f) })
    }
    // One duckdock did not answer (it forgets its own first) is closed: opencode's allow (its TUI's, a rule an
    // "always" added) as allowed, else unanswered.
    if (ev.type === 'permission.replied' || ev.type === 'form.replied' || ev.type === 'form.cancelled') {
      const id = ev.type === 'permission.replied' ? ev.data.requestID : ev.data.id
      if (!pending.delete(id) && !forms.delete(id)) return
      const allowed = ev.type === 'permission.replied' && ev.data.reply !== 'reject'
      return opts.emit({ type: 'ask_closed', id, ...(allowed && { allowed }) })
    }
    if (ev.type === 'permission.asked') {
      const q = ev.data
      if (!q.sessionID || !ours(st, q.sessionID)) return
      if (granted(grants, q, true)) return void reply(q, 'reject')
      if (opts.permission === 'bypass' || granted(grants, q)) return void reply(q, 'once')
      // Its own id: one tool call can ask more than once (shell checks external_directory, then shell).
      pending.set(q.id, q)
      const save = q.save?.length ? q.save : (q.resources ?? [])
      const always = save.length ? `${q.action} matching ${save.join(', ')} until this chat's agent stops` : undefined
      // duckdock's ticket_edit: its call's own arguments (the permission carries none), for hostd's read and the diff
      const args = q.action === 'duckdock_ticket_edit' ? st.inputs?.get(q.source?.id ?? '') : undefined
      const prefix = q.action === 'shell' ? shellPrefix(q.save) : undefined
      return opts.emit({
        type: 'approval_request',
        id: q.id,
        tool: q.action,
        // a shell ask's resources are its commands: as command, what the permission rules and the clients read
        input: args ?? {
          ...(q.action === 'shell' && q.resources?.length && { command: q.resources.join('\n') }),
          patterns: q.resources,
          metadata: q.metadata,
        },
        ...(always && { always }),
        ...(prefix && { prefix }),
      }) // whole: hostd fits it (fitAsk)
    }
    if (ev.type === 'session.tool.progress') {
      const shell = ev.data.metadata?.shellID
      if (typeof shell === 'string' && st.shells?.has(shell)) void tail(shell, ev.data.id)
    }
    for (const e of mapped(ev, st)) {
      opts.emit(e)
      if (e.type === 'error' && e.message === COMPACTION_LOOP)
        api('POST', `/api/session/${st.sid}/interrupt`).catch(fail)
    }
  }

  // A shell's output as it writes it, read from serve while the shell runs (no event carries it), as its call's output;
  // a background one's too, after its call's result. ponytail: one read a second a shell; a push, if serve gains one.
  // A failed read is tried again, 5 in a row end the tail; a shell serve no longer has (404) was removed: its task
  // stops (a foreground one's result says the rest).
  const tailing = new Set<string>()
  async function tail(shell: string, call: string) {
    if (tailing.has(shell)) return
    tailing.add(shell)
    let cursor = 0,
      failed = 0
    try {
      while (!stopped && !gone && st.shells?.has(shell) && failed < 5) {
        await Bun.sleep(1000)
        try {
          const o = parse(
            OC.shellOutput,
            await api('GET', `/api/shell/${shell}/output?${srv.loc}&cursor=${cursor}`),
            'opencode shell output',
          ).data
          if (o.output && st.shells?.has(shell)) opts.emit({ type: 'output', id: call, chunk: o.output })
          cursor = o.cursor
          failed = 0
        } catch (e) {
          if (/: 404 /.test((e as Error).message)) return shellStopped(shell)
          failed++
        }
      }
    } finally {
      tailing.delete(shell)
    }
  }
  // A shell removed (stopTask's, or gone from serve): its task ends as stopped; its exit after is no one's.
  function shellStopped(shell: string) {
    const task = st.shells?.get(shell)?.task
    st.shells?.delete(shell)
    if (task) opts.emit({ type: 'task', task: { ...task, status: 'stopped', endedAt: Date.now() } })
  }

  let gone = false
  const exit = (message: string) => {
    if (gone || stopped || !st.sid) return // before that, start fails instead
    gone = true
    p.kill()
    opts.emit({ type: 'exit', message })
  }
  // One cause, one message: serve's death also ends the event stream, so a stream end waits a second for serve's exit.
  const served = exitOf(p).then(() => 'opencode serve exited')
  void served.then(exit)

  try {
    const url = (srv.url = await listening(p.stdout))
    void (async () => {
      for await (const _ of p.stdout); // drain
    })()
    const events = await fetch(`${url}/api/event`, { headers: auth })
    if (!events.ok || !events.body) throw new Error(`GET /api/event: ${events.status}`)
    ;(async () => {
      const dec = new TextDecoder()
      let buf = ''
      for await (const chunk of events.body!) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const data = buf
            .slice(0, i)
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5))
            .join('\n')
          buf = buf.slice(i + 2)
          if (!data) continue // heartbeat comments
          let raw: unknown
          try {
            raw = JSON.parse(data)
            const ev = eventOf(raw, st)
            if (ev) onEvent(ev)
          } catch (e) {
            fail(e as Error) // one bad event must not end the stream
            // An ask not of its shape is still answered, refused, so opencode never waits on it.
            const p = ocPeek.safeParse(raw).data
            if (p?.type === 'permission.asked' && typeof p.data?.id === 'string')
              void reply({ id: p.data.id, sessionID: sessionOf(p) as string | undefined }, 'reject')
            if (p?.type === 'form.created' && typeof p.data?.form?.id === 'string')
              void cancelForm(p.data.form.id, { fields: [], sessionID: sessionOf(p) as string | undefined })
          }
        }
      }
    })()
      .catch(() => {})
      .finally(async () =>
        exit(await Promise.race([served, Bun.sleep(1000).then(() => 'opencode event stream ended')])),
      )
    void mcpNow() // the stream is open: a change after this read comes as its event
    if (opts.resume) {
      // Our rules replace the session's stored ones (and any grants opencode itself saved, e.g. from its own TUI).
      await api('PATCH', `/api/session/${opts.resume}`, { permissions: rules }).catch((e: Error) =>
        Promise.reject(Object.assign(e, { resume: true })),
      )
      st.sid = opts.resume
      await setModel()
      // the session keeps its last agent: set (or cleared) while the adapter was stopped, it is sent again
      await api('POST', `/api/session/${st.sid}/agent`, { agent: agent ?? (await defaultAgent()) }).catch(fail)
    } else {
      const s = await api('POST', '/api/session', {
        location: { directory: opts.cwd },
        permissions: rules,
        ...(model && { model: modelRef(model, effort) }),
        ...(agent && { agent }),
      })
      st.sid = parse(OC.created, s, 'opencode session').data.id
      // duckdock's instructions: a synthetic message at the session's start, not run on its own (resume: false).
      if (opts.instructions)
        await api('POST', `/api/session/${st.sid}/synthetic`, {
          text: opts.instructions,
          description: 'duckdock instructions',
          resume: false,
        })
    }
    st.limits = await api('GET', `/api/model?${srv.loc}`)
      .then((j) => opencodeLimits(parse(OC.models, j, 'opencode models').data))
      .catch(() => ({})) // without them no context is reported
  } catch (e) {
    stopped = true
    return srv.failed(e)
  }

  let chain: Promise<unknown> = Promise.resolve() // keeps prompts in order behind the checkpoint
  let listed: Promise<SlashCommand[]> | undefined
  // Waits for the location to load (readyCommands); a failure is not kept. Never tied to a send, so a cancel can't spoil it.
  const commands = () =>
    (listed = readyCommands(() => api('GET', `/api/command?${srv.loc}`)).catch(
      (e) => ((listed = undefined), Promise.reject(e)),
    ))
  // Sends in flight, their command-list wait included: interrupt and stop cancel them.
  let cancel = new AbortController()
  // The list, or [] once signal aborts; the send listens only while it waits.
  const unlessCancelled = async (list: Promise<SlashCommand[]>, signal: AbortSignal) => {
    if (signal.aborted) return []
    let end!: () => void
    const ended = new Promise<SlashCommand[]>((res) => (end = () => res([])))
    signal.addEventListener('abort', end)
    try {
      return await Promise.race([list, ended])
    } finally {
      signal.removeEventListener('abort', end)
    }
  }
  // A "/name" message waits for the list (a first one would otherwise beat the location's loading) and only a name
  // listed goes to /command. No list (no endpoint, an error, still loading past the bound): a plain prompt, as
  // before. Cancelled meanwhile: nothing is sent, and the turn it opened ends.
  const prompt = async (text: string, images: AdapterImage[] | undefined, signal: AbortSignal) => {
    const c = /^\/(\S+)\s*([\s\S]*)$/.exec(text)
    const cs = c
      ? await unlessCancelled(
          (listed ?? commands()).catch((): SlashCommand[] => []),
          signal,
        )
      : []
    if (signal.aborted) {
      if (st.busy && !stopped) ((st.busy = false), opts.emit({ type: 'turn_complete' }))
      return CANCELLED
    }
    if (c && cs.some((x) => x.name === c[1])) {
      return api('POST', `/api/session/${st.sid}/command`, { name: c[1], text: c[2], files: opencodeFiles(images) })
    }
    // Mid-turn, the prompt steers the running turn at its next step (opencode's default delivery).
    return api('POST', `/api/session/${st.sid}/prompt`, { text, files: opencodeFiles(images) })
  }
  const closeOnError = (e: Error) => {
    opts.emit(limitOrError(`opencode: ${e.message}`, { confirmed: e instanceof OpenCodeHttpError && e.status === 429 }))
    if (st.busy) ((st.busy = false), opts.emit({ type: 'turn_complete' }))
  }

  return {
    get agentSessionId() {
      return st.sid
    },
    send(text, images) {
      const signal = cancel.signal
      // took: the prompt posted; an interrupt before it sends nothing
      const took = (p: Promise<unknown>) =>
        quiet(
          p.then((r) => {
            if (r === CANCELLED) throw new Error('opencode: interrupted before the prompt was sent')
          }),
        )
      if (st.busy) {
        const p = chain.then(() => prompt(text, images, signal))
        chain = p.catch(fail)
        return took(p)
      }
      st.busy = true
      // No pre-tool hook in bypass, so the start checkpoint precedes the whole turn.
      const p = chain.then(() => opts.beforeTool()).then(() => prompt(text, images, signal))
      chain = p.catch(closeOnError)
      return took(p)
    },
    // The chat's turn; a sub-agent runs on in the background, as claude's do (stopTask stops one).
    async interrupt() {
      cancel.abort()
      cancel = new AbortController()
      const own = [...forms].filter(([, f]) => (f.sessionID ?? st.sid) === st.sid)
      await Promise.all(
        own.map(([id, f]) => (forms.delete(id), opts.emit({ type: 'ask_closed', id }), cancelForm(id, f))),
      )
      if (st.busy) await api('POST', `/api/session/${st.sid}/interrupt`)
    },
    // A sub-agent's background task (its session): its interrupted run ends the task as stopped.
    // A background shell: serve kills and removes it (its output file too), and its task ends as stopped.
    async mcpRestart(name) {
      await api('POST', `/api/experimental/mcp/${encodeURIComponent(name)}/connect?${srv.loc}`)
      await mcpNow()
    },
    async stopTask(id) {
      if (st.shells?.get(id)?.task) return (await api('DELETE', `/api/shell/${id}?${srv.loc}`), shellStopped(id))
      const sub = st.subs?.get(id)
      if (!sub) throw new Error(`opencode: no sub-agent ${id}`)
      if (sub.task.status === 'running') await api('POST', `/api/session/${id}/interrupt`)
    },
    answer(id, answers) {
      const f = forms.get(id)
      forms.delete(id)
      if (f)
        void (answers
          ? api('POST', `${formAt(id, f)}/reply`, { answer: formAnswer(f, answers) }).catch(fail)
          : cancelForm(id, f))
    },
    approve(id, decision) {
      const q = pending.get(id)
      pending.delete(id)
      if (!q) return
      if (decision === 'always' || decision === 'never')
        grants.push(
          ...(q.save?.length ? q.save : (q.resources ?? [])).map((pattern: string) => ({
            action: q.action,
            pattern,
            ...(decision === 'never' && { deny: true as const }),
          })),
        )
      void reply(q, replyOf(decision))
    },
    // A manual compaction runs as its own execution; its events end the turn.
    compact() {
      st.busy = true
      chain = chain.then(() => api('POST', `/api/session/${st.sid}/compact`, {})).catch(closeOnError)
    },
    commands,
    // The session's model and variant for the next turns.
    async configure(c) {
      model = splitModel(c.model)
      effort = c.effort
      await setModel()
      const next = c.options?.agent
      if (next !== agent) {
        await api('POST', `/api/session/${st.sid}/agent`, { agent: next ?? (await defaultAgent()) })
      }
      agent = next
    },
    async rename(title) {
      await api('PATCH', `/api/session/${st.sid}`, { title })
    },
    async stop() {
      stopped = true
      cancel.abort()
      // SIGTERM alone orphans a running shell tool (own process group); an interrupt ends it.
      if (st.busy) await api('POST', `/api/session/${st.sid}/interrupt`).catch(() => {})
      p.kill()
      await exitOf(p)
    },
  }
}

// opencode's serve, as the adapter runs it: the session (404: none) and its messages, oldest first, a page at a time.
// Shell runs, synthetic and system messages are skipped.
const CANCELLED = Symbol('cancelled') // prompt's: an interrupt came first, nothing was sent
const PAGE = 200 // the most the endpoint gives at once
async function opencodeSession(
  id: string,
  o: { binary?: string; env?: Record<string, string> },
): Promise<Found | null> {
  const s = await serve({ ...o, cwd: os.homedir(), untrusted: true })
  const path = `/api/session/${encodeURIComponent(id)}`
  let info
  try {
    s.url = await listening(s.p.stdout)
    info = await s.api('GET', path).then(
      (j) => parse(OC.session, j, 'opencode session'),
      (e: Error) => (/: 40[04] /.test(e.message) ? null : Promise.reject(e)),
    )
  } catch (e) {
    return s.failed(e)
  }
  const cwd = info?.data?.location?.directory
  if (!cwd) return (s.p.kill(), null)
  const steps = async () => {
    const all: OcMessage[] = []
    for (let cursor = ''; ;) {
      const r = parse(
        OC.messages,
        await s.api(
          'GET',
          `${path}/message?limit=${PAGE}&${cursor ? `cursor=${encodeURIComponent(cursor)}` : 'order=asc'}`,
        ),
        'opencode messages',
      )
      all.push(...r.data)
      if (r.data.length < PAGE || !r.cursor?.next) return all.flatMap(opencodeSteps)
      cursor = r.cursor.next
    }
  }
  return { cwd, title: info?.data?.title || undefined, steps, close: () => s.p.kill() }
}
function opencodeSteps(d: OcMessage): Step[] {
  if (d.type === 'user') return d.text ? [{ type: 'user', text: d.text }] : []
  if (d.type !== 'assistant') return []
  const steps: Step[] = d.model?.providerID ? [{ type: 'model', model: ocModelId(d.model) }] : []
  for (const part of d.content ?? []) {
    if (!OC_PARTS.has(part.type)) continue
    const c = parse(OC.part, part, 'opencode part')
    if (c.type === 'text' && c.text) steps.push({ type: 'assistant_text', text: c.text })
    else if (c.type === 'reasoning' && c.text) steps.push({ type: 'thinking', text: c.text })
    else if (c.type === 'tool') {
      const st = c.state ?? {}
      steps.push({ type: 'tool_call', id: c.id, name: c.name, input: st.input })
      // As the live mapping's ends: a shell's exit status, codemode's metadata.error.
      if (st.status === 'completed' || st.status === 'error')
        steps.push({
          type: 'tool_result',
          id: c.id,
          output: toolText(st.content) || st.error?.message || '',
          isError: st.status === 'error' || toolFailed(st.metadata),
        })
      if (c.name === 'todowrite' && st.status === 'completed' && !st.metadata?.error)
        steps.push(...(todosOf(st.input?.todos) as Step[])) // as the live mapping: once it applied
    }
  }
  return steps
}

// opencode's fork copies the messages before its `before`: the first user message after at (none: all of them).
// o.signal (in o) kills its serve.
export const fork: NonNullable<AdapterFactory['fork']> = (src, o) =>
  withServe({ ...o, untrusted: true }, async (s) => {
    const path = `/api/session/${encodeURIComponent(src.resume)}`
    let before: string | null = null,
      seen = false
    for (let cursor = ''; !before;) {
      const r = parse(
        OC.messages,
        await s.api(
          'GET',
          `${path}/message?limit=${PAGE}&${cursor ? `cursor=${encodeURIComponent(cursor)}` : 'order=asc'}`,
        ),
        'opencode messages',
      )
      for (const m of r.data) {
        if (seen && m.type === 'user' && m.id) before ??= m.id
        if (m.id === src.at) seen = true
      }
      if (r.data.length < PAGE || !r.cursor?.next) break
      cursor = r.cursor.next
    }
    if (!seen) throw new Error(`opencode session ${src.resume} has no message ${src.at}`)
    const id = parse(OC.created, await s.api('POST', `${path}/fork`, { before }), 'opencode fork').data.id
    // the fork stays in its source's directory; a move takes it to cwd from its next turn (a new workspace's)
    await s.api('POST', `/api/session/${encodeURIComponent(id)}/move`, { directory: o.cwd })
    return { resume: id }
  })

// opencode's stored sessions (import.ts): none to list; a rename is a session update through a short-lived server.
export const importer: AgentImport = {
  session: opencodeSession,
  rename: (id, title, o) =>
    withServe({ ...o, cwd: os.homedir(), untrusted: true }, (s) =>
      s.api('PATCH', `/api/session/${encodeURIComponent(id)}`, { title }),
    ),
}

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: opencode,
  fork,
  listModels,
  listCommands,
  usage: listUsage,
  providers: listProviders,
  importer,
}
