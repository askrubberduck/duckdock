// The factory line as data: its steps in order, where an item stands, and what each place means. Free of zod and node
// imports: the app bundles it.
// An item is in one phase. proposed (a line agent's factory.propose, a chat's, the tracker's) waits at the gate: the
// human's go (or an auto rule) queues it, defer parks it in deferred (go later), kill ends it dropped. queued waits for
// a place. running stands at one step of the line. ended has its end. A park keeps the item at its step and opens its
// wait hold: it goes on only by the human's acts on that wait (ACTS, factory-acts.ts).
export const PHASES = ['proposed', 'deferred', 'queued', 'running', 'ended'] as const
export type Phase = (typeof PHASES)[number]

// use: a step of the line's own code; run: a command of the project; ask: a decision that a role or the human makes.
type StepType = 'use' | 'run' | 'ask'
interface StepRow {
  id: string
  type: StepType
  title: string // its name's i18n key
  outcomes: readonly string[]
  // The item walks the step only with all of these. kind: what its work ends in (code: commits, a PR; doc: a document).
  // class: its class's plan stage, or at least one reviewer. rule: [factory] check, [factory.merge].
  when?: { kind?: 'code' | 'doc'; class?: 'plan' | 'reviewers'; rule?: 'check' | 'merge' }
}
// plan: a deep item's read-only plan (plannerPick). build: its builder's turns. check: the project's check, before the
// reviewers alone. review: the reviewers' factory_verdict, a fail goes back to build. pr: its PR made, its merge the
// human's. merge: its PR merged by [factory.merge]. window: merged, its revert watched for heldDays (D4). accept: its
// acceptor's word on a document (the act choose, or a role's factory_accept_verdict).
export const LINE = [
  { id: 'plan', type: 'use', title: 'lane.st.plan', outcomes: ['pass', 'split'], when: { class: 'plan' } },
  { id: 'build', type: 'use', title: 'lane.st.build', outcomes: ['pass', 'already'] },
  {
    id: 'check',
    type: 'run',
    title: 'lane.st.check',
    outcomes: ['pass', 'fail'],
    when: { kind: 'code', class: 'reviewers', rule: 'check' },
  },
  {
    id: 'review',
    type: 'use',
    title: 'lane.st.review',
    outcomes: ['pass', 'fail', 'diverge'],
    when: { class: 'reviewers' },
  },
  { id: 'pr', type: 'use', title: 'lane.st.pr', outcomes: ['pass', 'conflict', 'closed'], when: { kind: 'code' } },
  {
    id: 'merge',
    type: 'use',
    title: 'lane.st.merge',
    outcomes: ['pass', 'moved', 'conflict', 'closed'],
    when: { kind: 'code', rule: 'merge' },
  },
  { id: 'window', type: 'use', title: 'lane.st.window', outcomes: ['kept', 'escaped'], when: { kind: 'code' } },
  { id: 'accept', type: 'ask', title: 'lane.st.accept', outcomes: ['accept', 'reject'], when: { kind: 'doc' } },
] as const satisfies readonly StepRow[]
export type StepId = (typeof LINE)[number]['id']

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
// hold: hostd's row says it; an item on the wire by its wait (push: the human's To PR of a parked one).
export const placeOf = (x: Standing & { hold?: unknown; waits?: unknown }): Place =>
  x.hold || (Array.isArray(x.waits) && x.waits.some((w: { kind: string }) => w.kind === 'hold' || w.kind === 'push'))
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
const pos = (p: Place) => LINE.findIndex((s) => s.id === p)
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
export const isOffLine = (p: Place) => p === 'window' || isEndId(p)
// It ended with none of its code kept.
export const isDead = (p: Place) => isEndId(p) && 'dead' in ENDS[p]
// Its held window may be open (the act escape): merged, or a document that a role accepted.
export const hasWindow = (p: Place) => p === 'window' || p === 'accepted'
// A merged run: its release may wait.
export const isAfterMerge = (p: Place) => p === 'window' || p === 'kept' || p === 'escaped'
// Landed: a document accepted, code merged (or kept past its window); doc: its kind is done by a document.
export const landed = (p: Place, doc: boolean) =>
  doc ? p === 'accepted' : p === 'window' || p === 'kept' || p === 'already'
// The places a rule holds at, for hostd's SQL (sqlIn) and the table of the acts.
export const placesWhere = (f: (p: Place) => boolean) => PLACES.filter(f)

// Every move an item can make (hostd's machine refuses any other: a bug, not an input). hold: from each step before the
// PR and from accept; back to queued, or to a step by the human's act. window from a place before pr: its work landed
// outside the line, a PR from its branch the human merged (prPoll's landed check).
const MOVES: Record<Place, readonly Place[]> = {
  proposed: ['queued', 'deferred', 'dropped'],
  deferred: ['queued', 'dropped', 'proposed'], // proposed: the human's go on it, its ticket not ready
  queued: ['build', 'plan', 'hold', 'dropped', 'applied', 'proposed', 'window'], // dropped: a product's go revised to kill before it starts; applied: a write batch; proposed: its kind changed at its start
  plan: ['build', 'hold', 'window', 'dropped'], // build: its plan is in, or its planner gone with none to take its place; dropped: its plan split it into subtasks
  build: ['check', 'review', 'hold', 'window', 'dropped'], // dropped: a race's twin that lost or parked (raceOf)
  check: ['review', 'build', 'pr', 'hold', 'window', 'dropped'], // review: passed, or the check is gone from the settings
  review: ['check', 'pr', 'accept', 'build', 'hold', 'already', 'window', 'dropped'], // check: one set since the round began; already: a pass on a factory_already claim
  pr: ['merge', 'window', 'closed', 'dropped', 'check', 'review', 'build'], // check, review: its PR's head moved past the reviewed commit (rereview); build: its PR conflicts with the base, the builder's to merge
  merge: ['pr', 'window', 'closed', 'dropped', 'check', 'review', 'build'], // pr: its [factory.merge] rule is gone
  window: ['kept', 'escaped'],
  accept: ['accepted', 'build', 'hold'],
  hold: ['queued', 'dropped', 'pr', 'already', 'build', 'check', 'review', 'window'], // pr: the human's, over the reviewer (the act toPr); already: the human's accept of a done-already claim; build: the human's rework, in the builder chat; check, review: the human's review again of its work (the act reviewAgain)
  kept: [],
  escaped: [],
  closed: [],
  dropped: ['queued'], // a product's kill revised to go (factory.revise)
  accepted: ['escaped'], // a role's acceptance, in its held window
  already: [],
  applied: [],
}
export const canMove = (from: Place, to: Place) => MOVES[from].includes(to)

// What an item's own line is made of: its kind's work, its class, its project's rules.
export interface LineFacts {
  doc: boolean
  plan: boolean
  reviewers: number
  check: boolean // [factory] check is set
  merge: boolean // [factory.merge] is set
}
const walks = ({ when: w }: StepRow, f: LineFacts) =>
  (!w?.kind || (w.kind === 'doc') === f.doc)
  && (!w?.class || (w.class === 'plan' ? f.plan : f.reviewers > 0))
  && (!w?.rule || f[w.rule])
// The steps that the item walks, in order; at: where it stands now, always one of them.
export const lineOf = (f: LineFacts, at?: StepId | null) => LINE.filter((s) => walks(s, f) || s.id === at)
// Where a claimed commit is judged first. No reviewer: review, which passes it on at once.
export const firstJudge = (f: LineFacts): 'check' | 'review' =>
  lineOf(f).some((s) => s.id === 'check') ? 'check' : 'review'

// A step of an item's own line as the screens draw it. mark: done, the one it stands at (now), failed, or ahead.
// outcome: how it went (a row's outcomes), absent while unknown. title: a project's step's own name, absent on the
// line's (LINE's title).
export interface LineStep {
  id: StepId
  title?: string
  type: StepType
  mark: 'done' | 'now' | 'failed' | 'ahead'
  outcome?: string
}
// verdict: the run's latest review's, null none. checkFailed: its last check sent it back, or parked it.
export function stepsOf(i: Standing, f: LineFacts & { verdict: boolean | null; checkFailed: boolean }): LineStep[] {
  const line = lineOf(f, i.step),
    // a run that ended off its line's end stopped at its PR; a dropped one is nowhere on it
    last = i.end === 'closed' ? line.findLastIndex((s) => hasPr(s.id)) : line.length - 1
  const n = i.step
    ? line.findIndex((s) => s.id === i.step)
    : i.end === 'dropped' || !i.end
      ? -1
      : isDead(i.end)
        ? last
        : line.length
  return line.map(({ id, type }, k): LineStep => {
    const back = n >= 0 && k > n // it stands before the step: built again
    const went = id === 'review' ? f.verdict : id === 'check' ? !f.checkFailed : null
    const mark = k < n ? 'done' : k === n ? (i.end ? 'failed' : 'now') : back && went === false ? 'failed' : 'ahead'
    const outcome =
      k === n && i.end ? i.end : k === n || mark === 'ahead' || went === null ? undefined : went ? 'pass' : 'fail'
    return { id, type, mark, ...(outcome && { outcome }) }
  })
}
