// The factory line as data: its steps in order, where an item stands, and what each place means. Free of zod and node
// imports: the app bundles it.
import { AGENT_TRAITS } from '../agents.ts'
import type { AgentConfig, FactorySettings } from '../settings-schema.ts'
import { AGENTS } from './base.ts'
import { taskRows } from './board.ts'
import { readsDiff, readWhen, type Holds, type When, type WhenFacts } from './factory-when.ts'
import type { EffectiveSettings } from './settings.ts'

// An item is in one phase. proposed (a line agent's factory.propose, a chat's, the tracker's) waits at the gate: the
// human's go (or a rule's) queues it, defer parks it in deferred (go later), kill ends it dropped. queued waits for
// a place. running stands at one step of the line. ended has its end. A park keeps the item at its step and opens its
// wait hold: it goes on only by the human's acts on that wait (ACTS, factory-acts.ts).
export const PHASES = ['proposed', 'deferred', 'queued', 'running', 'ended'] as const
export type Phase = (typeof PHASES)[number]

export type BuiltIn = 'plan' | 'build' | 'check' | 'review' | 'pr' | 'merge' | 'window' | 'accept'
// A project's own step ([factory.steps.<name>]): the built-in step whose place it shares (its base), then its name. The
// word alone says what its place means, in hostd's SQL too.
export type OwnStep = `${BuiltIn}/${string}`
export type StepId = BuiltIn | OwnStep
// use: a step of the line's own code; run: a command of the project; ask: a decision that a role or the human makes;
// agent: a chat of the project's own instruction.
type StepType = 'use' | 'run' | 'ask' | 'agent'
export interface StepRow {
  id: StepId
  type: StepType
  title?: string // a project's step's: its own words; a built-in one has its i18n key (lane.st.<id>)
  outcomes: readonly string[]
  // Where an outcome leads (nextOf); one without a goal goes forward. A goal at the step or before it is one of the
  // item's attempts, unless free.
  on?: Readonly<Record<string, { to: StepId | EndId | 'hold'; free?: true }>>
  // The item walks the step only with all of these. kind: what its work ends in (code: commits, a PR; doc: a document).
  // class: its class's plan stage, or at least one reviewer. rule: [factory] check, [factory.merge].
  when?: { kind?: 'code' | 'doc'; class?: 'plan' | 'reviewers'; rule?: 'check' | 'merge' }
  // As [factory.steps] sets it (lineOf). only: its when, with the one above. off: passed over. minutes: how long an item
  // may stand there before it is the human's. skip: the review's.
  only?: When
  off?: true
  minutes?: number
  skip?: readonly ('race' | 'diverge')[]
  // A project's run: its [scripts.run] names, their commands read from the settings at each run; every: the seconds
  // between two runs of one that says not yet. Its ask: who answers, and the question it puts (a built-in accept's too).
  run?: readonly string[]
  every?: number
  ask?: string
  question?: string
  // Its agent: the model, or the matrix row it comes from (stepPick; the review's row too), and the human's instruction.
  // It only reads, unless write: then its commit is the item's, and goes back to the first step that judged the one
  // before (the outcome moved).
  agent?: AgentConfig
  row?: string
  instruction?: string
  write?: true
}
// plan: a deep item's read-only plan (plannerPick). build: its builder's turns. check: the project's check, before the
// reviewers. review: the reviewers' factory_verdict. pr: its PR made, its merge the human's. merge: its PR merged by
// [factory.merge]. window: merged, its revert watched for heldDays (D4). accept: its acceptor's word on a document (the
// act choose, or a role's factory_outcome).
// split: its plan made it subtasks. already: its task was done on the base (factory.already), as its builder claims,
// then as its review agrees. diverge: a review loop that goes to another builder, with retries of its own. unchecked: a
// check set since the round began. merged, closed: as the forge has its PR; moved: the PR's head is past the judged
// commit; behind: its builder merges the moved base in, with no conflict (each round needs a move of the
// base); off: no rule merges it any more.
export const LINE: readonly (StepRow & { id: BuiltIn })[] = [
  {
    id: 'plan',
    type: 'use',
    outcomes: ['pass', 'split'],
    on: { split: { to: 'dropped' } },
    when: { class: 'plan' },
  },
  { id: 'build', type: 'use', outcomes: ['pass', 'already'] },
  {
    id: 'check',
    type: 'run',
    outcomes: ['pass', 'fail'],
    on: { fail: { to: 'build' } },
    when: { kind: 'code', rule: 'check' },
  },
  {
    id: 'review',
    type: 'use',
    outcomes: ['pass', 'fail', 'diverge', 'already', 'unchecked'],
    on: {
      fail: { to: 'build' },
      diverge: { to: 'build', free: true },
      already: { to: 'already' },
      unchecked: { to: 'check', free: true },
    },
    when: { class: 'reviewers' },
  },
  {
    id: 'pr',
    type: 'use',
    outcomes: ['pass', 'merged', 'moved', 'closed'],
    on: { merged: { to: 'window' }, moved: { to: 'check', free: true }, closed: { to: 'closed' } },
    when: { kind: 'code' },
  },
  {
    id: 'merge',
    type: 'use',
    outcomes: ['merged', 'moved', 'conflict', 'behind', 'fail', 'off', 'closed'],
    on: {
      merged: { to: 'window' },
      moved: { to: 'check', free: true },
      conflict: { to: 'build' },
      behind: { to: 'build', free: true },
      fail: { to: 'build' },
      off: { to: 'pr', free: true },
      closed: { to: 'closed' },
    },
    when: { kind: 'code', rule: 'merge' },
  },
  {
    id: 'window',
    type: 'use',
    outcomes: ['kept', 'escaped'],
    on: { kept: { to: 'kept' }, escaped: { to: 'escaped' } },
    when: { kind: 'code' },
  },
  {
    id: 'accept',
    type: 'ask',
    outcomes: ['accept', 'reject'],
    on: { accept: { to: 'accepted' }, reject: { to: 'build' } },
    when: { kind: 'doc' },
  },
]

// How a run ended. dead: none of its code is kept. kept, escaped: the window over, or a revert of its landed sha in it
// (the act escape too; a document's, after a role accepted it). closed: its PR, unmerged. dropped: by the human, the
// product, a split or a lost race. already: its task was done on the base (factory.already), no PR. applied: a batch of
// tracker writes (FactoryItem.writes) let go, never run on the line.
const ENDS = {
  kept: {},
  escaped: { dead: true },
  closed: { dead: true },
  dropped: { dead: true },
  accepted: {},
  already: {},
  applied: {},
} as const satisfies Record<string, { dead?: true }>
export type EndId = keyof typeof ENDS
const isEndId = (p: Place): p is EndId => p in ENDS

// An item's place in one word: its phase, its step while it runs, its end once ended, hold while it is parked (its step
// stays in the item). The journal's from and to are these words.
export type Place = Exclude<Phase, 'running' | 'ended'> | StepId | EndId | 'hold'
const BEFORE = ['proposed', 'deferred', 'queued'] as const
export const PLACES: readonly Place[] = [...BEFORE, ...LINE.map((s) => s.id), 'hold', ...(Object.keys(ENDS) as EndId[])]
export interface Standing {
  phase: Phase
  step: StepId | null // running alone
  end: EndId | null // ended alone
}
// hold: hostd's row says it; an item on the wire by its wait (push: the human's To PR of a parked one). A project's step
// past the PR that waits for the human keeps its place: its PR, or its landed work, is followed there (standsFast).
export const placeOf = (x: Standing & { hold?: unknown; waits?: unknown }): Place =>
  (x.hold || (Array.isArray(x.waits) && x.waits.some((w: { kind: string }) => w.kind === 'hold' || w.kind === 'push')))
  && !(x.step && standsFast(x.step))
    ? 'hold'
    : (x.step ?? x.end ?? (x.phase as Exclude<Phase, 'running' | 'ended'>))
// A place as an item's fields. A park keeps the fields it has.
export const standingAt = (p: Exclude<Place, 'hold'>): Standing =>
  isStep(p)
    ? { phase: 'running', step: p, end: null }
    : isEndId(p)
      ? { phase: 'ended', step: null, end: p }
      : { phase: p, step: null, end: null }

// What a place means comes from its position on the line, never from a list of names: a step put into the line gets
// these by where it stands.
export const isOwn = (p: string): p is OwnStep => p.includes('/')
export type BasePlace = Exclude<Place, OwnStep>
export const baseOf = (p: Place) => (isOwn(p) ? p.slice(0, p.indexOf('/')) : p) as BasePlace
// A step's name as [factory.steps] has it.
export const nameOf = (p: string) => p.slice(p.indexOf('/') + 1)
const pos = (p: Place) => LINE.findIndex((s) => s.id === baseOf(p))
export const isStep = (p: Place): p is StepId => pos(p) >= 0
const within = (p: Place, from: StepId | null, to: StepId) =>
  isStep(p) && (!from || pos(p) > pos(from)) && pos(p) < pos(to)
// At the gate: no wip place, never starts.
export const atGate = (p: Place) => p === 'proposed' || p === 'deferred'
// Not started: kept as the tracker has it (sync), and what a hub may move (factory.release).
export const notStarted = (p: Place) => (BEFORE as readonly Place[]).includes(p)
// It takes a wip place: its work goes on, before its PR.
export const takesWip = (p: Place) => within(p, null, 'pr')
// A run's start: its first move to one of these (its ticket goes to started then).
export const isBegun = (p: Place) => takesWip(p) && !isJudging(p)
export const standsFast = (p: Place) => isOwn(p) && !takesWip(p)
// Its builder's commit is judged: the line steps the item alone.
export const isJudging = (p: Place) => within(p, 'build', 'pr')
// The line judges or lands its builder's commit: the builder's board wakes wait (it would move its tree).
export const holdsTree = (p: Place) => within(p, 'build', 'window')
// Its PR is open.
export const hasPr = (p: Place) => within(p, 'review', 'window')
// A chat bound to an item here may write to the tracker (FactoryWrite) and propose.
export const isLive = (p: Place) => within(p, null, 'window') || p === 'hold'
// Started and not over: a blocker then holds its merge, not its start.
export const isStarted = (p: Place) => isLive(p) || p === 'accept'
// A run's end (an item in its window still waits on it).
export const isEnd = (p: Place) => isEndId(p)
// The key is free for a new run.
export const isOffLine = (p: Place) => baseOf(p) === 'window' || isEndId(p)
// It ended with none of its code kept.
export const isDead = (p: Place) => isEndId(p) && 'dead' in ENDS[p]
// Its held window may be open (the act escape): merged, or a document that a role accepted.
export const hasWindow = (p: Place) => baseOf(p) === 'window' || p === 'accepted'
// A merged run: its release may wait.
export const isAfterMerge = (p: Place) => baseOf(p) === 'window' || p === 'kept' || p === 'escaped'
// Landed: a document accepted, code merged (or kept past its window); doc: its kind is done by a document.
export const landed = (p: Place, doc: boolean) =>
  doc ? p === 'accepted' : baseOf(p) === 'window' || p === 'kept' || p === 'already'
// The places a rule holds at, a project's step by its base, for hostd's SQL (sqlIn) and the table of the acts.
export const placesWhere = (f: (p: Place) => boolean) => PLACES.filter(f)

// The moves that no step's outcome makes: the gate's, a run's start, and what the human or hostd does with an item
// whatever its step says.
const MOVES: Partial<Record<Place, readonly Place[]>> = {
  proposed: ['queued', 'deferred', 'dropped'],
  deferred: ['queued', 'dropped', 'proposed'], // proposed: the human's go on it, its ticket not ready
  queued: ['build', 'plan', 'hold', 'dropped', 'applied', 'proposed', 'window'], // dropped: a product's go revised to kill before it starts; applied: a write batch; proposed: its kind changed at its start
  hold: ['queued', 'dropped', 'pr', 'already', 'build', 'window'], // pr: the human's, over the reviewer (the act toPr); already: the human's accept of a done-already claim; build: the human's rework, in the builder chat; also a judging step (canMove): the human's review again of its work (the act reviewAgain)
  dropped: ['queued'], // a product's kill revised to go (factory.revise)
  accepted: ['escaped'], // a role's acceptance, in its held window
}
// hold: from each step before the PR, from accept and from a project's step. dropped: the human, or a race's twin that
// lost. window: its work landed, also outside the line (prPoll's landed check), on a step after the merge first. review:
// a race's item takes the build of its twin that passed. A project's step: run again as it stands; after the merge a
// revert escapes it.
export const canMove = (from: Place, to: Place): boolean =>
  !isStep(from)
    ? (from === 'hold' && isJudging(to))
      || !!MOVES[from]?.some((x) => x === to || (isOwn(to) && (from === 'hold' || x === baseOf(to))))
    : to === 'hold'
      ? takesWip(from) || from === 'accept' || isOwn(from)
      : to === 'dropped' || baseOf(to) === 'window'
        ? within(from, null, 'window') || (isOwn(from) && to === from)
        : to === 'escaped'
          ? isOwn(from) && baseOf(from) === 'window'
          : to === 'review'
            ? within(from, 'plan', 'review')
            : isOwn(from) && to === from

// What an item's own line is made of: its kind's work, its class, its project's rules.
export interface LineFacts {
  doc: boolean
  plan: boolean
  reviewers: number
  check: boolean // [factory] check is set
  merge: boolean // [factory.merge] is set
  about?: WhenFacts // what a project's when reads; absent: nothing known of it
  more?: boolean // a raise may still give it a reviewer (factory.line)
}
// Whether the item walks the step, and what passes it over. now: what the line goes by (readWhen). by: off; work (code or a
// document); class (no plan stage, no reviewer); rule ([factory] check, [factory.merge]); merge (it stands between the
// PR and a merge that the line does not make); when, its keys the ones that say so; went (it stands
// behind the item, which did not walk it, though it would now).
export interface Walk extends Holds {
  by?: 'off' | 'work' | 'class' | 'rule' | 'merge' | 'when' | 'went'
}
function walkAt(line: readonly StepRow[], s: StepRow, f: LineFacts): Walk & { now: boolean } {
  const w = readWhen(s.only, f.about)
  const by = s.off
    ? 'off'
    : s.when?.kind && (s.when.kind === 'doc') !== f.doc
      ? 'work'
      : s.when?.class && !(s.when.class === 'plan' ? f.plan : f.reviewers > 0)
        ? 'class'
        : s.when?.rule && !f[s.when.rule]
          ? 'rule'
          : null
  if (by === 'class' && s.when?.class === 'reviewers' && f.more && w.is !== 'no')
    return { is: 'unknown', by, now: false }
  if (by) return { is: 'no', by, now: false }
  const own = { ...w, ...(w.is !== 'yes' && { by: 'when' as const }) }
  if (w.is === 'no' || !(isOwn(s.id) && baseOf(s.id) === 'pr')) return own
  const m = walkAt(
      line,
      line.find((x) => x.id === 'merge')!,
      f,
    ),
    now = w.now && m.now
  return m.is === 'no' || w.is === 'yes'
    ? { is: m.is, ...(m.is !== 'yes' && { by: 'merge' as const }), now }
    : { ...own, now }
}
const walks = (line: readonly StepRow[], s: StepRow, f: LineFacts) => walkAt(line, s, f).now
// Whether the item's line has the step, on the facts as they are now.
export const walksTo = (line: readonly StepRow[], id: StepId, f: LineFacts): boolean =>
  line.some((s) => s.id === id && walks(line, s, f))
// The steps that the item walks, in order; at: where it stands now, always one of them.
export const walkOf = (f: LineFacts, at?: StepId | null, line: readonly StepRow[] = LINE) =>
  line.filter((s) => walks(line, s, f) || s.id === at)
// Each step of the line: whether the item walks it, unknown while a diff or a project's step to come may say (factory.line).
// at: where it stands, always one of them; those before it have said what they say. A raise comes with a
// commit, so it changes no step before the build. A step behind it was walked or passed over, never unknown: a project's
// by its outcome on this commit, whatever its condition says now; a built-in one by what the line goes by.
export function pathOf(line: readonly StepRow[], f: LineFacts, at?: StepId | null): (Walk & { id: StepId })[] {
  const steps: string[] = [],
    here = line.findIndex((s) => s.id === at),
    built = line.findIndex((s) => s.id === 'build')
  return line.map((s, i) => {
    const past = i < Math.max(here, built),
      yet = { ...f.about?.yet, steps: [...steps], ...(past && { class: [] }) },
      { now, ...w } = walkAt(line, s, {
        ...f,
        more: f.more && !past,
        ...(f.about && { about: { ...f.about, yet } }),
      })
    if (isOwn(s.id) && i >= here && w.is !== 'no') steps.push(nameOf(s.id))
    if (s.id === at) return { id: s.id, is: 'yes' }
    if (i >= here) return { id: s.id, ...w }
    const walked = isOwn(s.id) && f.about ? Object.hasOwn(f.about.steps, nameOf(s.id)) : now
    if (walked) return { id: s.id, is: 'yes' }
    if (now) return { id: s.id, is: 'no', by: 'went' }
    // an unknown fact holds nothing: the parts of a not did not pass it over
    const keys = w.is === 'no' ? w.keys : w.keys?.filter((k) => !k.startsWith('not.'))
    return { id: s.id, is: 'no', ...(w.by && { by: w.by }), ...(keys && { keys }) }
  })
}
// Whether an outcome of a step takes an attempt: it goes back, or to the step itself, and not for free.
export function spendsAt(line: readonly StepRow[], step: StepId, outcome: string): boolean {
  const on = line.find((s) => s.id === step)?.on,
    goal = on && Object.hasOwn(on, outcome) ? on[outcome]! : undefined,
    n = line.findIndex((s) => s.id === goal?.to)
  return !!goal && n >= 0 && !goal.free && n <= line.findIndex((s) => s.id === step)
}
// Where an outcome of a step leads, on the facts as they are now: its goal, or forward. A step that the item does not
// walk is passed over to the next one it walks. hold: the human's, or a way back with no attempt left; spends: one that
// takes an attempt.
export function nextOf(
  line: readonly StepRow[],
  step: StepId,
  outcome: string,
  f: LineFacts & { retryLeft: boolean },
): { to: StepId | EndId | 'hold'; spends: boolean } {
  const at = line.findIndex((s) => s.id === step)
  if (!line[at]?.outcomes.includes(outcome)) throw new Error(`the step ${step} has no outcome ${outcome}`)
  const on = line[at].on,
    goal = on && Object.hasOwn(on, outcome) ? on[outcome] : undefined // a project's word may be "constructor"
  if (goal && (goal.to === 'hold' || isEndId(goal.to))) return { to: goal.to, spends: false }
  const n = goal ? line.findIndex((s) => s.id === goal.to) : at + 1,
    spends = spendsAt(line, step, outcome),
    to = line.slice(n).find((s) => walks(line, s, f))
  if (n < 0 || !to) throw new Error(`the line ends at ${step}: ${outcome} leads nowhere`)
  return spends && !f.retryLeft ? { to: 'hold', spends: false } : { to: to.id, spends }
}
// Where a step's agent that committed takes the item: where its outcome leads, or to the first step that judged the
// commit before (back) if that one is earlier. A build is judged again anyway. The outcome spends its attempt either way.
export function movedOf(line: readonly StepRow[], step: StepId, outcome: string, f: Parameters<typeof nextOf>[3]) {
  const goal = nextOf(line, step, outcome, f)
  if (!isStep(goal.to) || goal.to === 'build') return { ...goal, back: false }
  const n = (p: Place) => line.findIndex((s) => s.id === p),
    { to } = nextOf(line, step, 'moved', f)
  return n(to) < Math.min(n(goal.to), n(step)) ? { to, spends: goal.spends, back: true } : { ...goal, back: false }
}
// Whether the item may go there: by the fixed moves, or by an outcome of its step (hostd's machine refuses any other: a
// bug, not an input).
export const reaches = (line: readonly StepRow[], from: Place, to: Place, f: Parameters<typeof nextOf>[3]) =>
  canMove(from, to)
  || (isStep(from) && !!line.find((s) => s.id === from)?.outcomes.some((o) => nextOf(line, from, o, f).to === to))

export type OwnLine = { line: readonly StepRow[]; error?: undefined } | { line?: undefined; error: string }
// The outcomes that GitHub and the window make: no word of a project, no answer of its step.
const TAKEN = ['merged', 'moved', 'closed', 'off', 'kept', 'escaped']
export const wordsIn = (s: Pick<StepRow, 'outcomes'>) => s.outcomes.filter((x) => !TAKEN.includes(x))
// A built-in step's settings: where each key holds. No place of it, no type: those are its code's.
const SETS: Record<string, readonly BuiltIn[]> = {
  off: ['plan', 'check', 'review', 'merge'],
  when: ['plan', 'check', 'review', 'merge'],
  minutes: ['plan', 'build', 'check', 'review'],
  skip: ['review'],
  row: ['review'],
  ask: ['accept'],
  question: ['accept'],
  use: LINE.map((s) => s.id),
}
// The key of each type of a project's step that no other type has.
const OF = { every: 'run', question: 'ask', row: 'agent', instruction: 'agent', write: 'agent' } as const
// The models of a project's agent: its own, or its matrix row's (none: any agent); without write, those that can be held
// read-only, as a reviewer's.
export const stepModels = (
  s: { agent?: AgentConfig; row?: string; write?: boolean },
  tasks: EffectiveSettings['tasks'],
): AgentConfig[] => {
  const own = s.agent ? [s.agent] : taskRows(tasks)[s.row ?? '']?.models
  return (own?.length ? own : AGENTS.map((agent) => ({ agent }))).filter(
    (e) => s.write || AGENT_TRAITS[e.agent].reviews,
  )
}
// What is wrong with an event that a hook names (hostd's factory-hooks.ts eventsOf tells them); null: nothing.
const EVENTS = ['held', 'queued', 'started', 'pr', 'merged', 'ended', ...Object.keys(ENDS).map((x) => `ended:${x}`)]
function notEvent(line: readonly StepRow[], e: string): string | null {
  if (EVENTS.includes(e)) return null
  const [kind, name, word] = e.split(':'),
    s = kind === 'step' && line.find((s) => nameOf(s.id) === name)
  if (!s) return `${EVENTS.join(', ')}, or step:<step> with a step of the line`
  return e === `step:${name}` || (e === `step:${name}:${word}` && wordsIn(s).includes(word!))
    ? null
    : `step:${name}, or it with one of :${wordsIn(s).join(', :')}`
}
// A project's line: the built-in one with [factory.steps] put in, in the order that after and before say (several at one
// place: as the settings list them), or what is wrong with it, as "<path> must be <what>". Its locks: the build and the PR stay; nothing goes on past the build, the review, the PR
// or the merge; the line merges no work that its review is off for; a way back goes to the build at the earliest; an agent
// commits before the review alone. The steps that [[factory.rules]] read are steps of the line.
export function lineOf(s: Pick<EffectiveSettings, 'factory' | 'scripts' | 'roles' | 'tasks' | 'lineError'>): OwnLine {
  if (s.lineError) return { error: s.lineError }
  const f = s.factory,
    steps = f?.steps ?? {},
    scripts = Object.keys(s.scripts?.run ?? {}),
    roles = Object.keys(s.roles ?? {}),
    tasks = s.tasks
  const bad = (name: string, key: string, what: string): never => {
    throw new Error(`factory.steps.${name}${key && `.${key}`} must be ${what}`)
  }
  const built = (name: string) => LINE.find((s) => s.id === name)
  const asks = (name: string, ask: string) => {
    if (ask !== 'human' && !(ask === 'product' && f?.product) && !roles.includes(ask.slice(5)))
      bad(name, 'ask', ask === 'product' ? '"human" or a role: [factory.product] is not set' : 'a role of [roles]')
  }
  try {
    const own = Object.keys(steps).filter((k) => !built(k)),
      at = new Map<string, { before: string[]; after: string[] }>() // Maps: a name may be "constructor"
    for (const [name, s] of Object.entries(steps)) {
      if (s.use !== undefined && s.use !== name) bad(name, 'use', `"${name}", the built-in step itself`)
      if (built(name)) {
        for (const k of Object.keys(s))
          if (!SETS[k]?.includes(name as BuiltIn))
            bad(name, k, k === 'off' ? `left out: the line always has ${name}` : `left out: ${name} is a built-in step`)
        if (s.row !== undefined && !Object.hasOwn(taskRows(tasks), s.row)) bad(name, 'row', 'a row of the model matrix')
        if (name === 'accept' && Object.keys(f?.accept ?? {}).length)
          bad(name, '', 'left out while [factory.accept] is set')
        if (s.ask !== undefined) asks(name, s.ask)
        continue
      }
      const types = (['run', 'ask', 'agent'] as const).filter(
          (k) => s[k] !== undefined || (k === 'agent' && s.row !== undefined),
        ),
        sides = (['after', 'before'] as const).filter((k) => s[k] !== undefined)
      if (types.length !== 1) bad(name, '', 'a step with one of run, ask and agent')
      for (const [k, type] of Object.entries(OF) as [keyof typeof OF, StepType][])
        if (s[k] !== undefined && type !== types[0]) bad(name, k, `left out: a step with ${types[0]} has none`)
      if (s.skip !== undefined) bad(name, 'skip', 'left out: only review has it')
      if (types[0] === 'agent') {
        if (s.agent && s.row !== undefined) bad(name, 'row', 'left out: agent names its model')
        if (s.row !== undefined && !Object.hasOwn(taskRows(tasks), s.row)) bad(name, 'row', 'a row of the model matrix')
        if (s.instruction === undefined) bad(name, 'instruction', 'what its agent does')
        if (!s.write && !stepModels(s, tasks).length)
          bad(name, s.agent ? 'agent' : 'row', 'an agent that can be held read-only, or the step one with write = true')
      }
      if (sides.length !== 1) bad(name, '', 'a step with one of after and before')
      const side = sides[0]!,
        to = s[side]!
      if (!built(to) && !own.includes(to)) bad(name, side, 'a step of the line')
      if (side === 'after' ? to === 'window' || to === 'accept' : to === 'plan' || to === 'accept')
        bad(name, side, side === 'after' ? 'a step up to merge' : 'a step after plan')
      if (!at.has(to)) at.set(to, { before: [], after: [] })
      at.get(to)![side].push(name)
    }
    const order: string[] = []
    const put = (name: string) => {
      at.get(name)?.before.forEach(put)
      order.push(name)
      at.get(name)?.after.forEach(put)
    }
    for (const s of LINE) put(s.id)
    const lost = own.find((k) => !order.includes(k))
    if (lost) bad(lost, steps[lost]!.after === undefined ? 'before' : 'after', 'a step that does not stand by this one')
    // each step's word: an own one takes the built-in step that it shares its place with
    let base: BuiltIn = 'plan'
    const ids = new Map<string, StepId>()
    for (const name of order) {
      const b = built(name)
      if (b) base = b.id === 'build' ? 'check' : b.id === 'merge' ? 'window' : b.id
      ids.set(name, b ? b.id : (`${base}/${name}` as OwnStep))
    }
    const next = (name: string) => ids.get(order[order.indexOf(name) + 1]!)!
    const off = (name: string) => !!steps[name]?.off
    if (off('review') && f?.merge && !off('merge'))
      bad('review', 'off', 'false: [factory.merge] merges reviewed work alone')
    const line = order.map((name, i): StepRow => {
      const s = steps[name],
        b = built(name)
      const set = {
        ...(s?.when && { only: s.when }),
        ...(s?.off && { off: true as const }),
        ...(s?.minutes !== undefined && { minutes: s.minutes }),
        ...(s?.ask && { ask: s.ask }),
        ...(s?.question && { question: s.question }),
      }
      if (s?.when && i < order.indexOf('build') && readsDiff(s.when))
        bad(name, 'when', 'without paths and lines before the build')
      for (const [k, what] of stepWords(s?.when, i, 'earlier ')) bad(name, `when.steps.${k}`, what)
      if (b) {
        // A merge leads to the first step after it, a moved head to the first one that judges.
        const on =
          b.id === 'pr' || b.id === 'merge'
            ? { ...b.on, merged: { to: next('merge') }, moved: { to: next('build'), free: true as const } }
            : b.on
        return { ...b, ...(on && { on }), ...set, ...(s?.skip && { skip: s.skip }), ...(s?.row && { row: s.row }) }
      }
      return ownRow(name, i)
    })
    for (const [i, x] of (f?.rules ?? []).entries())
      for (const [k, what] of stepWords(x.when, order.length, ''))
        throw new Error(`factory.rules[${i}].when.steps.${k} must be ${what}`)
    for (const [i, x] of (f?.hooks ?? []).entries()) {
      const wrong = x.on.map((e) => notEvent(line, e)).find(Boolean)
      if (wrong) throw new Error(`factory.hooks[${i}].on must be ${wrong}`)
      if (!x.run.length || x.run.some((s) => !scripts.includes(s)))
        throw new Error(`factory.hooks[${i}].run must be names of [scripts.run]`)
    }
    return { line }

    // What is wrong with the steps that a when reads, of those before the place n: a name, or a word of one.
    function stepWords(when: When | undefined, n: number, earlier: string) {
      return [when, when?.not].flatMap((w) =>
        Object.entries(w?.steps ?? {}).flatMap(([k, v]): [string, string][] => {
          if (!own.includes(k) || order.indexOf(k) >= n)
            return [[k, `left out: no ${earlier}step of the project's has this name`]]
          const words = wordsOf(steps[k]!)
          return [v].flat().some((x) => !words.includes(x)) ? [[k, `one of ${words.join(', ')}`]] : []
        }),
      )
    }
    function wordsOf(s: NonNullable<FactorySettings['steps']>[string]) {
      return [...new Set([...(s.run ? ['pass', 'fail'] : []), ...(s.outcomes ?? (s.run ? [] : ['pass', 'fail']))])]
    }
    function ownRow(name: string, i: number): StepRow {
      const s = steps[name]!,
        id = ids.get(name)! as OwnStep,
        base = baseOf(id),
        words = wordsOf(s),
        build = order.indexOf('build')
      if (s.run && (!s.run.length || s.run.some((x) => !scripts.includes(x))))
        bad(name, 'run', 'names of [scripts.run]')
      if (s.ask) asks(name, s.ask)
      if (s.write && i < build) bad(name, 'write', 'left out before the build: the builder makes the first commit')
      if (s.write && i > order.indexOf('review'))
        bad(name, 'write', 'left out after the review: a new commit would void its verdict')
      const taken = words.find((w) => TAKEN.includes(w))
      if (taken) bad(name, 'outcomes', `without "${taken}": a word of the line's own`)
      const on: Record<string, { to: StepId | EndId | 'hold' }> = {}
      for (const [word, goal] of Object.entries(s.on ?? {})) {
        const key = `on.${word}`
        if (!words.includes(word)) bad(name, key, `left out: the step's outcomes are ${words.join(', ')}`)
        if (goal === 'hold') on[word] = { to: 'hold' }
        else if (goal === 'end') {
          if (base === 'window') bad(name, key, 'a later step or "hold": the work has landed')
          on[word] = { to: 'dropped' }
        } else {
          if (!ids.has(goal)) bad(name, key, 'a step, "hold" or "end"')
          const n = order.indexOf(goal)
          if (n < build) bad(name, key, 'the build or a later step')
          if (n <= i && base === 'window') bad(name, key, 'a later step or "hold": the work has landed')
          const past = order
            .slice(i + 1, Math.max(n, i + 1))
            .find((x) => ['build', 'review', 'pr', 'merge'].includes(x))
          if (past) bad(name, key, `no step past ${past}`)
          on[word] = { to: ids.get(goal)! }
        }
      }
      // What else does not go on: a command's fail, and each outcome of a question or an agent but its first. Back to the build, or
      // the human's where the builder has no commit yet or the work has landed.
      const back = { to: i < build || base === 'window' ? ('hold' as const) : ('build' as const) }
      for (const w of s.run ? ['fail'] : words.slice(1)) if (!Object.hasOwn(on, w)) on[w] = back
      const { off: toPr, closed } = built('merge')!.on!
      // an agent's own commit: again the first step that judged the one before, never another agent that commits
      const judged = s.write ? (order.slice(build + 1, i).find((x) => !steps[x]?.write) ?? name) : null
      return {
        id,
        type: s.run ? 'run' : s.ask ? 'ask' : 'agent',
        ...(s.title && { title: s.title }),
        outcomes: [...words, ...(base === 'pr' ? ['merged', 'moved', 'closed', 'off'] : judged ? ['moved'] : [])],
        on: {
          ...on,
          ...(judged && { moved: { to: ids.get(judged)!, free: true as const } }),
          ...(base === 'pr' && {
            merged: { to: next('merge') },
            moved: { to: next('build'), free: true as const },
            ...(closed && { closed }),
            ...(toPr && { off: toPr }),
          }),
        },
        ...((base === 'pr' || base === 'window' || s.write) && { when: { kind: 'code' as const } }),
        ...(s.when && { only: s.when }),
        ...(s.off && { off: true as const }),
        ...(s.minutes !== undefined && { minutes: s.minutes }),
        ...(s.run
          ? { run: s.run, ...(s.every !== undefined && { every: s.every }) }
          : s.ask
            ? { ask: s.ask, ...(s.question && { question: s.question }) }
            : {
                ...(s.agent ? { agent: s.agent } : { row: s.row }),
                instruction: s.instruction,
                ...(s.write && { write: true as const }),
              }),
      }
    }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

// A step of an item's own line as the screens draw it. mark: done, the one it stands at (now), failed, or ahead.
// outcome: how it went (a row's outcomes), absent while unknown. title: a project's step's own words (data: never
// markup), absent on a built-in one.
export interface LineStep {
  id: StepId
  title?: string
  type: StepType
  mark: 'done' | 'now' | 'failed' | 'ahead'
  outcome?: string
}
// How a run went so far. verdict: its latest review's, null none. checkFailed: its last check sent it back, or parked it.
export interface Went {
  verdict: boolean | null
  checkFailed: boolean
}
// The mark and the outcome of each step of line, for an item that stands there.
export function marksOf(
  line: readonly Pick<StepRow, 'id'>[],
  i: Standing,
  f: Pick<LineFacts, 'about'> & Went,
): Pick<LineStep, 'mark' | 'outcome'>[] {
  // a run that ended off its line's end stopped at its PR; a dropped one is nowhere on it
  const last = i.end === 'closed' ? line.findLastIndex((s) => hasPr(s.id)) : line.length - 1
  const n = i.step
    ? line.findIndex((s) => s.id === i.step)
    : i.end === 'dropped' || !i.end
      ? -1
      : isDead(i.end)
        ? last
        : line.length
  return line.map(({ id }, k) => {
    const back = n >= 0 && k > n // it stands before the step: built again
    const went = id === 'review' ? f.verdict : id === 'check' ? !f.checkFailed : null
    const mark = k < n ? 'done' : k === n ? (i.end ? 'failed' : 'now') : back && went === false ? 'failed' : 'ahead'
    const outcome =
      k === n && i.end
        ? i.end
        : k === n || mark === 'ahead'
          ? undefined
          : isOwn(id)
            ? f.about?.steps[nameOf(id)]
            : went === null
              ? undefined
              : went
                ? 'pass'
                : 'fail'
    return { mark, ...(outcome && { outcome }) }
  })
}
// What the check and the review say of the commit that the item has now: passed, failed, or null, nothing; own: the
// names of the project's steps whose outcome is of that commit.
export type Said = Record<'check' | 'review', boolean | null> & { own: readonly string[] }
// marksOf for a ticket's path (factory.line): a step behind it that judges a commit passed only if it says so of this
// one, none: it says nothing of it (the human's To PR goes past them). One before the build judges none, and one that
// writes makes its own.
export const pathMarks = (
  line: readonly Pick<StepRow, 'id' | 'write'>[],
  i: Standing,
  f: Parameters<typeof marksOf>[2] & { said: Said },
): { mark: LineStep['mark'] | 'none'; outcome?: string }[] =>
  marksOf(line, i, f).map((m, k) => {
    const { id, write } = line[k]!
    if (m.mark !== 'done') return m
    if (isOwn(id))
      return write || k < line.findIndex((s) => s.id === 'build') || f.said.own.includes(nameOf(id))
        ? m
        : { mark: 'none' }
    if (id !== 'check' && id !== 'review') return m
    const said = f.said[id]
    return said === null ? { mark: 'none' } : { mark: 'done', outcome: said ? 'pass' : 'fail' }
  })
export function stepsOf(i: Standing, f: LineFacts & Went, of: readonly StepRow[] = LINE): LineStep[] {
  const line = walkOf(f, i.step, of),
    marks = marksOf(line, i, f)
  return line.map(({ id, type, title }, k) => ({
    id,
    type,
    ...(isOwn(id) && { title: title ?? nameOf(id) }),
    ...marks[k]!,
  }))
}
