// What the agents over ACP (Agent Client Protocol) share: the process, the updates mapped to events, permissions.
import { capDiff, content, hunk } from '../lib/diff.ts'
import { limits } from '../node/limits.ts'
import { exitOf, killGroup } from '../node/proc.ts'
import {
  kindOf,
  MCP_UNASKED,
  type Adapter,
  type AdapterEvent,
  type AdapterImage,
  type AdapterStart,
  type ListUsage,
  type ApprovalDecision,
  type ContextUsage,
  type FileDiff,
  type Question,
  type SlashCommand,
  type TurnUsage,
} from '../protocol.ts'
import {
  ACP_UPDATES,
  acpPeek,
  acpResult,
  acpUpdateParams,
  type AcpModel,
  type AcpConfigOption,
  type AcpPromptResult,
  type AcpSession,
  type AcpUpdate,
} from '../schema/external/acp.ts'
import { parse } from '../schema/settings.ts'
import { heavyEnv } from './agent-mcp.ts'
import { editGuard, type EditRules } from './edit-guard.ts'
import { rpcLines, RpcReplyError } from './rpc.ts'
import { todosOf } from './todos.ts'
import { limitOrError, usageLimit } from './usage-limit.ts'

// An agent's CLI over ACP (Agent Client Protocol: JSON-RPC on stdio): one process and one session per chat, a
// session/prompt per turn. The agent's own parts come as AcpHooks (antigravity.ts is one).

// text, thought: the running message's streamed chunks; tools: calls shown, by id, with the output sent of each;
// servers: the MCP servers we gave.
export const newAcpState = (servers: string[] = []) => ({
  text: '',
  thought: '',
  block: 0, // the streamed blocks' number: a flush ends them, the next chunk starts the next
  tools: new Map<string, string>(),
  calls: new Map<string, AcpNamedTool>(), // a call's name and input, from its first update until it ends
  servers,
  commands: [] as SlashCommand[], // the agent's slash commands: it sends them before session/new answers, again as they change
})
export type AcpState = ReturnType<typeof newAcpState>
export type AcpToolCall = Extract<AcpUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>

// Updates of a prompt's turn: the first is the agent's receipt of the prompt.
const TURN: ReadonlySet<unknown> = new Set([
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
])

export type { AcpModel }
// A call's name as hostd reads it, with its input where that is not its rawInput.
export type AcpTool = string | { name: string; input: unknown }
// duckdock's model and effort as the agent's model id, from the models the session lists (id; undefined: the agent keeps
// its model), and back (of).
export interface AcpModelIds {
  id(model: string, effort: string | undefined, listed: AcpModel[]): string | undefined
  of(id: string, listed: AcpModel[]): string
}
export type AcpNamedTool = Exclude<AcpTool, string> & { unwrapped?: true }
const toolOf = (t: AcpTool, c: Omit<AcpToolCall, 'sessionUpdate'>): AcpNamedTool =>
  typeof t === 'string' ? { name: t, input: c.rawInput ?? {} } : { ...t, unwrapped: true }

// A call that changes files, by ACP's kind or its name.
const editCall = (c: Omit<AcpToolCall, 'sessionUpdate'>, name: string | undefined) =>
  c.kind === 'edit' || c.kind === 'delete' || c.kind === 'move' || (!!name && kindOf(name) === 'edit')

// The streamed message and thought, whole, once something else comes (a tool call, the turn's end).
export function flushAcp(st: AcpState): AdapterEvent[] {
  const out: AdapterEvent[] = []
  if (st.thought.trim()) out.push({ type: 'thinking', text: st.thought.trim() })
  if (st.text.trim()) out.push({ type: 'assistant_text', text: st.text.trimEnd() })
  if (st.text || st.thought) st.block++
  st.text = st.thought = ''
  return out
}

// Both texts' last newline is no line of its own.
const eol = (a: string, b: string): [string, string] =>
  a.endsWith('\n') && b.endsWith('\n') ? [a.slice(0, -1), b.slice(0, -1)] : [a, b]
// A finished call's diff: ACP's diff content is the whole file before and after (none before: a new file).
const diffOf = (c: Omit<AcpToolCall, 'sessionUpdate'>): FileDiff[] =>
  (c.content ?? []).flatMap((x) =>
    x.type === 'diff' && x.path && x.newText != null
      ? [
          x.oldText == null || (x.oldText === '' && x._meta?.details?.length) // grok's new file
            ? { path: x.path, write: true, hunks: content(x.newText, '+') }
            : {
                path: x.path,
                hunks: x._meta?.details?.length
                  ? x._meta.details.map((d) => hunk(...eol(d.old_string, d.new_string), d.old_line ?? 0))
                  : [hunk(...eol(x.oldText, x.newText), 1)],
              },
        ]
      : [],
  )

// One session/update's params as events; none for an update duckdock does not read. A bad one throws. label: the
// agent's CLI in the error; name: a call's tool name as hostd reads it.
export function mapAcpUpdate(
  params: unknown,
  st: AcpState,
  label: string,
  name: (c: Omit<AcpToolCall, 'sessionUpdate'>) => AcpTool,
  onDone?: (u: AcpToolCall) => void,
  own: Pick<AcpHooks, 'toolOutput' | 'tasks' | 'calls'> & {
    onCall?: (u: AcpToolCall, first?: AcpNamedTool) => void
  } = {}, // first: at a call's first update
): AdapterEvent[] {
  if (!ACP_UPDATES.has(acpPeek.safeParse(params).data?.update?.sessionUpdate)) return []
  let u = parse(acpUpdateParams, params, `${label} session/update`).update
  switch (u.sessionUpdate) {
    // each chunk also as it comes (a delta of the block), the block whole at its flush; a block of blanks so far sends
    // nothing (its flush shows nothing to replace it), then all it held with its first word
    case 'agent_message_chunk': {
      const out = st.thought.trim() ? flushAcp(st) : [],
        was = st.text
      st.text += u.content.text ?? ''
      const chunk = was.trim() ? st.text.slice(was.length) : st.text
      return chunk.trim() || was.trim() ? [...out, { type: 'delta', kind: 'text', id: `${st.block}:t`, chunk }] : out
    }
    case 'agent_thought_chunk': {
      const out = st.text.trim() ? flushAcp(st) : [],
        was = st.thought
      st.thought += u.content.text ?? ''
      const chunk = was.trim() ? st.thought.slice(was.length) : st.thought
      return chunk.trim() || was.trim()
        ? [...out, { type: 'delta', kind: 'thinking', id: `${st.block}:h`, chunk }]
        : out
    }
    case 'user_message_chunk':
      return []
    case 'usage_update':
      return [{ type: 'context', used: u.used, window: u.size }]
    case 'session_info_update':
      return u.title ? [{ type: 'title', title: u.title }] : []
    case 'current_mode_update':
      return [{ type: 'plan', on: isPlanMode(u.currentModeId) }]
    case 'config_option_update':
      return [] // read by the adapter (AcpHooks.facts)
    case 'plan':
      return [...flushAcp(st), ...todosOf(u.entries)]
    case 'available_commands_update':
      st.commands = u.availableCommands.map((c) => ({
        name: c.name,
        description: c.description ?? '',
        ...(c.input?.hint && { argumentHint: c.input.hint }),
      }))
      return []
  }
  if (own.calls) {
    const known = own.calls.update(u)
    if (!known) return []
    u = known
  }
  const out = flushAcp(st),
    id = u.toolCallId
  const first = st.tools.has(id) ? undefined : toolOf(name(u), u)
  own.onCall?.(u, first)
  if (first) st.calls.set(id, first)
  else if (todoInput(u.rawInput)) {
    const c = st.calls.get(id)
    if (c) st.calls.set(id, { ...c, input: u.rawInput })
  }
  if (first) {
    const { name: tool, input } = first
    st.tools.set(id, '')
    const locations = u.locations?.map((l) => ({ path: l.path, ...(l.line != null && { line: l.line }) })) ?? []
    out.push({
      type: 'tool_call',
      id,
      name: tool,
      input,
      kind: kindOf(tool),
      ...(locations.length && { locations }),
    })
  }
  const output = (u.content ?? [])
    .flatMap((x) => (x.type === 'content' && x.content?.text ? [x.content.text] : []))
    .join('\n')
  // A running call's content so far (ACP's update replaces it whole) goes as its output: what it gained. Content that
  // does not extend what went (a rewrite) sends nothing, as output only appends; later gains follow it.
  if (u.status !== 'completed' && u.status !== 'failed') {
    if (u.status == null && u._meta?.['x.ai/tool']) return out // grok's title for the call, not its output
    const was = st.tools.get(id)!
    if (output.length > was.length && output.startsWith(was))
      out.push({ type: 'output', id, chunk: output.slice(was.length) })
    if (output) st.tools.set(id, output)
    return out
  }
  st.tools.delete(id)
  const named = st.calls.get(id)
  st.calls.delete(id)
  const isError = u.status === 'failed'
  if (!isError) onDone?.(u)
  const text = output || own.toolOutput?.(u) || ''
  const list = !isError && named ? own.tasks?.(named.name, named.input) : undefined
  return [
    ...out,
    { type: 'tool_result', id, output: text, isError, ...(!isError && capDiff(diffOf(u))) },
    ...(list ? todosOf(list) : []),
  ]
}

// grok's todo_write input. A later update that is not one must not replace the input kept from the first.
const todoInput = (v: unknown): v is { todos: unknown[] } =>
  !!v && typeof v === 'object' && Array.isArray((v as { todos?: unknown }).todos)

// A turn's prompt blocks: text (if non-empty, or when there are no images), then ACP image blocks (base64).
export const acpPrompt = (text: string, images?: AdapterImage[]) => [
  ...(text || !images?.length ? [{ type: 'text' as const, text }] : []),
  ...(images ?? []).map((i) => ({ type: 'image' as const, mimeType: i.mime, data: i.data })),
]

// The chat's MCP servers as ACP's stdio servers: duckdock's, then the project's.
const acpServers = (o: Pick<AdapterStart, 'mcp' | 'servers'>) =>
  [...(o.mcp ? [['duckdock', o.mcp] as const] : []), ...Object.entries(o.servers ?? {})].map(([name, s]) => ({
    name,
    command: s.command,
    args: s.args,
    env: Object.entries(s.env).map(([k, value]) => ({ name: k, value })),
  }))

// A plan mode's proposals the agent writes as files (agy's artifacts): note sees each finished edit while plan mode is
// on; proposal is the latest of the turn; reset forgets all at plan mode's end.
export interface AcpPlanNotes {
  note(u: AcpToolCall): void
  proposal: { id: string; text: string } | undefined
  reset(): void
}

// What an agent's request beyond ACP may ask of the human. done is called once, at once on the answer (a stop's
// session/close must not overtake it): null once the turn is interrupted or the chat stops.
export interface AcpAsk {
  questions(qs: Question[], done: (answers: string[][] | null) => void): void
  // The plan's approval (ExitPlanMode): allowed, the chat is in work mode. message: the human's words with a refusal.
  plan(plan: string, done: (a: { allow: boolean; message?: string } | null) => void): void
}

// ACP's ids for a plan mode: its short one, or its address with the id after the #.
export const isPlanMode = (id: string) => /(^|#)plan$/.test(id)

// What a session says of its modes and models. option: the config option that sets it (session/set_config_option);
// none: session/set_mode, session/set_model. plan, work: the modes' ids, none where the agent has no such mode.
export interface AcpFacts {
  modes: { plan?: string; work?: string; now?: string; option?: string }
  models: { listed: AcpModel[]; now?: string; option?: string }
}
// An agent whose calls come in parts. update: a call's update with all said of the call so far; undefined: its first
// one, whose input is still to come. ask: a permission's call, completed the same way.
export interface AcpCalls {
  update(u: AcpToolCall): AcpToolCall | undefined
  ask(c: Omit<AcpToolCall, 'sessionUpdate'>): Omit<AcpToolCall, 'sessionUpdate'>
}

// An ACP agent's own parts. name: its errors' prefix; label: its CLI in messages; argv: its ACP server; meta:
// session/new's and session/resume's _meta; toolName: a call's tool as hostd reads it; effort: the
// session/set_config_option configId of the effort; model: an agent whose effort is part of its model id (no effort then);
// modes: its plan and work modes' ids, or facts: they and its models as each session says them, its work mode then set at
// every start; resume: how it takes a session back (undefined: it cannot), session/resume by default; signIn: an error
// that means a sign-in is due, as the human reads it; preface: a text beside each process's first prompt; title: the
// agent's name of the session as the chat shows it; planNotes: its plan proposals; quota: its text that ends a turn out of quota; broken: its text that ends a turn because the
// process cannot run another (the turn is an exit, not a turn_complete); limitReset: when a limit with no reset of its own
// ends (null: unknown); env: over the chat's own; edits: it
// asks before each edit (edit-guard.ts): plan mode asks the human for each, bypass or not (else it refuses them), one that
// ran unasked stops the turn; request: answers its request beyond ACP (true: one of its); initialized: reads initialize's
// result; toolOutput: a call's, where it is not ACP's; usage: a prompt result's model, usage and context, where they are
// not ACP's; textEnd: a notification other than session/update that ends the buffered message and thought, and a turn the
// agent began itself (ownTurn: the notification that begins one). The prompt's result still ends the prompt's turn. steer:
// the request that puts a text into the running turn; without it a send waits for the turn's end.
interface AcpHooks {
  name: string
  label: string
  argv: (o: AdapterStart) => string[]
  meta: (o: AdapterStart) => object | undefined
  toolName: (c: Omit<AcpToolCall, 'sessionUpdate'>, st: AcpState, unwrapped?: AcpNamedTool) => AcpTool
  effort?: string
  model?: AcpModelIds
  modes?: { plan: string; work: string }
  facts?: (r: Pick<AcpSession, 'modes' | 'models' | 'configOptions'>) => AcpFacts
  resume?: () => 'session/resume' | 'session/load' | undefined
  signIn?: (e: Error) => Error | undefined
  preface?: (o: AdapterStart) => string | undefined
  title?: (title: string) => string
  calls?: AcpCalls
  planNotes?: (st: AcpState) => AcpPlanNotes
  quota?: RegExp
  broken?: RegExp
  limitReset: (o: AdapterStart, model: string | undefined) => Promise<number | null>
  env?: Record<string, string>
  request?: (method: string, params: unknown, ask: AcpAsk, reply: (result: object) => void) => true | void
  initialized?: (result: unknown) => void
  edits?: EditRules
  toolOutput?: (c: Omit<AcpToolCall, 'sessionUpdate'>) => string | undefined
  // A finished call's task list, the whole of it (grok's todo_write). Absent: this call is not one.
  tasks?: (name: string, input: unknown) => unknown[] | undefined
  usage?: (
    result: AcpPromptResult,
    model: string | undefined,
  ) => { model?: string; usage?: TurnUsage[]; context?: ContextUsage; costUsd?: number }
  textEnd?: (method: string, params: unknown) => boolean
  ownTurn?: (method: string, params: unknown) => boolean
  steer?: (sessionId: string, text: string, images?: AdapterImage[]) => { method: string; params: object }
}

const CANCEL_MS = 10_000
const COMMAND = /^\/[\w.:-]+(\s|$)/

export async function acpAdapter(start: AdapterStart, h: AcpHooks): Promise<Adapter> {
  const opts = { ...start } // configure changes its permission
  const p = Bun.spawn(h.argv(opts), {
    cwd: opts.cwd,
    env: heavyEnv(opts.heavy, { ...process.env, ...opts.env, ...h.env }),
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: !!opts.spawned,
  })
  const gone = opts.spawned?.(p.pid)
  let errTail = ''
  void (async () => {
    const dec = new TextDecoder()
    for await (const c of p.stderr) errTail = (errTail + dec.decode(c, { stream: true })).slice(-2000)
  })()
  const fail = (m: string) => ({ type: 'error' as const, message: `${h.name}: ${m}` })
  let ended: string | null = null, // why the agent is gone
    stopped = false,
    up = false // the session is ours: an exit from here on is an exit event
  const why = () => errTail.trim().split('\n').at(-1)
  const call = (method: string, params: unknown) =>
    ended ? Promise.reject(new Error(ended)) : rpc.call(method, params).finally(alive)
  // A start with no message from the agent for limits.acpStartMs ends: a hung agent would hold the chat for good.
  let silence: Timer | undefined,
    starting = true
  const alive = () => {
    clearTimeout(silence)
    if (!starting || stopped) return
    silence = setTimeout(() => {
      const last = why()
      ended = `no answer for ${limits.acpStartMs / 1000} s${last ? `: ${last}` : ''}`
      rpc.fail(ended)
      void killHard()
    }, limits.acpStartMs)
  }

  const st = newAcpState(acpServers(opts).map((s) => s.name))
  const guard = h.edits && editGuard(h.edits)
  const toolName = (c: Omit<AcpToolCall, 'sessionUpdate'>) => h.toolName(c, st, guard?.unwrapped(c.toolCallId))
  const notes: AcpPlanNotes = h.planNotes?.(st) ?? { note() {}, proposal: undefined, reset() {} }
  let sessionId = opts.resume ?? ''
  let model = opts.model,
    agentModel: string | undefined, // the id the agent runs (h.model's id of model and effort)
    listed: AcpModel[] = [],
    effort = opts.effort,
    plan = !!opts.plan || !!opts.readOnly, // read-only: plan mode, its writes refused
    replaying = false, // session/load sends the chat so far again
    preface = h.preface?.(opts)
  let prefaced = false // the running prompt has it
  let facts: AcpFacts = { modes: h.modes ?? {}, models: { listed: [] } }
  let wanted = plan // the mode the human is in or asked for; the agent's own word ends no plan of one that asks (h.edits)
  let modes = 0
  const setMode = (on: boolean) => {
    wanted = on
    const n = ++modes,
      m = facts.modes,
      id = on ? m.plan : m.work
    const set = id
      ? m.option
        ? call('session/set_config_option', { sessionId, configId: m.option, value: id })
        : call('session/set_mode', { sessionId, modeId: id })
      : on
        ? Promise.reject(new Error(`${h.name} has no plan mode; turn plan mode off in this chat`))
        : m.plan
          ? Promise.reject(new Error(`${h.name} names no mode to work in after its plan mode`))
          : Promise.resolve() // no modes at all
    return set.catch((e: Error) => {
      if (n === modes) wanted = plan // no later switch
      throw e
    })
  }
  const setModel = (id: string) =>
    facts.models.option
      ? call('session/set_config_option', { sessionId, configId: facts.models.option, value: id })
      : call('session/set_model', { sessionId, modelId: id })
  const planOff = () => notes.reset()
  let queue = Promise.resolve(),
    turn = Promise.resolve(), // the written prompt's: settles with its response, never rejects
    prompting = false, // a prompt is written and its response has not come, or the agent's own turn runs
    ownEnd: (() => void) | undefined, // ends the agent's own turn (AcpHooks.ownTurn)
    steeredIn = false, // a text went into the last prompt's turn
    halted = false, // the human stopped that turn: one the agent then begins for the text is stopped too
    cancelling = false, // its session/cancel is sent
    waiting = 0, // this epoch's sends not written yet
    epoch = 0 // sends queued before an interrupt or stop are dropped
  // The written prompt's send, settled by the agent's first event of its turn: a turn that ends first rejects it.
  let heard: PromiseWithResolvers<void> | null = null
  // Permission asks open in the chat, by approval id (the call's and the request's: a call may ask twice): null answers cancelled (an interrupt, a stop).
  const asks = new Map<string, (d: ApprovalDecision | null, message?: string) => void>()
  // A request's id in the chat: the agent numbers its requests from the start in each process, 1 and "1" are two ids.
  const run = crypto.randomUUID(),
    askId = (id: number | string) => `${run}:${JSON.stringify(id)}`
  const asked = new Map<string, (a: string[][] | null) => void>() // its questions open in the chat

  const received = () => {
    if (!heard) return
    heard.resolve()
    heard = null
    if (prefaced) preface = undefined
    opts.emit({ type: 'turn_started' })
  }
  const notePlan = (u: AcpToolCall) => {
    if (!h.planNotes || !plan || opts.readOnly || (u.kind !== 'edit' && kindOf(toolOf(toolName(u), u).name) !== 'edit'))
      return
    notes.note(u)
  }
  const now = () => ({ asks: opts.permission !== 'bypass' || plan, plan })
  const ownFile = (f: string) => h.edits!.own(f, sessionId, opts)
  // The last word of a turn with unasked edits; hostd holds the chat's queue for the human on it.
  const told = () => {
    const files = guard?.tell(ownFile) ?? []
    if (!files.length) return []
    return [
      { ...fail(`edited ${files.join(', ')} without your approval, so duckdock stopped it`), hold: true as const },
    ]
  }
  const checkEdit = (e: AdapterEvent) => {
    if (e.type !== 'tool_result' || !guard?.ended(e, ownFile)) return
    if (!prompting) for (const x of told()) opts.emit(x) // after its turn: no turn's end tells it
    if (!cancelling) void adapter.interrupt()
  }
  // An agent with facts says its mode, by itself or after duckdock set it. Only the human ends a plan, and its work mode is
  // the one that asks: another that it takes goes back.
  const onMode = (id: string | undefined) => {
    if (id === undefined || starting) return // at its start: before duckdock set the chat's
    if (isPlanMode(id)) return void (plan || onPlan(true))
    const back = wanted || !!opts.readOnly
    if (!back && plan) onPlan(false)
    if (back || (facts.modes.work && id !== facts.modes.work))
      void setMode(back).catch((x: Error) => opts.emit(fail(x.message)))
  }
  const onPlan = (on: boolean) => {
    if (!on && (opts.readOnly || (h.edits && wanted)))
      // plan mode stays, whatever the agent switched
      return void setMode(true).catch((x: Error) => opts.emit(fail(x.message)))
    plan = wanted = on
    if (!plan) planOff()
    opts.emit({ type: 'plan', on })
  }
  function onUpdate(params: unknown) {
    const kind = acpPeek.safeParse(params).data?.update?.sessionUpdate
    if (replaying && kind !== 'available_commands_update') return
    if (kind === 'config_option_update' || (h.facts && kind === 'current_mode_update')) {
      const u = h.facts && acpUpdateParams.safeParse(params).data?.update
      if (u?.sessionUpdate === 'config_option_update')
        onMode(h.facts!({ configOptions: u.configOptions as AcpConfigOption[] }).modes.now)
      else if (u?.sessionUpdate === 'current_mode_update') onMode(u.currentModeId)
      return
    }
    // The prompt's receipt: its turn's first update (an agent echoes the prompt first), not one a set_* left behind.
    if (TURN.has(kind)) received()
    let es: AdapterEvent[]
    try {
      es = mapAcpUpdate(params, st, h.label, toolName, notePlan, {
        toolOutput: h.toolOutput,
        tasks: h.tasks,
        calls: h.calls,
        onCall: (u, first) => guard?.call(u, first, editCall(u, first?.name), now()),
      })
    } catch (e) {
      return opts.emit(fail((e as Error).message))
    }
    for (const e of es) {
      if (e.type === 'plan') {
        onPlan(e.on)
        continue
      }
      if (e.type === 'title' && h.title) e.title = h.title(e.title)
      opts.emit(e)
      checkEdit(e)
    }
  }
  function onPermission(id: number | string, params: unknown) {
    const r = parse(acpResult.permission, params, `${h.label} session/request_permission`),
      aid = `${r.toolCall.toolCallId}:${askId(id)}`,
      asking = h.calls?.ask(r.toolCall) ?? r.toolCall,
      named = toolOf(toolName(asking), asking),
      { name: tool, input } = named,
      editTool = editCall(asking, tool),
      leaves = !!h.facts && plan && asking.kind === 'switch_mode' // it ends its plan
    // "always" and "never" go as once where the agent offers only allow_once and reject_once (it remembers nothing).
    // Written at once: a stop's session/close must not overtake it.
    const reply = (d: ApprovalDecision | null) => {
      const allow = d === 'allow' || d === 'always'
      if (leaves && allow) onPlan((wanted = false))
      guard?.approval(r.toolCall.toolCallId, allow ? 'allowed' : 'refused')
      const o =
        d
        && (r.options.find((x) => x.kind === (allow ? 'allow_once' : 'reject_once'))
          ?? r.options.find((x) => x.kind.startsWith(allow ? 'allow' : 'reject')))
      write({ id, result: { outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } } })
    }
    guard?.call(r.toolCall, named, editTool, now()) // it may ask before the first update
    guard?.approval(r.toolCall.toolCallId, 'pending')
    if (cancelling || stopped) return reply(null) // the interrupted prompt's last asks
    // a read-only chat allows duckdock's reads alone; plan mode refuses edits, or asks the human for
    // each (h.edits); bypass allows the rest.
    const read = !!opts.mcp && MCP_UNASKED.some((t) => tool === `mcp__duckdock__${t}`)
    if (read) return reply('allow')
    if (opts.readOnly || (plan && editTool && !h.edits)) return reply('deny')
    const hidden = editTool && guard?.hidden(r.toolCall, input, opts.cwd)
    if (hidden) {
      opts.emit(fail(`refused an edit that ${hidden}`))
      return reply('deny')
    }
    const human = plan && (editTool || leaves)
    if (opts.permission === 'bypass' && !human)
      return reply(opts.denied?.check({ id: aid, tool, input }) ? 'deny' : 'allow')
    asks.set(aid, reply)
    opts.emit({ type: 'approval_request', id: aid, tool, input, ...(human && { human }) })
  }

  // The asks of one request beyond ACP. A read-only chat's human is not asked for a plan: it is never approved.
  const askOf = (aid: string): AcpAsk => ({
    questions(questions, done) {
      if (cancelling || stopped) return done(null)
      asked.set(aid, done)
      opts.emit({ type: 'question', id: aid, questions })
    },
    plan(text, done) {
      if (cancelling || stopped || opts.readOnly) return done(null)
      asks.set(aid, (d, message) => {
        if (!d) return done(null)
        const allow = d === 'allow' || d === 'always'
        if (allow) {
          plan = wanted = false
          planOff()
        }
        done({ allow, ...(message && { message }) }) // the agent says its new mode
      })
      opts.emit({ type: 'approval_request', id: aid, tool: 'ExitPlanMode', input: { plan: text } })
    },
  })
  const closeAsks = (emit: boolean) => {
    for (const m of [asks, asked])
      for (const [id, res] of m) (m.delete(id), res(null), emit && opts.emit({ type: 'ask_closed', id }))
  }

  const rpc = rpcLines(p, {
    label: h.label,
    jsonrpc: '2.0',
    quiet: true, // the agent gone: its exit says so
    chatter: true, // not a message: the agent's own chatter
    error: (method, m) => new Error(`${h.label} ${method}: ${m ?? 'failed'}`),
    request: (id, method, params) => {
      alive()
      if (method !== 'session/request_permission') {
        try {
          if (!h.request?.(method, params, askOf(`ask:${askId(id)}`), (result) => write({ id, result }))) return false
          return
        } catch (e) {
          opts.emit(fail((e as Error).message))
          return write({ id, error: { code: -32603, message: (e as Error).message } })
        }
      }
      try {
        onPermission(id, params)
      } catch (e) {
        opts.emit(fail((e as Error).message))
        write({ id, result: { outcome: { outcome: 'cancelled' } } })
      }
    },
    notification: (method, params) => {
      alive()
      if (method === 'session/update') onUpdate(params)
      else if (h.textEnd?.(method, params)) {
        for (const e of flushAcp(st)) opts.emit(e)
        ownEnd?.()
      } else if (!prompting && h.ownTurn?.(method, params)) {
        if (halted) write({ method: 'session/cancel', params: { sessionId } })
        else beginOwn()
        halted = false
      }
    },
    bad: (e) => opts.emit(fail(e.message)),
  })
  const { write, read } = rpc
  // its last messages first: the exit may land before the reader's last lines (a grandchild holding stdout open
  // waits a second at most)
  void exitOf(p).then(async (code) => {
    await Promise.race([read.catch(() => {}), Bun.sleep(1000)])
    gone?.()
    const last = why()
    ended ??= `${h.label} exited${code === null ? '' : ` with ${code}`}${last ? `: ${last}` : ''}`
    rpc.fail(ended)
    for (const m of [asks, asked]) m.clear() // none to answer
    ownEnd?.()
    if (up && !stopped) {
      for (const e of [...flushAcp(st), ...told()]) opts.emit(e) // what it said before it went
      opts.emit({ type: 'exit', message: ended })
    }
    guard?.clear()
  })
  const kill = () => killGroup(p.pid, 'SIGTERM', () => p.kill())
  // A process that ignores SIGTERM is killed after ms.
  const killHard = async (ms = 2000) => {
    kill()
    if (await Promise.race([exitOf(p).then(() => true), Bun.sleep(ms).then(() => false)])) return
    killGroup(p.pid, 'SIGKILL', () => p.kill('SIGKILL'))
    await exitOf(p)
  }

  // Initialised lazily (as claude.ts), so session.create and session.send return at once instead of blocking on the
  // agent and its MCP servers; a startup or resume failure arrives as an exit event.
  const ready = (async () => {
    try {
      alive()
      const init = await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
      h.initialized?.(init)
      if (stopped) return
      const meta = h.meta(opts)
      const params = { cwd: opts.cwd, mcpServers: acpServers(opts), ...(meta && { _meta: meta }) }
      // session/resume before session/load: it takes the session back without replaying it as updates
      const how = h.resume ? h.resume() : 'session/resume'
      if (opts.resume && !how)
        throw Object.assign(new Error(`${h.name} cannot take an earlier session back`), { resume: true })
      replaying = !!opts.resume && how === 'session/load'
      const r = opts.resume
        ? parse(
            acpResult.session,
            // resume: the agent answered that it cannot (an unknown id); one that exited said nothing of the session,
            // nor did one that waits for a sign-in
            (await call(how!, { sessionId: opts.resume, ...params }).catch((e: Error) =>
              Promise.reject(ended ? e : (h.signIn?.(e) ?? Object.assign(e, { resume: true }))),
            )) ?? {}, // session/load may answer null
            `${h.label} ${how}`,
          )
        : parse(acpResult.session, await call('session/new', params), `${h.label} session/new`)
      replaying = false
      if (stopped) return
      sessionId = r.sessionId ?? sessionId
      if (!sessionId) throw new Error(`${h.label} session/new: no sessionId`)
      facts = h.facts?.(r) ?? {
        modes: h.modes ?? {},
        models: { listed: r.models?.availableModels ?? [], now: r.models?.currentModelId ?? undefined },
      }
      listed = facts.models.listed
      const current = facts.models.now
      const want = model && (h.model ? h.model.id(model, effort, listed) : model)
      if (want && want !== current) await setModel(want)
      agentModel = want ?? current
      model ??= current
      if (model && h.model) model = h.model.of(model, listed)
      if (stopped) return
      if (effort && h.effort) await call('session/set_config_option', { sessionId, configId: h.effort, value: effort })
      if (stopped) return
      if (plan || opts.resume || (h.facts && facts.modes.work !== facts.modes.now)) await setMode(plan)
      if (stopped) return
      up = true
    } catch (e) {
      if (stopped) return
      stopped = true
      void killHard()
      const err: Error & { resume?: unknown } = h.signIn?.(e as Error) ?? (e as Error)
      opts.emit({ type: 'exit', message: err.message, ...(opts.resume && err.resume === true && { resume: true }) })
      throw err
    } finally {
      starting = false
      clearTimeout(silence)
    }
  })()
  ready.catch(() => {}) // callers chain on it; its failure emitted exit above

  const failedPrompt = async (err: Error) => {
    const failure = limitOrError(`${h.name}: ${err.message}`, {
      confirmed: err instanceof RpcReplyError && err.code === 429,
    })
    if (failure.type !== 'usage_limit') {
      const due = h.signIn?.(err)
      return due ? fail(due.message) : failure
    }
    if (failure.resetAt !== null) return failure
    try {
      const resetAt = await h.limitReset(opts, model)
      return resetAt === null ? failure : { ...failure, resetAt }
    } catch {
      return failure
    }
  }

  // The turn's end: its last streamed text first.
  const done = (...es: AdapterEvent[]) => {
    for (const e of [...flushAcp(st), ...es]) opts.emit(e)
    st.tools.clear()
    st.calls.clear()
  }
  const dropProposal = () => (notes.proposal = undefined)
  // A turn the agent began itself, as a text steered in after the last step of the turn it was for: cancelled, steered and
  // waited for as a prompt's.
  const beginOwn = () => {
    const over = Promise.withResolvers<void>()
    turn = over.promise
    prompting = true
    opts.emit({ type: 'turn_started' })
    ownEnd = () => {
      ownEnd = undefined
      prompting = cancelling = false
      dropProposal()
      if (!ended) done(...told(), { type: 'turn_complete', ...(model && { model }) }) // gone: its exit says so
      over.resolve()
    }
  }
  const adapter: Adapter = {
    get agentSessionId() {
      return sessionId || null
    },
    send(text, images, exitPlan) {
      const restorePlan = () => {
        if (exitPlan && plan && !opts.readOnly && !stopped) opts.emit({ type: 'plan', on: true })
      }
      if (exitPlan && prompting) {
        const err = new Error('finish the current turn before implementing the plan')
        restorePlan()
        opts.emit(fail(err.message))
        return Promise.reject(err)
      }
      const e = epoch
      waiting++
      // No pre-tool hook: the start checkpoint precedes the whole turn.
      const live = () => e === epoch && !stopped
      const took = Promise.withResolvers<void>()
      took.promise.catch(() => {}) // the caller's to observe; reported as events too
      const unheard = () => new Error(`${h.name}: interrupted before ${h.label} took the text`)
      // Into the running turn, in the order sent: false where none runs or the agent takes none, a refusal too: it goes
      // after the turn, as a command does (in a turn it would be plain text).
      const steered = async () => {
        if (!h.steer || !prompting || exitPlan || !live() || COMMAND.test(text)) return false
        waiting--
        const { method, params } = h.steer(sessionId, text, images)
        try {
          steeredIn = true
          await call(method, params)
          took.resolve()
        } catch (err) {
          if (err instanceof RpcReplyError) {
            if (live()) waiting++
            return false
          }
          took.reject(err) // the agent is gone: its exit says so
        }
        return true
      }
      let into = false
      queue = queue
        .then(() => ready)
        .then(async () => ((into = await steered()), into || turn))
        .then(() => (live() && !into ? opts.beforeTool() : undefined))
        .then(async () => {
          if (into) return
          if (!live()) {
            restorePlan()
            return took.reject(unheard())
          }
          if (exitPlan && plan && !opts.readOnly) {
            await setMode(false)
            plan = false
            planOff()
            if (!live()) return took.reject(unheard())
          }
          waiting--
          prompting = true
          steeredIn = halted = false
          dropProposal()
          heard = took
          const endPrompt = () => {
            prompting = cancelling = false
            dropProposal()
            heard?.reject(new Error(`${h.name}: the turn ended before ${h.label} took the text`))
            heard = null
          }
          // after the human's text, which an agent may name the session by; a command goes alone
          prefaced = !!preface && !COMMAND.test(text)
          const beside = prefaced ? [{ type: 'text' as const, text: preface }] : []
          turn = call('session/prompt', { sessionId, prompt: [...acpPrompt(text, images), ...beside] })
            .then(async (r) => {
              const result = parse(acpResult.prompt, r, `${h.label} session/prompt`),
                { stopReason, usage: u } = result
              // answered before any update: taken all the same, unless cancelled before the agent echoed it
              if (stopReason !== 'cancelled') received()
              const own = h.usage?.(result, model)
              if (own?.context) opts.emit({ type: 'context', ...own.context })
              model ??= own?.model // a resumed session may not say its model
              const tokens = u && {
                in: u.inputTokens,
                out: u.outputTokens,
                cacheRead: u.cachedReadTokens ?? 0,
                cacheWrite: u.cachedWriteTokens ?? 0,
              }
              const usage = own?.usage ?? (model && tokens && [{ model, tokens }])
              const proposal = stopReason === 'end_turn' && plan && !opts.readOnly ? notes.proposal : undefined
              const broken = stopped ? undefined : h.broken?.exec(st.text)?.[1]
              if (broken) {
                // stopped: no queued send writes to this process, and its exit is not a second exit event. The exit
                // goes out after the process is dead, so hostd's next start does not resume a session it still holds.
                st.text = ''
                endPrompt()
                stopped = true
                waiting = 0 // an interrupt meanwhile has no send to end: the exit ends the turn
                await killHard()
                return done(...told(), { type: 'exit', message: `${h.name}: ${broken}` })
              }
              // an agent may end a turn out of quota with its own text block (agy: "⚠ Individual quota reached. …")
              const quota = h.quota?.exec(st.text)?.[1]
              const limit = quota && usageLimit(`${h.name}: ${quota}`, { confirmed: true })
              if (limit) st.text = ''
              endPrompt()
              done(...(limit ? [limit] : []), ...told(), {
                type: 'turn_complete',
                ...(model && { model }),
                ...(own?.costUsd !== undefined && { costUsd: own.costUsd }),
                ...(usage && { usage }),
                ...(proposal && { proposal }),
              })
            })
            // the agent gone: its exit event says so
            .catch(async (err: Error) => {
              const failure = ended ? undefined : await failedPrompt(err)
              endPrompt()
              if (ended || !failure) done()
              else done(failure, ...told(), { type: 'turn_complete', ...(model && { model }) })
            })
        })
        .catch((err) => {
          restorePlan()
          took.reject(err)
          if (!live()) return
          waiting--
          opts.emit(fail(err.message))
          opts.emit({ type: 'turn_complete', ...(model && { model }) })
        })
      return took.promise
    },
    // session/cancel ends the prompt (stopReason cancelled), its turn_complete before a send queued meanwhile runs.
    // Sends still waiting on ready or their checkpoint go with it.
    async interrupt() {
      epoch++
      const w = waiting
      waiting = 0
      dropProposal()
      closeAsks(true)
      if (prompting) {
        cancelling = true
        halted = steeredIn
        write({ method: 'session/cancel', params: { sessionId } })
        // an agent that does not end the prompt is killed: its exit ends the turn, and hostd starts a new one
        if ((await Promise.race([turn.then(() => true), Bun.sleep(CANCEL_MS).then(() => false)])) === false) {
          kill()
          await turn
        }
      } else if (w) opts.emit({ type: 'turn_complete', ...(model && { model }) })
    },
    approve(id, decision, message) {
      const res = asks.get(id)
      asks.delete(id)
      res?.(decision, message)
    },
    answer(id, answers) {
      const res = asked.get(id)
      asked.delete(id)
      res?.(answers)
    },
    async configure(c) {
      await ready
      if (!up) throw new Error(ended ?? `${h.name}: stopped`)
      const target = h.model ? (c.model ?? model) : c.model // an effort of its own model's id: that model again
      const want = target && (h.model ? h.model.id(target, c.effort, listed) : target)
      if (want && want !== agentModel) await setModel(want)
      if (want) agentModel = want
      if (c.model) model = h.model?.of(c.model, listed) ?? c.model
      if (c.effort && c.effort !== effort && h.effort)
        await call('session/set_config_option', { sessionId, configId: h.effort, value: c.effort })
      effort = c.effort
      const on = !!c.plan || !!opts.readOnly
      if (on !== plan) await setMode(on)
      if (c.permission) opts.permission = c.permission // last: a refused change leaves it as the chat shows it
      plan = on
      if (!plan) planOff()
    },
    async commands() {
      await ready
      return st.commands
    },
    async stop() {
      stopped = true
      clearTimeout(silence)
      closeAsks(false)
      if (up && !ended) await Promise.race([call('session/close', { sessionId }).catch(() => {}), Bun.sleep(1000)])
      await killHard(5000)
    },
  }
  return adapter
}

// What one run of an agent's CLI prints, beside its ACP: stdout, stderr and the exit code.
export function outputOf(argv: string[], o: Parameters<ListUsage>[0]) {
  const p = Bun.spawn(argv, {
    cwd: o.cwd,
    env: { ...process.env, ...o.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
  })
  return Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
}
