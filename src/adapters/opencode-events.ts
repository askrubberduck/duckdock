// opencode's SSE events as adapter events.
import { applyPatch, capDiff, content, hunk, unified } from '../lib/diff.ts'
import { shownCommand } from '../lib/shell-words.ts'
import { type AdapterEvent, type BgTask, type FileDiff, kindOf, type TokenCounts, type Step } from '../protocol.ts'
import {
  oc as OC,
  OC_EVENTS,
  OC_PARTS,
  ocEvent,
  ocPeek,
  type OcEvent,
  type OcMessage,
} from '../schema/external/opencode.ts'
import { parse } from '../schema/settings.ts'
import { todosOf } from './todos.ts'
import { addTokens, ocTokens, zeroTokens } from './turn-usage.ts'
import { limitOrError } from './usage-limit.ts'

interface OpencodeState {
  sid: string
  seen: Set<string> // tool call ids / text parts already emitted
  tools: Map<string, string> // tool call id -> tool name (session.tool.input.started)
  todos?: Map<string, unknown> // todowrite call id -> its todos, applied once it succeeds
  inputs?: Map<string, Record<string, unknown> | null | undefined> // edit/write/apply_patch call id -> its input, for its diff when the result has none; an OWN_ARGS tool's for its ask
  cost?: number // this turn; none: a step of it came without
  by: Map<string, { tokens: TokenCounts; cost?: number }> // this turn's, per model of each billed step and compaction
  busy: boolean
  compactions: number // automatic ones since the last tool call this turn
  model?: string // provider/model of the last step
  limits: Record<string, number> // provider/model -> context window, from /api/model
  at?: string // this turn's last assistant message
  agentIn?: Map<string, Record<string, unknown> | null | undefined> // subagent call id -> its input (description, agent)
  // sub-agents by their session: a subagent call's (a background one: it runs past the call's result and the turn)
  // one map for the whole tree: a sub-agent's own sub-agents are the chat's too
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
// duckdock's own tools whose arguments hostd reads in an ask: opencode's ask carries none.
export const OWN_ARGS = /^duckdock_(ticket_edit|term_send|git_run|box_run)$/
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
export function spent(
  st: OpencodeState,
  d: {
    cost?: number | null
    tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } } | null
  },
  model = st.model,
) {
  const add = (n?: number) => (n === undefined || d.cost == null ? undefined : n + d.cost)
  st.cost = add(st.cost)
  if (!model) return
  const s = st.by.get(model) ?? { tokens: zeroTokens(), cost: 0 },
    t = d.tokens
  s.cost = add(s.cost)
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
export function eventOf(ev: unknown, st: OpencodeState): OcEvent | null {
  const p = ocPeek.safeParse(ev).data,
    own = sessionOf(p)
  // the chat's own shells alone; a shell's end names no session: one of the chat's is known by its id
  const mine =
    p?.type === 'shell.created'
      ? own === st.sid
      : p?.type === 'shell.exited'
        ? typeof p.data?.id === 'string' && !!st.shells?.has(p.data.id)
        : p?.type === 'mcp.status.changed' || p?.type === 'model.updated' || (typeof own === 'string' && ours(st, own))
  return p && OC_EVENTS.has(p.type) && mine ? parse(ocEvent, ev, 'opencode event') : null
}
export const sessionOf = (p?: {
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
export const ours = (st: OpencodeState, sid: string) => sid === st.sid || !!st.subs?.has(sid)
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
export function mapped(ev: OcEvent, st: OpencodeState): AdapterEvent[] {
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
      .filter((e) => SUB.has(e.type) || e.type === 'task')
      .map((e) => (e.type === 'task' ? e : ({ ...e, parent: sub.call } as AdapterEvent))),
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
  const subs = (st.subs ??= new Map())
  subs.set(sid, { call, st: { ...newState(sid, st.limits), subs }, task })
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
      if (kind === 'edit' || OWN_ARGS.test(name)) (st.inputs ??= new Map()).set(d.id, d.input)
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
      const usage = [...st.by].map(([model, { tokens, cost }]) => ({
        ...{ model, tokens },
        ...(cost !== undefined && { costUsd: cost }),
      }))
      const model = [...st.by.keys()].at(-1) ?? st.model
      out.push({
        type: 'turn_complete',
        ...(st.cost !== undefined && { costUsd: st.cost }),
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
// opencode's model id as duckdock names it: provider/model, splitModel's inverse.
export const ocModelId = (m: { providerID?: string | null; id?: string | null }) => `${m.providerID}/${m.id}`
export function opencodeSteps(d: OcMessage): Step[] {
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
