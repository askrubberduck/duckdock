// What runs in a chat now, one line each, counted on the line above its composer (TUI and app): background shell tasks,
// subagents (Agent calls running in the turn, claude's background ones, codex's sub-agents) and its workspace's
// running run scripts (by title, else id; script: the id). Newest first; scripts last, as hostd gives no start time for them.
// inView: the calls the transcript shows now (transcript.ts callsInView); a command whose row shows there is not here.
import { t, tn, type MsgKey } from '../i18n/index.ts'
import { midTurn, type BgTask, type Session, type SessionEvent } from '../protocol.ts'
import { AGENT_NAME, shortModel, subMarks, TYPESAFE_NAME, usd } from './look.ts'
import { listedName } from './models.ts'
import { peekModels } from './scope.ts'
import { agentNow, agentUses, agentWho, hiddenTool, stepOf, withWho } from './steps.ts'
import { isAgentTool, subchatAsks, taskList } from './store.ts'
import { taskName } from './tasks.ts'
import { capped } from './tools.ts'
import { groupTurns, type Tool } from './transcript.ts'

// text: its name · description; step: an agent's tool uses and what it does now; task: its background task; call: an
// agent's Agent call
export interface RunLine {
  kind: 'bash' | 'agent' | 'script' | 'sub'
  text: string
  step?: string
  startedAt?: number
  task?: string
  call?: string
  script?: string
  sub?: Session // a subchat its agent started
  native?: true // a built-in subagent, with the Labs' subagents on: a subchat of its own kind, read-only (nativeOf)
}
type Kind = RunLine['kind']
// The kinds in the order the line and the tasks' groups name them.
const KINDS = ['sub', 'agent', 'bash', 'script'] as const satisfies Kind[]
const COUNT = {
  sub: 'run.subs',
  agent: 'run.agents',
  bash: 'run.commands',
  script: 'run.scripts',
} as const satisfies Record<Kind, MsgKey>
// A group's name in the tasks
export const GROUP = {
  sub: 'tasks.subs',
  agent: 'tasks.agents',
  bash: 'tasks.commands',
  script: 'tasks.scripts',
} as const satisfies Record<Kind, MsgKey>
// The line above the composer: text, the kinds counted with the verb by the last number, plural for two kinds or more
// ("2 agents · 3 commands running", «1 агент · 1 команда работают»); total, the same as one count (a phone's); since, the oldest start (scripts have none); scripts, only
// scripts run.
// Built-in subagents (native) count as subchats that work.
export function summary(all: RunLine[]) {
  const subs = all.flatMap((x) => x.sub ?? []),
    asks = subs.filter(subchatAsks).length,
    work = subs.length - asks + all.filter((x) => x.native).length,
    xs = all.filter((x) => x.kind !== 'sub'),
    waited = subs.find((s) => s.child?.wait) // session.wait: the chat's turn waits on this one
  const n = { sub: 0, agent: 0, bash: 0, script: 0 }
  for (const x of xs) n[x.kind]++
  const parts = KINDS.filter((k) => n[k]).map((k) => tn(COUNT[k], n[k])),
    last = n[KINDS.findLast((k) => n[k]) ?? 'agent'],
    starts = all.flatMap((x) => (x.startedAt === undefined ? [] : [x.startedAt]))
  const subText =
    work + asks
      ? [
          waited ? t('run.waitSub', { title: capped(waited.title.trim() || waited.id, 24) }) : t('run.waitSubs'),
          work && tn('run.subsWork', work),
          asks && tn('run.subsAsk', asks),
        ]
          .filter(Boolean)
          .join(' · ')
      : ''
  const rest = xs.length
    ? tn('run.running', parts.length > 1 ? Math.max(2, last) : last, { what: parts.join(' · ') })
    : ''
  return {
    text: [subText, rest].filter(Boolean).join(' · '),
    total: xs.length ? tn('run.running', all.length, { what: tn('run.tasks', all.length) }) : subText,
    since: starts.length ? Math.min(...starts) : undefined,
    scripts: n.script === all.length,
  }
}

type Call = Extract<SessionEvent, { type: 'tool_call' }>
type Progress = Extract<SessionEvent, { type: 'progress' }>
const isWorkflow = (name: string) => /^workflow$/i.test(name)
// The chat's model: its last turn's, else its own choice.
const chatModel = (s: Session, es: SessionEvent[]) =>
  es.findLast((e): e is Extract<SessionEvent, { type: 'turn_end' }> => e.type === 'turn_end' && !!e.model)?.model
  ?? s.model
// A model's name as the host lists it for the chat's agent (the composer's chip), else its id short.
const modelName = (s: Session, host: string, model: string) =>
  listedName(peekModels(host, s.agent, s.workspace?.projectId)?.models, model) ?? shortModel(model)
// The model a subagent runs, as its own events say (SessionEvent model), by its call.
const ranBy = (es: SessionEvent[]) =>
  new Map(es.flatMap((e) => ('parent' in e && e.parent && 'model' in e && e.model ? [[e.parent, e.model]] : [])))
type Route = Extract<SessionEvent, { type: 'subagent_route' }>
// duckdock's route of a start (spawn.native duckdock), by its call. Only a swap changes its row: a deny (another agent,
// or the bounds) ends its start at once, and the denied card shows it.
const routedBy = (es: SessionEvent[]) =>
  new Map(es.flatMap((e) => (e.type === 'subagent_route' ? [[e.call, e] as const] : [])))
// base: the model the start would have run (the one it named, else the chat's). A swap to it is none: the same id, the
// same name, or claude's alias of its family (haiku for claude-haiku-5-5).
const swapOf = (r: Route | undefined, base: string | undefined, name: (m: string) => string) => {
  const to = r?.to && !r.agent && !r.deny ? r.to : undefined
  const same = !!to && !!base && (to === base || name(to) === name(base) || shortModel(base).startsWith(`${to} `))
  return same ? undefined : to
}
// A built-in subagent's row: its model (its own events', else duckdock's swap, else its call's, else the chat's), who
// (its name or type) and what it does; route: duckdock's swap, short. A Workflow is "Workflow · its name", with no
// model of its own.
function nativeHead(
  c: Pick<Call, 'name' | 'input'>,
  name: (m: string) => string,
  ran?: string,
  by?: string,
  route?: Route,
) {
  const i = (c.input && typeof c.input === 'object' ? c.input : {}) as { model?: unknown },
    flow = isWorkflow(c.name),
    named = typeof i.model === 'string' ? i.model : undefined,
    to = swapOf(route, route?.from ?? named ?? by, name),
    model = flow ? undefined : ran || to || named || by
  return {
    model: model ? name(model) : undefined,
    who: flow ? 'Workflow' : agentWho(c.input),
    what: (flow && agentWho(c.input)) || stepOf(c).title,
    route: route && to && t('sub.route', { task: taskName(route.task), model: name(to) }),
  }
}
const nativeText = (h: ReturnType<typeof nativeHead>) => withWho(h.model, withWho(h.who, h.what))
// native: the Labs' subagents on (host: whose model list names the models): the agent's own subagents (Agent calls, its agent tasks, Workflow) go with the
// subchats, after duckdock's own.
export function runningOf(
  s: Session,
  es: SessionEvent[],
  scripts: { name: string; title?: string }[],
  inView: ReadonlySet<string> = new Set(),
  subs: Session[] = [], // runningSubs
  native?: { host: string },
): RunLine[] {
  const name = (m: string) => (native ? modelName(s, native.host, m) : m),
    ran = native ? ranBy(es) : undefined,
    routes = native ? routedBy(es) : undefined
  const tasks = (s.tasks ?? []).filter((x) => x.status === 'running')
  const byCall = new Map(tasks.flatMap((x) => (x.tool ? [[x.tool, x] as const] : [])))
  const answered = new Set<string>(),
    kids = new Map<string, Call[]>(),
    steps = new Map<string, Progress>()
  for (const e of es) {
    if (e.type === 'tool_result') answered.add(e.id)
    else if (e.type === 'progress') steps.set(e.parent, e)
    else if (e.type === 'tool_call' && e.parent && !hiddenTool(e.name))
      kids.set(e.parent, [...(kids.get(e.parent) ?? []), e])
  }
  // A background one is running while its task is; one in the running turn until its result (an interrupted turn's
  // never comes).
  const turn = midTurn(s.status) ? (es.findLast((e) => e.type === 'turn_start')?.seq ?? 0) : Infinity
  const out: (RunLine & { at: number })[] = [],
    shown = new Set<string>()
  for (const e of es) {
    if (e.type !== 'tool_call' || e.parent || !(isAgentTool(e.name) || (native && isWorkflow(e.name)))) continue
    const task = byCall.get(e.id)
    if (!task && (answered.has(e.id) || e.seq < turn)) continue
    if (task) shown.add(task.id)
    const head = native && nativeHead(e, name, ran?.get(e.id), chatModel(s, es), routes?.get(e.id))
    const calls = kids.get(e.id) ?? [],
      step = steps.get(e.id)
    const uses = tn('count.toolUses', agentUses(calls.length, step)),
      now = agentNow(step, calls.at(-1))
    out.push({
      kind: native ? 'sub' : 'agent',
      task: task?.id,
      call: e.id,
      at: task?.startedAt ?? e.ts,
      startedAt: task?.startedAt ?? e.ts,
      ...(head
        ? {
            native: true,
            text: nativeText(head),
            step: [t('sub.native'), head.route, uses, isWorkflow(e.name) && now].filter(Boolean).join(' · '),
          }
        : {
            text: withWho(agentWho(e.input) ?? task?.name ?? task?.agentType, stepOf(e).title),
            step: [uses, now].filter(Boolean).join(' · '),
          }),
    })
  }
  for (const x of tasks)
    if (!shown.has(x.id) && !(x.kind === 'bash' && x.tool && inView.has(x.tool))) {
      const nat = !!native && x.kind === 'agent',
        model = nat ? chatModel(s, es) : undefined
      out.push({
        kind: nat ? 'sub' : x.kind,
        task: x.id,
        at: x.startedAt,
        startedAt: x.startedAt,
        text: withWho(model && name(model), withWho(x.name ?? x.agentType, x.description)),
        ...(nat && { native: true as const, step: t('sub.native') }),
      })
    }
  out.sort((a, b) => b.at - a.at)
  return [
    ...subs.map((x): RunLine => ({
      kind: 'sub',
      sub: x,
      startedAt: x.child?.from,
      text: withWho(x.child?.model ?? x.agent, x.title.trim() || x.id),
      step: [
        subchatAsks(x) && t('run.subAsks'),
        t(x.readOnly ? 'sub.readOnly' : 'run.subWrites'),
        subMarks(x),
        x.child && usd(x.child.costUsd),
      ]
        .filter(Boolean)
        .join(' · '),
    })),
    ...out.map(({ at: _, ...x }) => x),
    ...scripts.map((x): RunLine => ({ kind: 'script', script: x.name, text: x.title ?? x.name })),
  ]
}

// A built-in subagent's pane (the app's) and its opened /tasks row (the TUI's): its call's row with its own steps
// (sub), its head as its running row has it, the chat's model (by), its tool uses; line: its model, the chat's and
// its tool uses, as both show them; why: how duckdock routed it, and the bounds' deny if any.
export function nativeOf(s: Session, es: SessionEvent[], call: string, host: string) {
  const x = groupTurns(es)
    .flatMap((u) => u.items)
    .findLast((i): i is Tool & { call: Call } => i.k === 'tool' && i.id === call && !!i.call)
  if (!x) return
  const by = chatModel(s, es),
    sub = x.sub ?? [],
    name = (m: string) => modelName(s, host, m),
    r = routedBy(es).get(call),
    head = nativeHead(x.call, name, ranBy(es).get(call), by, r),
    uses = agentUses(sub.filter((i) => i.k === 'tool').length, x.step)
  return {
    x,
    sub,
    ...head,
    line: [head.model, by && t('sub.nativeBy', { model: name(by) }), tn('count.toolUses', uses)]
      .filter(Boolean)
      .join(' · '),
    why:
      r
      && [
        r.deny, // first: the TUI cuts the line at its width
        r.by === 'rule'
          ? t('sub.routeRule', { task: taskName(r.task) })
          : t('sub.routeAsk', {
              task: taskName(r.task),
              by: r.by === 'typesafe' ? TYPESAFE_NAME : AGENT_NAME[r.by],
              reason: r.reason,
            }),
        r.usd && usd(r.usd),
      ]
        .filter(Boolean)
        .join(' · '),
  }
}

// The tasks (TUI /tasks, the app's popover): what runs, by kind in KINDS' order (an empty kind has no group), newest
// first; then the ended background tasks, newest first, under one fold. A row is a background task (line: its line,
// an agent's step), else a line with none (an agent in the turn, a script). text: its name · description.
export interface Detail {
  id: string
  kind: Kind
  text: string
  task?: BgTask
  line?: RunLine
}
const startOf = (d: Detail) => d.task?.startedAt ?? d.line?.startedAt ?? -Infinity
export function tasksOf(s: Session, lines: RunLine[]) {
  const byTask = new Map(lines.flatMap((x) => (x.task ? [[x.task, x] as const] : [])))
  const all: Detail[] = [
    ...taskList(s).map((task) => {
      const line = byTask.get(task.id)
      return {
        id: task.id,
        kind: line?.kind ?? task.kind,
        text: line?.native ? line.text : withWho(task.name ?? task.agentType, task.description),
        task,
        line,
      }
    }),
    ...lines
      .filter((x) => !x.task)
      .map((line) => ({
        id: line.sub ? `sub ${line.sub.id}` : line.call ? `call ${line.call}` : `script ${line.script}`,
        kind: line.kind,
        text: line.text,
        line,
      })),
  ]
  // duckdock's subchats before the built-in subagents
  const live = all
    .filter((x) => !x.task || x.task.status === 'running')
    .sort((a, b) => Number(!a.line?.sub) - Number(!b.line?.sub) || startOf(b) - startOf(a))
  const groups = KINDS.map((kind) => ({ kind, rows: live.filter((x) => x.kind === kind) })).filter((g) => g.rows.length)
  return {
    groups,
    // the tasks' title: its rows counted ("2 agents · 3 commands"), with commands the line leaves to the transcript
    head: groups.map((g) => tn(COUNT[g.kind], g.rows.length)).join(' · '),
    ended: all.filter((x) => x.task && x.task.status !== 'running'),
  }
}

// The picked task's output (TUI /tasks, the app's popover): read now, then every 2 s. An ended task's tail can land
// after its status (hostd says stopped before the agent stops), so it is read till two answers in a row match, at
// most SETTLE_READS times. The caller's effect reruns on the status, on outputRev (the agent moved the output file,
// claude's task_notification) and on a reconnect, and its cleanup drops the late answers of the run it ends.
const SETTLE_READS = 5
export function pollTask(task: BgTask, read: () => Promise<string>, show: (text: string) => void) {
  const ended = task.status !== 'running'
  let live = true,
    reads = 0,
    last: string | undefined
  const tick = () => {
    reads++
    if (ended && reads >= SETTLE_READS) clearInterval(timer)
    read().then(
      (text) => {
        if (!live) return
        show(text)
        if (ended && text === last) clearInterval(timer)
        last = text
      },
      () => {},
    )
  }
  const timer = setInterval(tick, 2000)
  tick()
  return () => ((live = false), clearInterval(timer))
}
