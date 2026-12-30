// The agent's built-in subagents (spawn.native): the model each runs, duckdock's route of its start, its row's head
// (running.ts runningOf) and its pane (subagentOf).
import { isAgent } from '../../agents.ts'
import { t, tn } from '../../i18n/index.ts'
import { ranModel, type Session, type SessionEvent } from '../../protocol.ts'
import { listedName } from '../agents/models.ts'
import { AGENT_NAME, shortModel, TYPESAFE_NAME, usd } from '../look.ts'
import { peekModels } from '../scope.ts'
import { taskName } from '../tasks.ts'
import { agentUses, agentWho, stepOf, withWho } from './steps.ts'
import { groupTurns, type Tool } from './transcript.ts'

type Call = Extract<SessionEvent, { type: 'tool_call' }>
export const isWorkflow = (name: string) => /^workflow$/i.test(name)
// A model's name as the host lists it for the chat's agent (the composer's chip), else its id short.
export const modelName = (s: Session, host: string, model: string) =>
  listedName(peekModels(host, s.agent, s.workspace?.projectId)?.models, model) ?? shortModel(model)
type Route = Extract<SessionEvent, { type: 'subagent_route' }>
// By its call: the model a subagent runs, as its own events say (SessionEvent model) (ran), and duckdock's route of its
// start (spawn.native duckdock) (routes). Only a swap changes its row: a deny (another agent, or the bounds) ends its
// start at once, and the denied card shows it. note: one event in; the latest wins.
type Runs = { ran: Map<string, string>; routes: Map<string, Route> }
export const runs = (): Runs => ({ ran: new Map(), routes: new Map() })
export function note(r: Runs, e: SessionEvent) {
  if ('parent' in e && e.parent && 'model' in e && e.model) r.ran.set(e.parent, e.model)
  if (e.type === 'subagent_route') r.routes.set(e.call, e)
}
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
export function subagentHead(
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
    model = flow ? undefined : ran || to || named || by,
    effort = route && !route.agent && !route.deny ? route.effort : undefined
  return {
    model: model ? name(model) : undefined,
    who: flow ? 'Workflow' : agentWho(c.input),
    what: (flow && agentWho(c.input)) || stepOf(c).title,
    route:
      route
      && (to || effort)
      && t('sub.route', {
        task: taskName(route.task),
        model: [to && name(to), effort && t('sub.effort', { effort })].filter(Boolean).join(', '),
      }),
  }
}
export const headText = (h: ReturnType<typeof subagentHead>) => withWho(h.model, withWho(h.who, h.what))

// A built-in subagent's pane (the app's) and its opened /tasks row (the TUI's): its call's row with its own steps
// (sub), its head as its running row has it, the chat's model (by), its tool uses; line: its model, the chat's and
// its tool uses, as both show them; why: how duckdock routed it, and the bounds' deny if any.
export function subagentOf(s: Session, es: SessionEvent[], call: string, host: string) {
  const x = groupTurns(es)
    .flatMap((u) => u.items)
    .findLast((i): i is Tool & { call: Call } => i.k === 'tool' && i.id === call && !!i.call)
  if (!x) return
  const by = ranModel(es, s),
    sub = x.sub ?? [],
    name = (m: string) => modelName(s, host, m),
    rs = runs()
  for (const e of es) note(rs, e)
  const r = rs.routes.get(call),
    head = subagentHead(x.call, name, rs.ran.get(call), by, r),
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
              by: isAgent(r.by) ? AGENT_NAME[r.by] : r.by === 'typesafe' ? TYPESAFE_NAME : r.by,
              reason: r.reason,
            }),
        r.usd && usd(r.usd),
      ]
        .filter(Boolean)
        .join(' · '),
  }
}
