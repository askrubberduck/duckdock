// The router's decision, without I/O: which builder lands a kind of work.
import {
  FACTORY_KINDS,
  type ProjectId,
  type FactoryRoute,
  FACTORY_ROUTE,
  type Place,
  isEnd,
  type AgentKind,
  landed,
  rankRoute,
} from '../protocol.ts'
import { DAY } from './factory-policy.ts'
import { type LogRow, type RunRow, type ItemRow, whyOf } from './factory-store.ts'

// Built-in kinds first, in their order, then the owner's by name.
const rank = (k: string) => (FACTORY_KINDS as readonly string[]).indexOf(k) + 1 || 99
export const byKind = (a: string, b: string) => rank(a) - rank(b) || a.localeCompare(b)

// The router (protocol.ts FactoryRoute): the runs whose last move (moves, in order) is an end in the days before now
// (one moved on past an end, a kill revised to go, is unfinished), by kind and builder; rows: the project's runs and
// items. Before 0.12.0 an item could race a twin: one dropped as its race ended (raceOff) is no run of its builder; one that lost (raceLost) kept nothing.
// late: the runs (key\nrun) that a later commit repaired: none is a success of its builder.
export const routeFrom = (
  project: ProjectId,
  moves: Pick<LogRow, 'key' | 'run' | 'to_state' | 'ts'>[],
  rows: (Pick<RunRow, 'key' | 'run' | 'kind' | 'builder_agent' | 'builder_model' | 'spent' | 'done'>
    & Partial<Pick<ItemRow, 'why'>>)[],
  now: number,
  late: ReadonlySet<string> = new Set(),
): Omit<FactoryRoute, 'reviewers'> => {
  const { minN } = FACTORY_ROUTE,
    last = new Map<string, Pick<LogRow, 'key' | 'run' | 'to_state' | 'ts'>>(),
    ends = new Map<string, Place>()
  for (const l of moves) last.set(`${l.key}\n${l.run}`, l)
  for (const [id, l] of last) if (isEnd(l.to_state) && l.ts >= now - FACTORY_ROUTE.days * DAY) ends.set(id, l.to_state)
  const byId = new Map(rows.map((r) => [`${r.key}\n${r.run}`, r]))
  const by = new Map<
    string,
    { kind: string; agent: AgentKind; model: string | null; k: number; n: number; usd: number }
  >()
  for (const [id, to] of ends) {
    const r = byId.get(id)
    if (!r?.builder_agent || whyOf(r.why)?.code === 'raceOff') continue // never built (a proposal dropped at the gate)
    const g = JSON.stringify([r.kind, r.builder_agent, r.builder_model]),
      m =
        by.get(g)
        ?? by
          .set(g, { kind: r.kind, agent: r.builder_agent, model: r.builder_model ?? null, k: 0, n: 0, usd: 0 })
          .get(g)!
    Object.assign(m, {
      n: m.n + 1,
      usd: m.usd + r.spent,
      k: m.k + (landed(to, r.done === 'document') && !late.has(id) ? 1 : 0),
    })
  }
  return {
    project,
    days: FACTORY_ROUTE.days,
    minN,
    kinds: [...new Set([...by.values()].map((m) => m.kind))].sort(byKind).map((kind) => ({
      kind,
      ...rankRoute(
        [...by.values()].filter((m) => m.kind === kind).map(({ kind: _, ...m }) => m),
        minN,
      ),
    })),
  }
}
