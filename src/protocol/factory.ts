// The factory line: its rules, states, the move table, the config and the queue order. Free of zod and node imports: the app bundles it.
import { AGENT_TRAITS } from '../agents.ts'
import type { ProjectId, TrackerArgs } from '../params-schema.ts'
import type {
  AgentConfig,
  DecisionSettings,
  FactorySettings,
  GateConfig,
  HostSettings,
  TaskRow,
} from '../settings-schema.ts'
import { AGENTS, type AgentKind } from './base.ts'
import { taskPick, taskRows, type SpawnBounds } from './board.ts'
import { because } from './factory-why.ts'
import type { Params } from './rpc.ts'
import type { EffectiveSettings } from './settings.ts'

export const ROLE_DENIED_TOOLS = ['Bash', 'Edit', 'Write', 'NotebookEdit'] // claude's write tools, never a role's: plan mode only asks before them
// A deep item's planner chat's mark (its opts.role): read-only as a role's, never one of [roles]. It hands in its plan
// with factory_plan, never claude's ExitPlanMode (an approval no one on the line answers).
export const PLANNER_ROLE = 'planner',
  PLANNER_DENIED_TOOLS = [...ROLE_DENIED_TOOLS, 'ExitPlanMode']
export const MAX_ROLE_BRIEF = 4000,
  MAX_ASK = 4000,
  MAX_ASKS = 3,
  MAX_ASK_OPTIONS = 6 // a brief's and a question's characters; questions an attempt
export const FACTORY_KIND = /^[a-z][a-z0-9-]{1,30}$/
export const MAX_KIND_INSTRUCTION = 2000,
  MAX_KIND_CRITERIA = 10,
  MAX_KIND_CRITERION = 500
export const FACTORY_ROUTE = { minN: 5, days: 30 }
// watch.model and decide.model (GateConfig): claude (one SDK turn, tools [], a call per question, its effort and fast) |
// a decision provider by name (providerOf: its protocol's API, all the questions in one call; its model over the
// provider's; its key a host secret; each call a usage row, agent typesafe). Never codex: codex exec runs
// an agent with shell and file tools, a read-only sandbox only limits what they write; the watch must have none.
// false: a settings layer's way to turn off a lower layer's watch or decide model (null in a patch deletes only its
// own); the effective factory settings never carry it.
const dropOff = <T extends { model?: unknown }>(x?: T) =>
  x?.model === false ? ((({ model: _, ...r }) => r)(x) as T) : x
export const factoryOf = <F extends FactorySettings>(f: F): F => ({
  ...f,
  watch: dropOff(f.watch),
  decide: dropOff(f.decide),
})
// A gate's model as one word (claude:<model>, <provider>, <provider>:<model>): what its evals, admissions and journal (by decide:<spec>) key on.
export const gateSpec = (c: GateConfig) =>
  c.agent === 'claude' ? `claude:${c.model ?? 'default'}` : c.model ? `${c.agent}:${c.model}` : c.agent
export const TYPESAFE_MODEL = 'jev-latest',
  TYPESAFE_URL = 'https://api.typesafe.ai/v1/',
  TYPESAFE_KEY = 'TYPESAFE_API_KEY'
export const DECISION_PROTOCOLS = ['systemone'] as const
export type DecisionProvider = Required<Omit<DecisionSettings, 'model'>> & Pick<DecisionSettings, 'model'>
// A host's decision provider by name (HostSettings.decision): typesafe's defaults under its own entry; null when the
// host has none of that name, or one without its url or key.
export const providerOf = (d: HostSettings['decision'], name: string): DecisionProvider | null => {
  const p = {
    protocol: 'systemone' as const,
    price: 'credits' as const,
    ...(name === 'typesafe' && { url: TYPESAFE_URL, key: TYPESAFE_KEY, model: TYPESAFE_MODEL }),
    ...(d && Object.hasOwn(d, name) && d[name]),
  }
  return p.url && p.key ? { ...p, url: p.url, key: p.key } : null
}
// ponytail: the Builder pack's rate ($19.99 / 20,000 credits); another pack prices a credit apart.
export const TYPESAFE_CREDIT_USD = 0.001
export const DECIDE_QUESTIONS = [
  'one_task',
  'clear',
  'fits',
  'injected',
  'duplicate',
  'class',
  'keep',
  'route',
] as const
export type DecideQuestion = (typeof DECIDE_QUESTIONS)[number]
// The decide model's numbers: pass, the probability an answer needs to take effect (unclear, a failure or less goes on
// to the product, then the human); admit, admitN: it decides alone only once its question's latest eval
// (factory.decide_eval) on this very model, of at least admitN decisions, agrees with the human on at least admit of
// them (else shadow: journaled only); votes: runs whose share of answers is the probability.
export const FACTORY_DECIDE = { pass: 0.9, admit: 0.9, admitN: 10, votes: 5 }
// A product's verdicts, by what it decides on; escalate leaves the matter to the human.
export const DECIDE_VERDICTS = {
  gate: ['go', 'clarify', 'defer', 'kill', 'research', 'escalate'],
  dispute: ['keep', 'drop', 'escalate'],
  question: ['answer', 'escalate'],
} as const
export type FactorySubject = keyof typeof DECIDE_VERDICTS
// What the human gives the gate: its verdicts but escalate.
export const GATE_VERDICTS = [
  'go',
  'clarify',
  'defer',
  'kill',
  'research',
] as const satisfies readonly (typeof DECIDE_VERDICTS.gate)[number][]
export type GateVerdict = (typeof GATE_VERDICTS)[number]
// What factory.list's decisions carry: the human's, those under way, and decide's answers; hostd keeps those of a
// matter still open (openOf).
export const LISTED_OUTCOMES: readonly FactoryDecision['outcome'][] = ['asked', 'watching']
// A decision the human answered, and one put to the human to confirm (escalated stays apart: the app shows it done).
export const ANSWERED: readonly FactoryDecision['outcome'][] = ['confirmed', 'rejected']
export const TO_CONFIRM: readonly FactoryDecision['outcome'][] = ['blocked', 'unsure', 'confirm']
export const listed = (d: Pick<FactoryDecision, 'pending' | 'outcome' | 'question'>) =>
  d.pending || LISTED_OUTCOMES.includes(d.outcome) || !!d.question
// One decision of the product, journaled (factory.decisions). key, run: the item it is on; matter: what it was asked
// (the proposal, the criterion and why, the question: agents' text, untrusted); verdict, reason, text (a question's
// answer): the product's, untrusted, null till it decides. watch: the watch's answer on its first point not in order
// with p ≥ pass (or its last: all in order), null unwatched. outcome: asked (the product's to decide), watching,
// applied (in effect), blocked (the watch said no), unsure (the watch was not sure), confirm (no watch, or the
// autopass paused: the human's to confirm), confirmed, rejected (the human said no), escalated (the product left it
// to the human, or gave none), void (the matter was settled meanwhile). pending: in Needs you, the human's now.
// watchUsd: the watch's dollars on it (the project's watch spend). revises: the decision of the product's it revises
// (factory.revise; subject, key, run and matter are that one's), null for a decision on a matter put to it.
// subject write: a line chat's tracker write a [[factory.writes]] rule applied (by rule <n>, outcome applied), on the item
// whose chat wrote; matter what it did.
// A fast decision (by decide:<model>): one question's answer (verdict) and p; matter the state it was asked on, watchUsd
// its dollars; outcome applied (in effect), shadow (not admitted, or advice on the human's own enqueue: journaled only)
// or unsure (gone on to the product or human).
export interface FactoryDecision {
  id: number
  project: ProjectId
  key: string
  run: number
  subject: FactorySubject | 'write'
  matter: string
  verdict: string | null
  reason: string | null
  text: string | null
  by: string
  watch: { point: string; answer: string; p: number; reason: string; model: string } | null
  outcome:
    | 'asked'
    | 'watching'
    | 'applied'
    | 'blocked'
    | 'unsure'
    | 'confirm'
    | 'confirmed'
    | 'rejected'
    | 'escalated'
    | 'void'
    | 'shadow'
  pending: boolean
  watchUsd: number
  ts: number
  updatedAt: number
  revises: number | null
  question?: DecideQuestion
  p?: number
}
// One run of the watch over the recorded set (factory.watch_eval): the product's decisions the human answered
// (confirmed, rejected, or blocked or doubted and then decided by the human), the latest 50, each asked as it was live
// with the journal as it stood then; agree: those where the watch was sure of the human's answer (four sure oks for an ok, a
// sure no for a no; a failure or a doubt agrees with nothing). weekly: hostd's own
// run, once a week for an admitted model (a fall below the bar takes its admission).
// question: a decide model's run on that question (factory.decide_eval): its fast decisions the human then answered
// in kind (the gate's go a yes to all, a clarify whose note starts with J1–J5 or a question's name that one's no; a
// dispute's keep or drop), each asked again on its state; agree: a sure answer the human's.
export interface FactoryWatchEval {
  model: string
  n: number
  agree: number
  at: number
  weekly: boolean
  question?: DecideQuestion
}
// A project's watch admission (factory.list), while it has watch.model: eval its latest; lost: a weekly run took it.
export interface FactoryAdmission {
  model: string
  eval: FactoryWatchEval | null
  admitted: boolean
  lost: boolean
}
export const FACTORY_DEFAULTS = {
  wip: 1,
  maxTurns: 30,
  maxUsd: 10,
  heldDays: 7,
  weekUsd: 20 as number | false,
}
// The merge queue's head yields to the next PR past these (factory-policy.ts headHeldOf): others' checks or GitHub's
// review pending, GitHub's merge blocked (not a conflict), the PR's update, gh failures in a row. same: a wait seen
// again within it continues its step.
export const FACTORY_HEAD = {
  pendingMs: 30 * 60_000,
  blockedMs: 10 * 60_000,
  updatingMs: 15 * 60_000,
  ghFails: 3,
  sameMs: 10 * 60_000,
}
export const FACTORY_PROTECTED = ['.github/**', '.duckdock/**'] // FactorySettings.protected when unset
// An item's loop: retries, defects (no commits, uncommitted work, no result document), failed checks, reviews or
// acceptances sent back to its builder before the human; stallTurns, a code item's turns in a row that change no file
// before the human. The diverge chain ends a loop that goes round without these.
// ponytail: FACTORY_LOOP, FACTORY_CLASSES and FACTORY_WATCH are mutable for hostd's tests (hostd-harness.ts tune), process-
// wide: two hostds of one test share them. Pass them in Deps if a test needs per-server values.
export const FACTORY_LOOP = { retries: 2, stallTurns: 3 }
// The built-in classes, in order (a raise goes up it): an item's budget (maxUsd, maxTurns; none: the project's) and
// its reviewers, how many pass it in turn (0: none, claimed goes straight to pr; a document always gets one). The gate
// sets an item's class once (decide's class question, else FACTORY_CLASS); a branch touching a protected path raises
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
// The models the line runs a task on: its own (factory.tasks.code for code and routine), else the matrix row's, else
// FACTORY_REVIEWERS for a review, code's for routine; code: [], any agent that is on (linePick).
export const lineModels = (s: Pick<EffectiveSettings, 'factory' | 'tasks'>, k: LineTask | 'routine'): LineModel[] => {
  const own = s.factory?.tasks?.[k === 'review' ? 'review' : 'code'],
    row = taskRows(s.tasks)[k]!.models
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
  const pick = (out: ReadonlySet<AgentKind>) =>
    taskPick({ ...row, models }, { bounds: x.bounds, on: AGENTS.filter(x.on), out, author: x.author })
  return pickOrWait(pick, x.out)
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
// The watch's numbers: silentMin, turnMin, repeats, the watchdog's thresholds (minutes and calls; past one an item gets
// a note); pass: the probability an answer needs (all "ok": in effect; any "no": blocked, to the human); blocks: blocked
// decisions in a row that pause the project's autopass (factory.resume); votes: as FACTORY_DECIDE's; admit, admitN: the
// watch decides alone only once admitted (FactoryAdmission), as FACTORY_DECIDE's, by factory.watch_eval.
export const FACTORY_WATCH = {
  silentMin: 15,
  turnMin: 60,
  repeats: 5,
  pass: 0.9,
  blocks: 3,
  votes: 5,
  admit: 0.9,
  admitN: 10,
}
export const FACTORY_REVISE = { maxItems: 2, maxUsd: 5 }
// queued → (planning: a deep item's read-only plan, plannerPick) → working → claimed (commits, clean tree) → reviewing (the reviewer chat's factory_verdict; a fail goes
// back to working) → pr (a draft PR) → merged | closed (the PR's outcome, from GitHub) → (merged, in its held window)
// kept | escaped (a revert of its landed SHA on the base branch within the window, or factory.escape). Only hostd
// moves an item, by its artifacts; waiting-human leaves only by factory.resolve (to queued, dropped, pr, already, claimed: the human's review again of its work, or working: a rework), and a pr item may be dropped by it.
// merged and after it, closed and dropped are off the line: the key can be enqueued again, as a new run. proposed (a
// line agent's factory.propose) waits in the gate: factory.gate's go (or an auto rule) queues it, defer parks it in
// deferred (go later), kill drops it; neither proposed nor deferred holds a wip place or starts. A kind other than
// code (FactoryKind) ends in a document, not a PR: working → claimed (its factory.result) → reviewing → delivered
// (waits for its acceptor: factory.accept, or a role's factory_accept_verdict) → accepted (off the line). delivered
// holds no wip place (the work is done). Accepted by a role, it is held heldDays: escaped by factory.escape, or by the
// role's own revert, within them. applied: a batch of tracker writes (FactoryItem.writes) let go, its checked rows
// written in the tracker on its go, never run on the line (off the line). A race's twin (raceOf) drops from working,
// claimed or reviewing: it lost, or its race is over. already: a code item whose builder found the
// task done on the base (factory.already, no commits), its review passed on the base: off the line, landed, no PR.
export type FactoryState =
  | 'proposed'
  | 'deferred'
  | 'queued'
  | 'planning'
  | 'working'
  | 'claimed'
  | 'reviewing'
  | 'pr'
  | 'merged'
  | 'kept'
  | 'escaped'
  | 'closed'
  | 'waiting-human'
  | 'dropped'
  | 'delivered'
  | 'accepted'
  | 'applied'
  | 'already'
// Every move an item can make (hostd's move refuses any other: a bug, not an input). merged from a run's state before
// pr: its work landed outside the line, a PR from its branch the human merged (prPoll's landed check).
const FACTORY_MOVES: Record<FactoryState, readonly FactoryState[]> = {
  proposed: ['queued', 'deferred', 'dropped'],
  deferred: ['queued', 'dropped', 'proposed'], // proposed: the human's go on it, its ticket not ready
  queued: ['working', 'planning', 'waiting-human', 'dropped', 'applied', 'proposed', 'merged'], // dropped: a product's go revised to kill before it starts; applied: a write batch; proposed: its kind changed at its start; planning: a deep item's start (plannerPick)
  planning: ['working', 'waiting-human', 'merged', 'dropped'], // working: its plan is in, or its planner gone with none to take its place; dropped: its plan split it into subtasks
  applied: [],
  already: [],
  working: ['claimed', 'waiting-human', 'merged', 'dropped'], // dropped: a race's twin that lost or parked (raceOf)
  claimed: ['reviewing', 'pr', 'waiting-human', 'merged', 'dropped'],
  reviewing: ['pr', 'delivered', 'working', 'waiting-human', 'already', 'merged', 'dropped'], // already: a pass on a factory_already claim
  delivered: ['accepted', 'working', 'waiting-human'],
  accepted: ['escaped'], // a role's acceptance, in its held window
  'waiting-human': ['queued', 'dropped', 'pr', 'already', 'working', 'claimed', 'merged'], // pr: the human's, over the reviewer (factory.resolve); already: the human's accept of a done-already claim; working: the human's rework, in the builder chat; claimed: the human's review again of its work (resolve to reviewing), claimed again on its HEAD
  pr: ['merged', 'closed', 'dropped', 'reviewing', 'working'], // reviewing: its PR's head moved past the reviewed commit (rereview); working: its PR conflicts with the base, the builder's to merge
  merged: ['kept', 'escaped'],
  kept: [],
  escaped: [],
  closed: [],
  dropped: ['queued'], // a product's kill revised to go (factory.revise)
}
export const canMove = (from: FactoryState, to: FactoryState) => FACTORY_MOVES[from].includes(to)
// factory.resolve takes only a waiting-human item, or a pr one dropped (its PR taken over outside the line: merged and
// closed come from GitHub alone). The refusal's text, or undefined when the item may be resolved.
export const resolveRefusal = (key: string, state: FactoryState, to: Params<'factory.resolve'>['to']) =>
  state === 'waiting-human' || (state === 'pr' && to === 'dropped')
    ? undefined
    : `${key} is ${state}; only a waiting-human item is resolved, or a pr one dropped`
// The line's stations in order (the lane draws a pip each).
export const STATIONS = ['in', 'build', 'check', 'reviewers', 'review', 'pr', 'merge', 'release'] as const
export type LineStation = (typeof STATIONS)[number]
type StateGroup =
  | 'offLine'
  | 'end'
  | 'dead'
  | 'gate'
  | 'synced'
  | 'running'
  | 'begun'
  | 'stepped'
  | 'treeHeld'
  | 'live'
  | 'started'
  | 'held'
  | 'afterMerge'
// The one table of the states (the human, 2026-12-17): each state at exactly one station, and its groups. merged is at
// release: its held window (D4). The sets below are its filters, in its order. hostd puts them into SQL (sqlIn), so the
// key order is part of the SQL text: reorder the keys only with that change in mind.
export const STATES: Record<FactoryState, { station: LineStation; is: readonly StateGroup[] }> = {
  proposed: { station: 'in', is: ['gate', 'synced'] },
  deferred: { station: 'in', is: ['gate', 'synced'] },
  queued: { station: 'in', is: ['synced'] },
  planning: { station: 'build', is: ['running', 'begun', 'live'] },
  working: { station: 'build', is: ['running', 'begun', 'live'] },
  claimed: { station: 'check', is: ['running', 'stepped', 'treeHeld', 'live'] },
  reviewing: { station: 'reviewers', is: ['running', 'stepped', 'treeHeld', 'live'] },
  pr: { station: 'pr', is: ['treeHeld', 'live'] },
  'waiting-human': { station: 'build', is: ['live'] },
  delivered: { station: 'review', is: ['started'] },
  merged: { station: 'release', is: ['offLine', 'held', 'afterMerge'] },
  kept: { station: 'release', is: ['offLine', 'end', 'afterMerge'] },
  escaped: { station: 'release', is: ['offLine', 'end', 'dead', 'afterMerge'] },
  closed: { station: 'pr', is: ['offLine', 'end', 'dead'] },
  dropped: { station: 'in', is: ['offLine', 'end', 'dead'] },
  accepted: { station: 'release', is: ['offLine', 'end', 'held'] },
  applied: { station: 'release', is: ['offLine', 'end'] },
  already: { station: 'release', is: ['offLine', 'end'] },
}
const statesIn = (g: StateGroup): readonly FactoryState[] =>
  (Object.keys(STATES) as FactoryState[]).filter((s) => STATES[s].is.includes(g))
// OFF_LINE: the key is free for a new run; ENDS: a run's end (merged still waits on its window).
export const OFF_LINE = statesIn('offLine')
export const ENDS = statesIn('end')
export const DEAD = statesIn('dead') // a run that ended with none of its code kept
export const GATE = statesIn('gate') // at the gate: no wip place, never starts
// Not started: kept as the tracker has it (sync), and what a hub may move (factory.release).
export const SYNCED = statesIn('synced')
export const RUNNING = statesIn('running')
// A run's start: its first move to one of these (its ticket goes to started then).
export const BEGUN = statesIn('begun')
// Past its claim: the line steps the item alone (factory-engine step).
export const STEPPED = statesIn('stepped')
// The line judges or lands its builder's commit: the builder's board wakes wait (it would move its tree).
export const TREE_HELD = statesIn('treeHeld')
// A chat bound to an item in one of these may write to the tracker (FactoryWrite) and propose.
export const LIVE = statesIn('live')
export const STARTED = [...LIVE, ...statesIn('started')] // a blocker then holds its merge, not its start
export const HELD = statesIn('held') // its held window may be open (factory.escape)
export const AFTER_MERGE = statesIn('afterMerge') // a landed run's release may wait
// Landed: a document accepted, code merged (or kept past its window); doc: its kind is done by a document.
export const landed = (s: FactoryState, doc: boolean) =>
  doc ? s === 'accepted' : s === 'merged' || s === 'kept' || s === 'already'
// A project's queue (tick's starts, factory.rank, its position): its queued items not blocked, by rank, then as put
// on (at: an item's put-on time, a row's created_at or a FactoryItem's createdAt).
const rankThen =
  <T extends { rank: number }>(at: (x: T) => number) =>
  (a: T, b: T) =>
    a.rank - b.rank || at(a) - at(b)
// An item in its project's queue: queued and not blocked. Only such an item moves in it (factory.rank).
export const rankable = (x: { state: FactoryState; blocked: unknown }) => x.state === 'queued' && !x.blocked
export const queueOf = <T extends { state: FactoryState; blocked: unknown; rank: number }>(
  items: readonly T[],
  at: (x: T) => number,
) => items.filter(rankable).sort(rankThen(at))
// The merge queue ([factory.merge]: hostd merges a project's PRs one at a time, its head first): each project's pr
// keys, by rank, then as put on (at, as queueOf's).
export const mergeQueueOf = <T extends { project: ProjectId; key: string; state: FactoryState; rank: number }>(
  items: readonly T[],
  at: (x: T) => number,
) => {
  const q: Partial<Record<ProjectId, string[]>> = {}
  for (const x of items.filter((x) => x.state === 'pr').sort(rankThen(at))) (q[x.project] ??= []).push(x.key)
  return q
}
// factory.rank's new ranks: queue, a project's (queueOf); key goes before the one keyed before (null: last). Between
// two ranks: the middle; two of one rank: those of it from there on go halfway to the next rank, key halfway to them.
// Ranks too close to split (a float's end): the whole queue renumbered 1..n. null: before is not in the queue.
// factory.enqueue before: a ticket that did not take the place asked, and why: the key it was to go before left the
// queue meanwhile (it went last), or it waits at the gate or on its blockers (no place in the queue kept). The clients
// word it.
export type PlaceNote = { key: string; why: 'gone' | 'gate' | 'blocked'; before?: string }
export const rerank = (queue: readonly { key: string; rank: number }[], key: string, before: string | null) => {
  if (before === key) return []
  const q = queue.filter((x) => x.key !== key),
    i = before === null ? q.length : q.findIndex((x) => x.key === before)
  if (i < 0) return null
  const lo = q[i - 1]?.rank,
    hi = q[i]?.rank
  if (lo === undefined && hi === undefined) return []
  const up =
    lo === undefined || hi === undefined || lo < hi
      ? hi
      : (hi + (q.slice(i).find((x) => x.rank > hi)?.rank ?? hi + 2)) / 2
  const out = [
    { key, rank: lo === undefined ? hi! - 1 : up === undefined ? lo + 1 : (lo + up) / 2 },
    ...(up === hi ? [] : q.slice(i).flatMap((x) => (x.rank === hi ? [{ key: x.key, rank: up! }] : []))),
  ]
  // In order after it: each rank over the one before, or equal to it where both were equal and neither is key.
  const to = new Map(out.map((x) => [x.key, x.rank])),
    line = [...q.slice(0, i), { key, rank: NaN }, ...q.slice(i)],
    rs = line.map((x) => to.get(x.key) ?? x.rank)
  const fine = rs.every(
    (r, j) =>
      j === 0
      || r > rs[j - 1]!
      || (r === rs[j - 1] && line[j]!.key !== key && line[j - 1]!.key !== key && line[j]!.rank === line[j - 1]!.rank),
  )
  return fine ? out : line.map((x, j) => ({ key: x.key, rank: j + 1 }))
}
// A line chat's tracker write (tracker.call from the chat of an item in working, claimed, reviewing, pr or
// waiting-human): applied at once when a [[factory.writes]] rule (FactoryWriteRule) covers it, else a row of its item's
// open write batch, one FP-<n> in proposed (a new one when none waits). args: as tracker.call passed them (key resolved,
// no origin). was: its ticket as read at the proposal (a keyed op's): at its updatedAt, title and body (an edit's
// diff), moved on past each of the line's own writes to it (its status comment, this batch's rows); a row whose ticket's
// updatedAt differs at the go, or as the go reaches it, is changed and can't be applied. parts: an edit's changed parts.
// why: what put it at the gate. done: applied, what it did ("edited DD-74").
export const FACTORY_WRITE_OPS = ['edit', 'comment', 'link', 'move', 'create'] as const
export type FactoryWriteOp = (typeof FACTORY_WRITE_OPS)[number]
export const FACTORY_WRITE_PARTS = ['kind', 'criteria', 'title', 'body'] as const
export type FactoryWritePart = (typeof FACTORY_WRITE_PARTS)[number]
// Where a proposal comes from, as an auto-pass rule ([[factory.auto]]) names it.
export const FACTORY_AUTO_FROM = ['agent', 'chat', 'tracker'] as const
export interface FactoryWrite {
  op: FactoryWriteOp
  args: TrackerArgs
  was?: { at: string; title: string; body: string }
  parts?: FactoryWritePart[]
  why: string
  changed?: true
  done?: string
}
// What the work makes: code (commits, a PR) or a markdown document (factory.result); a kind of [factory.kinds] says
// which by its done. A ticket's is its description's "Kind: <name>" line (read with its text); an FP-<n>
// proposal's is suggested by it and set by the human at the gate. A kind neither built in nor configured is refused.
export type FactoryKind = string
export const FACTORY_KINDS = ['code', 'research', 'analytics', 'experiment', 'plan'] as const // built in: code by commits, the rest documents
export const MAX_FACTORY_RESULT = 100_000 // a document's characters
export const MAX_SUBTASKS = 6 // a plan's subtasks (factory.plan)
// One criterion's answer; text: the criterion, as hostd put it to the reviewer.
export interface FactoryCriterion {
  id: string
  text: string
  pass: boolean
  evidence: string
}
// A review's answer for one round (each claimed → reviewing is one); sha: the HEAD it reviewed.
export interface FactoryVerdict {
  run: number
  round: number
  sha: string | null
  pass: boolean
  criteria: FactoryCriterion[]
  notes: string
  ts: number
}
export type FactoryClassBy = 'decide' | 'default' | 'kind' | 'protected' | 'human'
// The other agent family: a reviewer's (review or factory) by default, and the factory's fallback while one is out.
export const otherAgent = (a: AgentKind): AgentKind => (AGENT_TRAITS[a].anthropic ? 'codex' : 'claude')
// A provider (agent + account, key "agent:account") out for the whole host after an outage: its items wait till a
// probe or the human (factory.providerResume) brings it back. until: the next probe (a backoff, or
// the full usage window's reset); account: the account's id; waits: its outages and failed probes in a row.
// A member's room (factory.room), as its hub reads it each tick: by git project with an origin (originKey). wip: the
// cap (host: null none); held: the wip places held now (factory.list slots); queued: those waiting for one; keys: the
// line's (not off it, the gate's too); builder: the project's builder agent and its account as resolved (null: no
// working one); out: the host's providers out. hub: the hub this host joined and its epoch (null none).
export interface FactoryRoom {
  hub: { name: string; epoch: number } | null
  wip: number | null
  held: number
  queued: number
  out: { agent: AgentKind; account: string }[]
  projects: RoomProject[]
}
export interface RoomProject {
  project: ProjectId
  origin: string
  factory: boolean
  intake: string | null
  wip: number
  held: number
  queued: number
  halted: boolean
  keys: string[]
  builder: { agent: AgentKind; account: string | null }
}
// A hub's claim on a ticket of an origin in its epoch (hub_claims, hub-line.ts): held (by host: only it may put the
// key), releasing (hub.move's factory.release sent to from: refused to all), moving (released, its enqueue sent to to:
// granted to to alone), conflict (on hosts' lines at once when the epoch began: refused to all till hub.resolve), free
// (no host; why: what its placing waits for). epoch: the hub's epoch it was decided in.
export type HubClaimState = 'held' | 'releasing' | 'moving' | 'conflict' | 'free'
export interface HubClaim {
  origin: string
  key: string
  host: string | null
  hosts: string[]
  state: HubClaimState
  from: string | null
  to: string | null
  epoch: number
  at: number
  why: string | null
}
// What a hub sees (hub-line.ts linesNow, the mock's hubLines; off the wire): its epoch, the origins active in it
// (each host that may have one joined it), the claims, the members' rooms (online: on line with a report under 60 s;
// at: its time), and the conflict claims' keys and hosts.
export interface HubLines {
  epoch: number
  active: string[]
  claims: HubClaim[]
  rooms: (FactoryRoom & { host: string; online: boolean; at: number })[]
  conflicts: { origin: string; key: string; hosts: string[] }[]
}

export interface ProviderOut {
  key: string
  agent: AgentKind
  account: string
  label?: string // the account's email, else its plan or key provider
  until: number
  reason: string
  waits: number
}
