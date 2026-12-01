import { capDiff, content, hunk } from '../diff.ts'
import {
  AGY_UPDATES,
  agyArtifactInput,
  agyPeek,
  agyResult,
  agyUpdateParams,
  type AgyCreditsResult,
  type AgyUpdate,
  type AgyUsageResult,
} from '../external-schema.ts'
import { exitOf, killGroup } from '../hostd/proc.ts'
import {
  kindOf,
  MCP_READ_TOOLS,
  type AdapterEvent,
  type AdapterFactory,
  type AdapterImage,
  type AdapterStart,
  type AgentUsage,
  type ApprovalDecision,
  type FileDiff,
  type ListModels,
  type ListUsage,
  type ModelInfo,
  type UsageWindow,
  type AgentModule,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { AgentImport } from './import.ts'
import { rpcLines, RpcReplyError } from './rpc.ts'
import { todosOf } from './todos.ts'
import { limitOrError, limitReset, usageLimit } from './usage-limit.ts'

// Google Antigravity's CLI (agy) over ACP (`agy acp`, JSON-RPC on stdio): one process and one session per chat, a
// session/prompt per turn. session/new and session/resume take the chat's MCP servers and its project prompt.

// text, thought: the running message's streamed chunks; tools: calls shown, by id, with the output sent of each;
// servers: the MCP servers we gave.
export const newAgyState = (servers: string[] = []) => ({
  text: '',
  thought: '',
  block: 0, // the streamed blocks' number: a flush ends them, the next chunk starts the next
  tools: new Map<string, string>(),
  servers,
})
type AgyState = ReturnType<typeof newAgyState>

// agy names an MCP tool mcp_<server>_<tool>; ours go out as claude's mcp__<server>__<tool>, the name the clients and
// hostd read. The longest server that fits wins: a project server duckdock_ticket's get is never duckdock's
// ticket_get (asked unasked). Another server's (agy's own settings) keeps agy's name: its split is not known.
const toolName = (n: string, st: AgyState) => {
  const s = st.servers
    .filter((x) => n.startsWith(`mcp_${x}_`))
    .reduce<string | undefined>((a, x) => (a && a.length >= x.length ? a : x), undefined)
  return s ? `mcp__${s}__${n.slice(s.length + 5)}` : n
}
// Updates of a prompt's turn: the first is agy's receipt of the prompt.
const TURN: ReadonlySet<unknown> = new Set([
  'user_message_chunk',
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
])
type ToolCall = Extract<AgyUpdate, { sessionUpdate: 'tool_call' | 'tool_call_update' }>
const nameOf = (c: Omit<ToolCall, 'sessionUpdate'>, st: AgyState) => toolName(c.name ?? c.title ?? 'tool', st)

// The streamed message and thought, whole, once something else comes (a tool call, the turn's end).
export function flushAgy(st: AgyState): AdapterEvent[] {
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
// A finished call's diff: agy's diff content is the whole file before and after (none before: a new file).
const diffOf = (c: Omit<ToolCall, 'sessionUpdate'>): FileDiff[] =>
  (c.content ?? []).flatMap((x) =>
    x.type === 'diff' && x.path && x.newText != null
      ? [
          x.oldText == null
            ? { path: x.path, write: true, hunks: content(x.newText, '+') }
            : { path: x.path, hunks: [hunk(...eol(x.oldText, x.newText), 1)] },
        ]
      : [],
  )

// One session/update's params as events; none for an update duckdock does not read. A bad one throws.
export function mapAgyUpdate(params: unknown, st: AgyState, onDone?: (u: ToolCall) => void): AdapterEvent[] {
  if (!AGY_UPDATES.has(agyPeek.safeParse(params).data?.update?.sessionUpdate)) return []
  const u = parse(agyUpdateParams, params, 'agy session/update').update
  switch (u.sessionUpdate) {
    // each chunk also as it comes (a delta of the block), the block whole at its flush; a block of blanks so far sends
    // nothing (its flush shows nothing to replace it), then all it held with its first word
    case 'agent_message_chunk': {
      const out = st.thought.trim() ? flushAgy(st) : [],
        was = st.text
      st.text += u.content.text ?? ''
      const chunk = was.trim() ? st.text.slice(was.length) : st.text
      return chunk.trim() || was.trim() ? [...out, { type: 'delta', kind: 'text', id: `${st.block}:t`, chunk }] : out
    }
    case 'agent_thought_chunk': {
      const out = st.text.trim() ? flushAgy(st) : [],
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
      return [{ type: 'plan', on: u.currentModeId === 'plan' }]
    case 'plan':
      return [...flushAgy(st), ...todosOf(u.entries)]
  }
  const out = flushAgy(st),
    id = u.toolCallId,
    name = nameOf(u, st)
  if (!st.tools.has(id)) {
    st.tools.set(id, '')
    const locations = u.locations?.map((l) => ({ path: l.path, ...(l.line != null && { line: l.line }) })) ?? []
    out.push({
      type: 'tool_call',
      id,
      name,
      input: u.rawInput ?? {},
      kind: kindOf(name),
      ...(locations.length && { locations }),
    })
  }
  const output = (u.content ?? [])
    .flatMap((x) => (x.type === 'content' && x.content?.text ? [x.content.text] : []))
    .join('\n')
  // A running call's content so far (ACP's update replaces it whole) goes as its output: what it gained. Content that
  // does not extend what went (a rewrite) sends nothing, as output only appends; later gains follow it.
  if (u.status !== 'completed' && u.status !== 'failed') {
    const was = st.tools.get(id)!
    if (output.length > was.length && output.startsWith(was))
      out.push({ type: 'output', id, chunk: output.slice(was.length) })
    if (output) st.tools.set(id, output)
    return out
  }
  st.tools.delete(id)
  const isError = u.status === 'failed'
  if (!isError) onDone?.(u)
  return [...out, { type: 'tool_result', id, output, isError, ...(!isError && capDiff(diffOf(u))) }]
}

// `agy models`: "id\tName" lines (after a "Fetching…" line on stderr). The effort is part of the id.
const agyModels = (out: string): ModelInfo[] =>
  out.split('\n').flatMap((l) => {
    const [id, name] = l.split('\t')
    return id?.trim() && name?.trim() ? [{ id: id.trim(), name: name.trim(), efforts: [] }] : []
  })

export const listModels: ListModels = async (o) => {
  const p = Bun.spawn([o.binary ?? 'agy', 'models'], {
    cwd: o.cwd,
    env: { ...process.env, ...o.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
  })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code !== 0) throw new Error(err.trim().split('\n').at(-1) || `agy models exited with ${code}`)
  return { models: agyModels(out) }
}

const agyWindow = (w: string | null | undefined, fallback: string) =>
  w === '5h' ? '5h' : w === 'weekly' ? 'week' : w || fallback
const windowRank = (w: string) => (w === '5h' ? 0 : w === 'week' ? 1 : 2)
const shortGroup = (name: string) => name.replace(/\s+models$/i, '').trim()

// `agy -p /usage --output-format json` and `/credits` as AgentUsage. Remaining fractions invert to used percent;
// epoch 0 (untouched bucket's 1970-01-01T00:00:00Z) carries no reset time.
export function agyUsage(u: AgyUsageResult, c: AgyCreditsResult | null = null): Omit<AgentUsage, 'fetchedAt'> {
  const groups = (u.command?.data?.groups ?? []).filter((g) => g.buckets.some((b) => !b.disabled))
  const scoped = groups.length > 1
  const windows: UsageWindow[] = groups.flatMap((g) => {
    const scope = scoped ? shortGroup(g.name) : ''
    return g.buckets
      .filter((b) => !b.disabled)
      .map((b) => {
        const base = agyWindow(b.window, b.id || b.name || 'limit')
        const usedPercent =
          b.remaining_fraction == null ? null : Math.round(Math.min(1, Math.max(0, 1 - b.remaining_fraction)) * 100)
        const at = b.reset_time ? Date.parse(b.reset_time) : NaN
        return {
          rank: windowRank(base),
          win: {
            label: scope ? `${base}:${scope}` : base,
            usedPercent,
            resetsAt: at > 0 ? at : null,
            ...(usedPercent !== null && usedPercent >= 100 && { status: 'rejected' as const }),
          },
        }
      })
      .sort((a, b) => a.rank - b.rank)
      .map((x) => x.win)
  })
  const bal = c?.command?.data?.remaining_credits
  return {
    account: { kind: 'subscription' },
    windows,
    ...(typeof bal === 'number' && { credits: { balance: String(bal), source: 'antigravity' as const } }),
  }
}

async function agyPrint(o: Parameters<ListUsage>[0], cmd: string, env: Record<string, string | undefined>) {
  const p = Bun.spawn([o.binary ?? 'agy', '-p', cmd, '--output-format', 'json'], {
    cwd: o.cwd,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    signal: o.signal,
  })
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  if (code !== 0)
    throw new Error(err.trim().split('\n').at(-1) || out.trim().split('\n').at(-1) || `agy ${cmd} exited with ${code}`)
  return JSON.parse(out) as unknown
}

export const listUsage: ListUsage = async (o) => {
  const env: Record<string, string | undefined> = { ...process.env, ...o.env }
  if (env.GEMINI_API_KEY) return { account: { kind: 'apiKey' }, windows: [] }
  const [usageRaw, creditsRaw] = await Promise.all([
    agyPrint(o, '/usage', env),
    agyPrint(o, '/credits', env).catch(() => null),
  ])
  const u = parse(agyResult.usage, usageRaw, 'agy /usage')
  let c: AgyCreditsResult | null = null
  if (creditsRaw !== null) {
    try {
      c = parse(agyResult.credits, creditsRaw, 'agy /credits')
    } catch {}
  }
  return agyUsage(u, c)
}

// A turn's prompt blocks: text (if non-empty, or when there are no images), then ACP image blocks (base64).
export const agyPrompt = (text: string, images?: AdapterImage[]) => [
  ...(text || !images?.length ? [{ type: 'text' as const, text }] : []),
  ...(images ?? []).map((i) => ({ type: 'image' as const, mimeType: i.mime, data: i.data })),
]

// The chat's MCP servers as ACP's stdio servers: duckdock's, then the project's.
const agyServers = (o: Pick<AdapterStart, 'mcp' | 'servers'>) =>
  [...(o.mcp ? [['duckdock', o.mcp] as const] : []), ...Object.entries(o.servers ?? {})].map(([name, s]) => ({
    name,
    command: s.command,
    args: s.args,
    env: Object.entries(s.env).map(([k, value]) => ({ name: k, value })),
  }))

const CANCEL_MS = 10_000
const AGY_QUOTA = /^\s*⚠\s*(.*\bquota reached\b[^]*?)\s*$/i

export const antigravity: AdapterFactory = async (opts) => {
  const p = Bun.spawn([opts.binary ?? 'agy', 'acp'], {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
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
  let ended: string | null = null, // why agy is gone
    stopped = false,
    up = false // the session is ours: an exit from here on is an exit event
  const call = (method: string, params: unknown) =>
    ended ? Promise.reject(new Error(ended)) : rpc.call(method, params)

  const st = newAgyState(agyServers(opts).map((s) => s.name))
  let sessionId = opts.resume ?? ''
  let model = opts.model,
    effort = opts.effort,
    plan = !!opts.plan || !!opts.readOnly // read-only: plan mode, its writes refused
  // Plan artifacts written with RequestFeedback: true in the current plan mode; proposal holds the latest for this turn.
  const planPaths = new Set<string>()
  let proposal: { id: string; text: string } | undefined
  let queue = Promise.resolve(),
    turn = Promise.resolve(), // the written prompt's: settles with its response, never rejects
    prompting = false, // a prompt is written and its response has not come
    cancelling = false, // its session/cancel is sent
    waiting = 0, // this epoch's sends not written yet
    epoch = 0 // sends queued before an interrupt or stop are dropped
  // The written prompt's send, settled by agy's first event of its turn: a turn that ends first rejects it.
  let heard: PromiseWithResolvers<void> | null = null
  // Permission asks open in the chat, by approval id (the call's and the request's: a call may ask twice, and a new
  // agy numbers its requests from 1 again): null answers cancelled (an interrupt, a stop).
  const asks = new Map<string, (d: ApprovalDecision | null) => void>()

  const received = () => heard && (heard.resolve(), (heard = null), opts.emit({ type: 'turn_started' }))
  const notePlan = (u: ToolCall) => {
    if (!plan || opts.readOnly || (u.kind !== 'edit' && kindOf(nameOf(u, st)) !== 'edit')) return
    const input = agyArtifactInput.safeParse(u.rawInput).data
    const diff = u.content?.find((x) => x.type === 'diff')
    const path = input?.Path ?? diff?.path
    const fb = input?.ArtifactMetadata?.RequestFeedback
    if (fb === true && path) planPaths.add(path)
    else if (fb === false && path) planPaths.delete(path)
    if (fb === true || (fb == null && !!path && planPaths.has(path))) {
      const text = diff?.newText ?? input?.Content ?? ''
      if (text.trim()) proposal = { id: `plan:${u.toolCallId}`, text }
    }
  }
  function onUpdate(params: unknown) {
    // The prompt's receipt: its turn's first update (agy echoes the prompt first), not one a set_* left behind.
    if (TURN.has(agyPeek.safeParse(params).data?.update?.sessionUpdate)) received()
    let es: AdapterEvent[]
    try {
      es = mapAgyUpdate(params, st, notePlan)
    } catch (e) {
      return opts.emit({ type: 'error', message: `antigravity: ${(e as Error).message}` })
    }
    for (const e of es) {
      if (e.type === 'plan' && !e.on && opts.readOnly) {
        // read-only: plan mode stays, whatever the agent switched
        void call('session/set_mode', { sessionId, modeId: 'plan' }).catch((x: Error) =>
          opts.emit({ type: 'error', message: `antigravity: ${x.message}` }),
        )
        continue
      }
      if (e.type === 'plan') {
        plan = e.on
        if (!plan) (planPaths.clear(), (proposal = undefined))
      }
      opts.emit(e)
    }
  }
  function onPermission(id: number | string, params: unknown) {
    const r = parse(agyResult.permission, params, 'agy session/request_permission'),
      aid = `${r.toolCall.toolCallId}:${id}`,
      tool = nameOf(r.toolCall, st)
    // agy offers allow_once and reject_once: "always" and "never" go as once (agy remembers nothing). Written at
    // once: a stop's session/close must not overtake it.
    const reply = (d: ApprovalDecision | null) => {
      const allow = d === 'allow' || d === 'always'
      const o =
        d
        && (r.options.find((x) => x.kind === (allow ? 'allow_once' : 'reject_once'))
          ?? r.options.find((x) => x.kind.startsWith(allow ? 'allow' : 'reject')))
      write({ id, result: { outcome: o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' } } })
    }
    if (cancelling) return reply(null) // the interrupted prompt's last asks
    // a read-only chat allows duckdock's reads alone; plan mode refuses edits; bypass allows the rest.
    const editTool =
      r.toolCall.kind === 'edit'
      || r.toolCall.kind === 'delete'
      || r.toolCall.kind === 'move'
      || kindOf(tool) === 'edit'
    const read = !!opts.mcp && MCP_READ_TOOLS.some((t) => tool === `mcp__duckdock__${t}`)
    if (read) return reply('allow')
    if (opts.readOnly || (plan && editTool)) return reply('deny')
    if (opts.permission === 'bypass') return reply('allow')
    asks.set(aid, reply)
    opts.emit({ type: 'approval_request', id: aid, tool, input: r.toolCall.rawInput ?? {} })
  }

  const rpc = rpcLines(p, {
    label: 'agy',
    jsonrpc: '2.0',
    quiet: true, // agy gone: its exit says so
    chatter: true, // not a message: agy's own chatter
    error: (method, m) => new Error(`agy ${method}: ${m ?? 'failed'}`),
    request: (id, method, params) => {
      if (method !== 'session/request_permission') return false
      try {
        onPermission(id, params)
      } catch (e) {
        opts.emit({ type: 'error', message: `antigravity: ${(e as Error).message}` })
        write({ id, result: { outcome: { outcome: 'cancelled' } } })
      }
    },
    notification: (method, params) => {
      if (method === 'session/update') onUpdate(params)
    },
    bad: (e) => opts.emit({ type: 'error', message: `antigravity: ${e.message}` }),
  })
  const { write, read } = rpc
  // its last messages first: the exit may land before the reader's last lines (a grandchild holding stdout open
  // waits a second at most)
  void exitOf(p).then(async (code) => {
    await Promise.race([read.catch(() => {}), Bun.sleep(1000)])
    gone?.()
    const why = errTail.trim().split('\n').at(-1)
    ended = `agy exited${code === null ? '' : ` with ${code}`}${why ? `: ${why}` : ''}`
    rpc.fail(ended)
    if (!up || stopped) return
    for (const e of flushAgy(st)) opts.emit(e) // what it said before it went
    opts.emit({ type: 'exit', message: ended })
  })
  const kill = () => killGroup(p.pid, 'SIGTERM', () => p.kill())

  // Initialised lazily (as claude.ts), so session.create and session.send return at once instead of blocking on agy acp
  // and its MCP servers; a startup or resume failure arrives as an exit event.
  const ready = (async () => {
    try {
      await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
      if (stopped) return
      const params = {
        cwd: opts.cwd,
        mcpServers: agyServers(opts),
        ...(opts.instructions && { _meta: { antigravity: { systemPrompt: { append: opts.instructions } } } }),
      }
      // session/resume, not session/load: it takes the session back without replaying it as updates
      const r = opts.resume
        ? parse(
            agyResult.session,
            // resume: agy answered that it cannot (an unknown id); an agy that exited said nothing of the session
            await call('session/resume', { sessionId: opts.resume, ...params }).catch((e: Error) =>
              Promise.reject(ended ? e : Object.assign(e, { resume: true })),
            ),
            'agy session/resume',
          )
        : parse(agyResult.session, await call('session/new', params), 'agy session/new')
      if (stopped) return
      sessionId = r.sessionId ?? sessionId
      if (!sessionId) throw new Error('agy session/new: no sessionId')
      if (model && model !== r.models?.currentModelId) await call('session/set_model', { sessionId, modelId: model })
      else if (!model) model = r.models?.currentModelId ?? undefined
      if (stopped) return
      if (effort) await call('session/set_config_option', { sessionId, configId: 'thought_level', value: effort })
      if (stopped) return
      if (plan || opts.resume) await call('session/set_mode', { sessionId, modeId: plan ? 'plan' : 'default' })
      if (stopped) return
      up = true
    } catch (e) {
      if (stopped) return
      stopped = true
      kill()
      const err = e as Error & { resume?: unknown }
      opts.emit({ type: 'exit', message: err.message, ...(opts.resume && err.resume === true && { resume: true }) })
      throw e
    }
  })()
  ready.catch(() => {}) // callers chain on it; its failure emitted exit above

  const failedPrompt = async (err: Error) => {
    const failure = limitOrError(`antigravity: ${err.message}`, {
      confirmed: err instanceof RpcReplyError && err.code === 429,
    })
    const env = { ...process.env, ...opts.env }
    if (failure.type !== 'usage_limit' || failure.resetAt !== null || env.GEMINI_API_KEY) return failure
    try {
      const group = model?.startsWith('gemini-')
        ? 'gemini'
        : /^(?:claude|gpt)-/.test(model ?? '')
          ? 'claude and gpt'
          : null
      if (!group) return failure
      const raw = await agyPrint({ ...opts, signal: AbortSignal.timeout(5000) }, '/usage', env)
      const usage = parse(agyResult.usage, raw, 'agy /usage')
      const groups = usage.command?.data?.groups?.filter((g) => shortGroup(g.name).toLowerCase() === group)
      const { windows } = agyUsage({ command: { data: { groups } } })
      return { ...failure, resetAt: limitReset(windows) }
    } catch {
      return failure
    }
  }

  // The turn's end: its last streamed text first.
  const done = (...es: AdapterEvent[]) => {
    for (const e of [...flushAgy(st), ...es]) opts.emit(e)
    st.tools.clear()
  }
  return {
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
        opts.emit({ type: 'error', message: `antigravity: ${err.message}` })
        return Promise.reject(err)
      }
      const e = epoch
      waiting++
      // No pre-tool hook: the start checkpoint precedes the whole turn.
      const live = () => e === epoch && !stopped
      const took = Promise.withResolvers<void>()
      took.promise.catch(() => {}) // the caller's to observe; reported as events too
      queue = queue
        .then(() => ready)
        .then(() => turn)
        .then(() => (live() ? opts.beforeTool() : undefined))
        .then(async () => {
          if (!live()) {
            restorePlan()
            return took.reject(new Error('antigravity: interrupted before agy took the text'))
          }
          if (exitPlan && plan && !opts.readOnly) {
            await call('session/set_mode', { sessionId, modeId: 'default' })
            plan = false
            planPaths.clear()
            proposal = undefined
            if (!live()) return took.reject(new Error('antigravity: interrupted before agy took the text'))
          }
          waiting--
          prompting = true
          proposal = undefined
          heard = took
          const endPrompt = () => {
            prompting = cancelling = false
            proposal = undefined
            heard?.reject(new Error('antigravity: the turn ended before agy took the text'))
            heard = null
          }
          turn = call('session/prompt', { sessionId, prompt: agyPrompt(text, images) })
            .then((r) => {
              const { stopReason, usage: u } = parse(agyResult.prompt, r, 'agy session/prompt')
              // answered before any update: taken all the same, unless cancelled before agy echoed it
              if (stopReason !== 'cancelled') received()
              const tokens = u && {
                in: u.inputTokens,
                out: u.outputTokens,
                cacheRead: u.cachedReadTokens ?? 0,
                cacheWrite: u.cachedWriteTokens ?? 0,
              }
              const ready = stopReason === 'end_turn' && plan && !opts.readOnly ? proposal : undefined
              // agy ends a turn out of quota with its own text block: "⚠ Individual quota reached. … Resets in 18m4s."
              const quota = AGY_QUOTA.exec(st.text)?.[1]
              const limit = quota && usageLimit(`antigravity: ${quota}`, { confirmed: true })
              if (limit) st.text = ''
              endPrompt()
              done(...(limit ? [limit] : []), {
                type: 'turn_complete',
                ...(model && { model }),
                ...(model && tokens && { usage: [{ model, tokens }] }),
                ...(ready && { proposal: ready }),
              })
            })
            // agy gone: its exit event says so
            .catch(async (err: Error) => {
              const failure = ended ? undefined : await failedPrompt(err)
              endPrompt()
              if (ended || !failure) done()
              else done(failure, { type: 'turn_complete', ...(model && { model }) })
            })
        })
        .catch((err) => {
          restorePlan()
          took.reject(err)
          if (!live()) return
          waiting--
          opts.emit({ type: 'error', message: `antigravity: ${err.message}` })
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
      proposal = undefined
      for (const [id, res] of asks) (asks.delete(id), res(null), opts.emit({ type: 'ask_closed', id }))
      if (prompting) {
        cancelling = true
        write({ method: 'session/cancel', params: { sessionId } })
        // an agy that does not end the prompt is killed: its exit ends the turn, and hostd starts a new one
        if ((await Promise.race([turn.then(() => true), Bun.sleep(CANCEL_MS).then(() => false)])) === false) {
          kill()
          await turn
        }
      } else if (w) opts.emit({ type: 'turn_complete', ...(model && { model }) })
    },
    approve(id, decision) {
      asks.get(id)?.(decision)
      asks.delete(id)
    },
    async configure(c) {
      await ready
      if (!up) throw new Error(ended ?? 'antigravity: stopped')
      if (c.model && c.model !== model) await call('session/set_model', { sessionId, modelId: c.model })
      if (c.model) model = c.model
      if (c.effort && c.effort !== effort)
        await call('session/set_config_option', { sessionId, configId: 'thought_level', value: c.effort })
      effort = c.effort
      const on = !!c.plan || !!opts.readOnly
      if (on !== plan) await call('session/set_mode', { sessionId, modeId: on ? 'plan' : 'default' })
      plan = on
      if (!plan) (planPaths.clear(), (proposal = undefined))
    },
    async stop() {
      stopped = true
      for (const [id, res] of asks) (asks.delete(id), res(null))
      if (up && !ended) await Promise.race([call('session/close', { sessionId }).catch(() => {}), Bun.sleep(1000)])
      kill()
      await exitOf(p)
    },
  }
}

// agy's ACP lists and loads sessions, but duckdock imports none from it yet (import.ts): none to read, list or name.
export const importer: AgentImport = { session: null, rename: null }

// This agent for hostd (adapters/index.ts modules).
export const module: AgentModule = {
  start: antigravity,
  listModels,
  listCommands: async () => [],
  usage: listUsage,
  importer,
}
