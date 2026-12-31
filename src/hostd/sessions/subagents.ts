// The agent's own subagent starts: the bounds check, the task route, and session.subagent.
import { AGENT_TRAITS } from '../../agents.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { hostLayersFactory } from '../../node/settings-layers.ts'
import {
  canSubchat,
  spawnPick,
  taskPick,
  type AgentId,
  type AgentKind,
  type Session,
  type SessionId,
  type SubagentAnswer,
  type SubagentStart,
  type GateConfig,
  type TaskRow,
  type SpawnBounds,
  ROUTE_MS,
  shelved,
} from '../../protocol.ts'
import { ask, askerOf, gateEnv, UNCLEAR } from '../decide.ts'
import type { Ctx, Deps } from './sessions.ts'

type Port = {
  runningFor: (from: Session, but?: string) => number
  inBudget: (b: SpawnBounds, id: SessionId) => void
  agentsOn: (from: Session) => AgentKind[]
  runsOf: (from: Session, gone: AgentKind[]) => { out: Set<AgentId>; author: { agent: AgentId; model?: string } }
}

export function createSubagents(cx: Deps, mods: () => Ctx, p: Port) {
  const { db, redact, settings } = cx
  const { runningFor, inBudget, agentsOn, runsOf } = p
  // The agent's own subagent starts (AdapterStart.subagent, session.subagent) are checked with spawn.native "agent" or
  // "duckdock", in the human's chats alone: a factory chat (builder, reviewer)
  // keeps the line's own limits. Asked at the agent's start (codex's hook is set then) and again at each check.
  const subagentsChecked = (s: Session) => s.kind === 'chat' && settings.nativeOn(s.workspace.projectId)
  // Why the human's bounds refuse a subagent start, as text for the agent; undefined: it runs, and it is held as running
  // from this very tick (holdSub), so a parallel start counts it (hold false: a check before a route, nothing held). Its
  // model (x.check): the one it names, or the chat's
  // own (as its last turn ran it), of the chat's agent; a Workflow's is not checked in stage 1, only counted. A bounds'
  // model matches it exactly, or as the same id now through the aliases the agent sent (claude's "opus" is its
  // current claude-opus-… id, never an older one). Effort is the agent's own here: a bounds' effort is not checked. The
  // count: subchats not archived, session.start calls under way, and the agent's own subagents that run now
  // (nativeRunning), as session.start counts them.
  const subagentWhy = (id: SessionId, x: SubagentStart, hold = true): string | undefined => {
    const from = db.get(id)
    if (!from || shelved(from) || !subagentsChecked(from)) return
    const b = settings.spawnOf(from.workspace.projectId),
      agent = from.agent
    if (x.check === 'none' && x.tool !== 'Workflow') return 'duckdock: only a Workflow starts without a model check.'
    if (b.mode === 'off') return "duckdock: the human's settings let no chat start a subagent."
    const ok = b.agents.length
      ? [
          ...new Set(
            b.agents[0]!.filter((e) => e.agent === agent && spawnPick(b, e)).map((e) => e.model ?? 'any model'),
          ),
        ]
      : ['any model']
    const outside = (what: string) =>
      ok.length
        ? `duckdock: ${what} is outside the human's bounds for subagents. Allowed: ${ok.join(', ')}.`
        : `duckdock: the human's bounds let no ${agent} subagent start.`
    const now = (m: string) => (x.aliases && Object.hasOwn(x.aliases, m) ? x.aliases[m]! : m) // an alias: its id now
    const fits = (m: string | undefined) =>
      m === undefined
        ? ((c) => !!c && c.model === undefined)(spawnPick<{ agent: AgentId; model?: string }>(b, { agent }))
        : [
            m,
            ...b.agents
              .flat()
              .flatMap((e) => (e.agent === agent && e.model && now(e.model) === now(m) ? [e.model] : [])),
          ].some((c) => spawnPick(b, { agent, model: c }))
    if (x.check === 'unknown' && !fits(undefined))
      return outside(`subagent type ${x.type ?? '?'}, whose model duckdock cannot tell,`)
    const model = x.check === 'model' ? x.model : db.ranOf(id, from)
    if ((x.check === 'model' || x.check === 'chat') && !fits(model)) return outside(model ?? 'the default model')
    const n = runningFor(from, x.call)
    if (n >= b.max)
      return `duckdock: this chat runs ${n} subagents and subchats, and the human allows ${b.max}. Wait for one to end.`
    try {
      inBudget(b, id)
    } catch (e) {
      return `duckdock: ${(e as Error).message}.`
    }
    if (x.call && hold) mods().holdSub(id, x.call)
  }
  // spawn.native "duckdock": an open start (one that names no model of its own) runs the model of its task, by the
  // task matrix (spawn.tasks on; taskPick, the chat the author). The start as the agent chose must pass the bounds
  // first (no swap gets a start through), and some row must pick: else no classifier call. Its task: the row its
  // subagent type names (the row's name or types), else the host's gate model's choice (decide.model of the host's
  // layers, else claude haiku; false: rules only), one vote, kept ROUTE_TTL for a retry of the same start. No task
  // (unclear, an error, ROUTE_MS past) or no pick: the start runs as the agent chose. The pick of the chat's agent swaps
  // the model (as the start's input names it, AGENT_TRAITS subagentTakes) and an effort the input takes; another agent's denies
  // the start and offers a subchat, but not to a chat that starts none. Each swap or deny is a subagent_route event.
  // The start then passes subagentWhy again on the model it runs.
  // ponytail: taskPick's out leaves the signed-out agents in (session.start asks them, slowly); add them if a deny
  // offers an agent that cannot start.
  const ROUTE_TTL = Duration.Minute
  const HAIKU: GateConfig = { agent: 'claude', model: 'haiku' }
  type Routed = { task: string; by: 'rule' | GateConfig['agent']; reason: string; usd?: number }
  const classified = ttlCache<Promise<Routed | null>>(ROUTE_TTL, 200)
  function taskOf(from: Session, x: SubagentStart, rows: Record<string, TaskRow>): Promise<Routed | null> {
    const names = Object.keys(rows),
      type = x.type
    const ruled = type && names.find((k) => k === type || rows[k]!.types?.includes(type))
    if (ruled) return Promise.resolve({ task: ruled, by: 'rule', reason: `subagent type ${type}` })
    const v = settings.get({}),
      set = hostLayersFactory(v.app, v.host).decide?.model
    if (set === false) return Promise.resolve(null)
    const gate = set ?? HAIKU
    // a retry of the same start (its text) within ROUTE_TTL: the answer kept, its dollars paid once (no usd again); a
    // start with no text is not kept, as two of them need not be the same task
    const key = x.about ? `${from.id}\0${x.about}` : null,
      hit = key !== null && classified.get(key) !== undefined
    const run = async (): Promise<Routed | null> => {
      const said = db.lastEvent(from.id, 'assistant_text')
      const state = redact(
        [
          "A coding agent starts one of its own subagents. Pick the task of the human's table that the start is.",
          'Tasks:',
          ...names.map((k) => `- ${k}: ${rows[k]!.when ?? ''}`),
          '<data>',
          `The start: ${x.about ?? '(no text)'}`,
          ...(said && !said.parent ? [`The agent's last words before it: ${said.text.slice(-1500)}`] : []),
          '</data>',
        ].join('\n'),
        mods().liveSecrets(from.id),
      )
      const env = gateEnv(settings, db, db.raw, from.workspace.projectId, 'subagents: route', ROUTE_MS)
      const out = await ask(
        state,
        [{ id: 'task', type: 'choice', text: 'Which task is this subagent start?', options: names }],
        askerOf(gate, env, 1),
      )
      const a = out.answers[0]!
      return a.answer === UNCLEAR || !Object.hasOwn(rows, a.answer)
        ? null
        : { task: a.answer, by: gate.agent, reason: redact(a.reason) || `the ${gate.agent} classifier`, usd: out.usd }
    }
    if (key === null) return run()
    return classified.once(key, false, run).then((r) => (r && hit ? (({ usd: _, ...y }) => y)(r) : r))
  }
  async function subagentAsk(id: SessionId, x: SubagentStart): Promise<SubagentAnswer> {
    const checked = (y: SubagentStart) => ((deny) => (deny ? { deny } : {}))(subagentWhy(id, y))
    const from = db.get(id)
    const rows =
      from
      && x.open
      && x.call
      && subagentsChecked(from)
      && settings.spawnOf(from.workspace.projectId).native === 'duckdock'
      && settings.tasksOf(from.workspace.projectId)
    if (!from || !rows || !x.call) return checked(x)
    const first = subagentWhy(id, x, false)
    if (first) return { deny: first }
    const pickOf = (row: TaskRow) =>
      taskPick(row, { bounds: settings.spawnOf(from.workspace.projectId), on: agentsOn(from), ...runsOf(from, []) })
    if (!Object.values(rows).some((row) => 'pick' in pickOf(row))) return checked(x)
    const r = await taskOf(from, x, rows)
    // a kept task the human renamed or dropped since: as the agent chose
    if (!r || !db.has(id) || !Object.hasOwn(rows, r.task)) return checked(x)
    const pick = pickOf(rows[r.task]!)
    if ('why' in pick) return checked(x)
    const p = pick.pick,
      call = x.call
    const log = (o: { to?: string; effort?: string; agent?: AgentKind; deny?: string }) =>
      mods().append(id, {
        type: 'subagent_route',
        call,
        task: r.task,
        by: r.by,
        ...(x.check === 'model' && x.model && { from: x.model }),
        reason: r.reason,
        ...(r.usd && { usd: r.usd }),
        ...o,
      })
    if (p.agent !== from.agent) {
      if (!canSubchat(from)) return checked(x) // it starts no subchat: the start as the agent chose
      log({ agent: p.agent })
      return {
        deny: `duckdock: this is a ${r.task} task, and the human runs it in ${p.agent}. Start a subchat: session_start with task "${r.task}" and history true. session_wait gets its answer in this turn.`,
      }
    }
    // as the start's input names them: the model itself or the alias that names it now, an effort it takes
    const takes = AGENT_TRAITS[from.agent].subagentTakes
    const to =
        p.model
        && (!takes || takes.models.includes(p.model) ? p.model : takes.models.find((a) => x.aliases?.[a] === p.model)),
      effort = p.effort && (!takes || takes.efforts.includes(p.effort)) ? p.effort : undefined
    if (!to && !effort) return checked(x)
    const deny = subagentWhy(id, to ? { ...x, check: 'model', model: to } : x)
    log({ ...(to && { to }), ...(effort && { effort }), ...(deny && { deny }) })
    if (deny) return { deny }
    return {
      ...(to && { model: to }),
      ...(effort && { effort }),
      context: `duckdock: this subagent runs ${[to, effort].filter(Boolean).join(' ')}, the human's pick for ${r.task} tasks.`,
    }
  }

  return { subagentsChecked, subagentAsk }
}
