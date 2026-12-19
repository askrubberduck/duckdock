// The factory's classes and the models it picks: builder, planner and reviewers. Free of zod and node imports: the app bundles it.
import { AGENT_TRAITS } from '../agents.ts'
import type { AgentConfig, FactorySettings, TaskRow } from '../settings-schema.ts'
import { AGENTS, type AgentKind } from './base.ts'
import { taskPick, taskRows, type SpawnBounds } from './board.ts'
import { FACTORY_DEFAULTS } from './factory-line.ts'
import { stepModels, type StepRow } from './factory-steps.ts'
import { because } from './factory-why.ts'
import type { EffectiveSettings } from './settings.ts'

export const FACTORY_ROUTE = { minN: 5, days: 30 }
// The built-in classes, in order (a raise goes up it): an item's budget (maxUsd, maxTurns; none: the project's) and
// its reviewers, how many pass it in turn (0: none, a built commit goes straight to its PR; a document always gets one). The gate
// sets an item's class once (a rule's, decide's class question, else FACTORY_CLASS); a branch touching a protected path raises
// it to FACTORY_PROTECTED_CLASS. Hostd's limits and both clients' choices. Its stages as data: plan, a plan stage before
// the build (plannerPick); race, a share of its items races (raceOf); rows.build, the matrix row its builder comes from
// (builderModels; none: code).
export const FACTORY_CLASSES: Record<
  string,
  {
    maxUsd?: number
    maxTurns?: number
    reviewers?: number
    plan?: boolean
    race?: boolean
    rows?: { build?: 'routine' }
  }
> = {
  light: { maxUsd: 3, maxTurns: 10, reviewers: 1, race: true, rows: { build: 'routine' } },
  standard: { reviewers: 2, race: true },
  deep: { maxUsd: 25, maxTurns: 60, reviewers: 3, plan: true },
}
// A project's reviewers when neither its line nor the matrix names any.
const FACTORY_REVIEWERS: LineModel[] = [{ agent: 'codex' }, { agent: 'claude' }]
export type LineTask = keyof NonNullable<FactorySettings['tasks']>
export type LineModel = NonNullable<NonNullable<FactorySettings['tasks']>[LineTask]>[number]
// The models the line runs a task on: its own (factory.tasks.code for code and routine), else the matrix row's (a review's: the one that
// steps.review.row names), else
// FACTORY_REVIEWERS for a review, code's for routine; code: [], any agent that is on (linePick).
export const lineModels = (s: Pick<EffectiveSettings, 'factory' | 'tasks'>, k: LineTask | 'routine'): LineModel[] => {
  const own = s.factory?.tasks?.[k === 'review' ? 'review' : 'code'],
    row = taskRows(s.tasks)[(k === 'review' && s.factory?.steps?.review?.row) || k]?.models
  if (own?.length) return own
  if (row?.length) return row
  return k === 'review' ? FACTORY_REVIEWERS : k === 'routine' ? lineModels(s, 'code') : []
}
// A factory with its tasks resolved (lineConfig): what the line reads.
export type LineConfig = Pick<FactorySettings, 'tasks'> & {
  tasks?: { routine?: LineModel[]; plan?: TaskRow; opinion?: TaskRow }
}
// A matrix row as the line reads it: its models and other.
const rowOf = (r: TaskRow) => ({ models: r.models ?? [], ...(r.other && { other: true }) })
// A project's factory with its tasks resolved so: what the line reads.
export const lineConfig = <F extends FactorySettings>(f: F, tasks: EffectiveSettings['tasks']) => ({
  ...f,
  tasks: {
    code: lineModels({ factory: f, tasks }, 'code'),
    review: lineModels({ factory: f, tasks }, 'review'),
    routine: lineModels({ factory: f, tasks }, 'routine'),
    plan: rowOf(taskRows(tasks).plan!), // plannerPick's
    opinion: rowOf(taskRows(tasks).opinion!), // a diverged run's next builder (factory-stage-review.ts diverge)
  },
})
// The models a builder of an item of class cls comes from, not off: its class's rows.build (light: routine), else the code row's.
// []: no list, any agent; null: every entry is off.
export const builderModels = (c: LineConfig | null | undefined, cls: string | null): AgentConfig[] | null => {
  const xs = (FACTORY_CLASSES[cls ?? '']?.rows?.build === 'routine' ? c?.tasks?.routine : c?.tasks?.code) ?? [],
    on = xs.flatMap(({ off, ...e }) => (off ? [] : [e]))
  return xs.length && !on.length ? null : on
}
// A pick (taskPick) with the agents out left out; every fit out: the first, which waits for its provider.
export const pickOrWait = (
  pick: (out: ReadonlySet<AgentKind>) => ReturnType<typeof taskPick>,
  out: ReadonlySet<AgentKind> = new Set(),
) => {
  const p = pick(out)
  return 'pick' in p || !out.size ? p : pick(new Set())
}
// A new builder of a resolved factory: taskPick over builderModels (none: any agent), in the human's spawn bounds; neither
// row asks for another family, so the author is moot. Every one out: the first on in the bounds, the item waits for it
// (no list: out is not read, the first on waits). None on: the first entry, off (start parks it). null: every entry off
// (builderModels null), else none in the bounds.
export const linePick = (
  c: LineConfig | null | undefined,
  cls: string | null,
  x: { bounds: SpawnBounds; on: (a: AgentKind) => boolean; out?: ReadonlySet<AgentKind> },
): AgentConfig | null => {
  const own = builderModels(c, cls)
  if (!own) return null
  const models = own.length ? own : AGENTS.map((agent) => ({ agent })),
    on = AGENTS.filter(x.on),
    pick = (out: ReadonlySet<AgentKind>) =>
      taskPick({ models }, { bounds: x.bounds, on, out, author: { agent: 'claude' } })
  const r = pickOrWait(pick, own.length ? x.out : undefined)
  if ('pick' in r) return r.pick
  return models.some((e) => x.on(e.agent)) ? null : (models[0] ?? null)
}
// The planner of a run of class cls, before its builder (the human, 2026-12-16): only a class with plan (deep) plans (null: none,
// no plan stage). taskPick over the matrix row plan's models (none: any agent), only those that enforce read-only
// (AGENT_TRAITS roles: plan mode and denied write tools), in the human's spawn bounds, of another family than the
// builder (author) when the row says other; one not out (out), else the first (it waits for its provider). why: none
// fits, the item is built without a plan.
export const plannerPick = (
  c: LineConfig | null | undefined,
  cls: string | null,
  x: { bounds: SpawnBounds; on: (a: AgentKind) => boolean; out?: ReadonlySet<AgentKind>; author: AgentConfig },
): { pick: AgentConfig } | { why: string } | null => {
  if (!FACTORY_CLASSES[cls ?? '']?.plan) return null
  const row = c?.tasks?.plan ?? {},
    models = (row.models?.length ? row.models : AGENTS.map((agent) => ({ agent }))).filter(
      (e) => AGENT_TRAITS[e.agent].roles,
    )
  if (!models.length) return { why: 'no model of the plan row can be held read-only' }
  return rowPick({ ...row, models }, x)
}
const rowPick = (
  row: TaskRow,
  x: { bounds: SpawnBounds; on: (a: AgentKind) => boolean; out?: ReadonlySet<AgentKind>; author: AgentConfig },
) => pickOrWait((out) => taskPick(row, { bounds: x.bounds, on: AGENTS.filter(x.on), out, author: x.author }), x.out)
// The agent of a project's step (stepModels), picked as a planner is: in the human's spawn bounds, of another family
// than the builder (author) when its row says other, one not out, else the first. why: none fits.
export const stepPick = (
  s: Pick<StepRow, 'agent' | 'row' | 'write'>,
  tasks: EffectiveSettings['tasks'],
  x: Parameters<typeof rowPick>[1],
): { pick: AgentConfig } | { why: string } => {
  const models = stepModels(s, tasks),
    other = !s.agent && taskRows(tasks)[s.row ?? '']?.other
  return models.length
    ? rowPick({ models, ...(other && { other }) }, x)
    : { why: 'none of its models can be held read-only' }
}
// Why linePick gave none: every entry off, else none in the human's bounds.
export const noBuilder = (c: LineConfig | null | undefined, cls: string | null) =>
  because(builderModels(c, cls) ? 'builderBounds' : 'builderOff', {})
// The review entries of a resolved factory a reviewer may come from, in the order seats take them: not off, the builder's other family first
// (each family in the list's order).
export const reviewerOrder = (c: Pick<FactorySettings, 'tasks'> | null | undefined, builder: AgentKind) => {
  const on = lineModels({ factory: c ?? {} }, 'review').filter((e) => !e.off),
    same = (e: LineModel) => AGENT_TRAITS[e.agent].anthropic === AGENT_TRAITS[builder].anthropic
  return [...on.filter((e) => !same(e)), ...on.filter(same)]
}
// An agent's config (a line's, a bound's) as words: "claude opus high fast".
export const configText = (c: Omit<AgentConfig, 'agent'> & { agent: string }) =>
  [c.agent, c.model, c.effort, c.fast && 'fast'].filter(Boolean).join(' ')
// The reviewers' pool as configs, in reviewerOrder's order (FactoryReady.line.reviewers).
export const reviewerPool = (c: Pick<FactorySettings, 'tasks'> | null | undefined, builder: AgentKind): AgentConfig[] =>
  reviewerOrder(c, builder).map(({ off: _, ...e }) => e)
// A class's limits: its own, else the project's (FACTORY_DEFAULTS under its settings); an unknown class (an item's from
// before 0.11.0): the project's.
export const classLimits = (cls: string, c: Pick<FactorySettings, 'maxUsd' | 'maxTurns'> | null = null) => {
  const k = FACTORY_CLASSES[cls] ?? {}
  return {
    maxUsd: k.maxUsd ?? c?.maxUsd ?? FACTORY_DEFAULTS.maxUsd,
    maxTurns: k.maxTurns ?? c?.maxTurns ?? FACTORY_DEFAULTS.maxTurns,
    reviewers: k.reviewers ?? 1,
  }
}
// An item's reviewer seats from its class's reviewers: a document always has one (no review, no delivery).
export const seatsFor = (reviewers: number, doc: boolean) => Math.max(doc ? 1 : 0, reviewers)
export const FACTORY_CLASS = 'standard',
  FACTORY_PROTECTED_CLASS = 'deep'
export type FactoryClassBy = 'decide' | 'default' | 'kind' | 'rule' | 'protected' | 'human'
// The other agent family: a reviewer's (review or factory) by default, and the factory's fallback while one is out.
export const otherAgent = (a: AgentKind): AgentKind => (AGENT_TRAITS[a].anthropic ? 'codex' : 'claude')
