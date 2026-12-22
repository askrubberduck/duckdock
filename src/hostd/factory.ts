import type { Changes } from 'bun:sqlite'

// The factory line (protocol.ts factory.*): a human enqueues a ticket by key (or its tracker status brings it in,
// [factory.intake]), each source's checked by the same facts at the gate; hostd reads it and runs it in its own worktree
// chat and judges the chat's claim of done by artifacts (commits ahead, a clean tree), never by what the agent says.
// Only factory-machine.ts moves an item; its agent tools, the reviewer's factory_verdict, the builder's factory_propose and
// factory_ask, and a role's factory_answer, are checked like any input. A proposal waits in the gate (proposed) for the
// human's go, or the owner's rule's. A document kind's done is its builder's factory_result (stored, judged by the
// reviewer, accepted by the human). A builder's question goes to a role's read-only chat or to the human; the
// builder waits, unjudged, for the answer as its next message; so it does for the human's verdict on a criterion it
// disputes (factory_dispute). A document's acceptor may be a role: the same read-only role chat, its verdict
// factory_outcome. The project's product (a role, in one read-only chat of the project) decides first what
// waits for the human (a proposal no rule let go, a dispute, a question to the human): its factory_decide is journaled
// (factory_decisions) and takes effect through the human's own paths only once the watch (decide.ts) finds it in order.
// Its factory_revise of a decision in effect goes the same way, as heavy as the revise rule lets it; the watch decides
// alone only once admitted on the recorded set (factory_watch_evals), else it answers in shadow and the human confirms.
// Before the product, typed questions go to a decide model (fast decisions, decide.ts ask): the gate's J1–J5, a
// dispute's keep, a question's route; an answer counts only sure and admitted on that question, else it is shadow.
import type { ForgeCx, ForgePort, ForgePr } from '../forges.ts'
import { lifetime } from '../lifetime.ts'
import { KEY } from '../params-schema.ts'
import {
  because,
  type Disputed,
  needOf,
  factoryOf,
  lineConfig,
  lineModels,
  reviewerOrder,
  FACTORY_DEFAULTS as DEFAULTS,
  type Account,
  type AgentConfig,
  type AgentKind,
  type AgentUsage,
  type FactoryAcceptor,
  type FactoryAdmission,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLesson,
  type FactoryNext,
  type FactoryNote,
  type FactoryRelease,
  type FactoryRole,
  type FactoryRoute,
  type FactorySubject,
  type FactoryVerdict,
  type FactoryMerge,
  type FactoryWhy,
  type FactoryWriteOp,
  type LineModel,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  type TicketDraft,
  type TrackerArgs,
  type SessionId,
  type WorkspaceId,
  type ProjectId,
  waitOf,
  placeOf,
  isJudging,
  holdsTree,
  type Standing,
  LINE,
  lineOf,
  type EndId,
  type OwnLine,
  type StepRow,
} from '../protocol.ts'
import type { TicketList, TicketView } from '../tickets.ts'
import type { Db, FactorySwitches } from './db.ts'
import type { gateEnv, Question } from './decide.ts'
import { createActs } from './factory-acts.ts'
import { createBindings, type Bindings } from './factory-bindings.ts'
import { createChats } from './factory-chats.ts'
import { createCut } from './factory-cut.ts'
import { createDecide } from './factory-decide.ts'
import { createEngine } from './factory-engine.ts'
import { createForeman } from './factory-foreman.ts'
import { createGate, type GateCall } from './factory-gate.ts'
import { createHooks } from './factory-hooks.ts'
import { createHuman } from './factory-human.ts'
import { createLate } from './factory-late.ts'
import { createLessons } from './factory-lessons.ts'
import { createLine } from './factory-line.ts'
import { createMachine, type Machine } from './factory-machine.ts'
import { createMerge } from './factory-merge.ts'
import { createMetrics } from './factory-metrics.ts'
import { createOutage } from './factory-outage.ts'
import { createPlan } from './factory-plan.ts'
import { inRound, kindsFrom, type FactoryConfig, type Kinds } from './factory-policy.ts'
import { createProduct } from './factory-product.ts'
import { createRace } from './factory-race.ts'
import { createRelease, type Fetched } from './factory-release.ts'
import { createRoles, type Side } from './factory-roles.ts'
import { createSeats } from './factory-seats.ts'
import { createBuild } from './factory-stage-build.ts'
import { createCheck } from './factory-stage-check.ts'
import { createReview } from './factory-stage-review.ts'
import { createStepRun } from './factory-stage-run.ts'
import {
  askOf,
  createFactoryStore,
  viewStates,
  type DecisionRow,
  type By,
  type ItemPatch,
  type ItemRow,
  type LessonRow,
  type Out,
  type RunRow,
} from './factory-store.ts'
import { createViews } from './factory-views.ts'
import { createWrites } from './factory-writes.ts'
import { netEnv } from './git.ts'
import type { HubMember } from './hub-member.ts'
import { limits } from './limits.ts'
import type { Reply } from './sessions-board.ts'
import type { Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'
import type { Views } from './views.ts'
import { mark } from './watchdog.ts'

// Each live line's ticks and PR polls run so far: a test waits for a count of them (hostd-harness.ts aTick, polls),
// not for a time that a loaded machine may not reach.
export const pulses = new Set<{ ticks: number; polls: number }>()

export type Deps = {
  db: Db
  raw: Db['raw']
  store: Omit<ReturnType<typeof createFactoryStore>, 'moveItem'> // its moveItem: the machine's alone
  settings: Settings
  sessions: Sessions
  views: Views
  // createFactory's tracker callbacks; track, fileTicket, tell and released as mine (factory-writes.ts) wraps them.
  track: (project: ProjectId, key: string, state: 'started' | 'done') => Promise<unknown>
  fileTicket: (
    project: ProjectId,
    items: TicketDraft[],
  ) => Promise<{ created: { key: string }[]; error?: string } | null>
  tell: (project: ProjectId, key: string, text: string, comment?: string) => Promise<{ id: string } | null>
  ticketOf: (project: ProjectId, key: string) => Promise<TicketView | null>
  released: (project: ProjectId, key: string, version: string) => Promise<unknown>
  listOf: (project: ProjectId) => Promise<TicketList | null>
  writeOf: (project: ProjectId, op: FactoryWriteOp, args: TrackerArgs) => Promise<unknown>
  probe: (agent: AgentKind, project: ProjectId) => Promise<Omit<AgentUsage, 'fetchedAt'>>
  member: Pick<HubMember, 'claim' | 'drop' | 'epoch' | 'hubbed'> // this host's hub (hub-member.ts): a tracker key's claim before its put
  down: boolean // hostd stopping: the db closes under work in flight
  // The item as stored, and what every module reads. Its writes, the log and their listeners: the machine's (Machine).
  get(project: ProjectId, key: string): ItemRow | null
  must(project: ProjectId, key: string): ItemRow
  resultOf(r: ItemRow): string | null
  heldDaysOf(project: ProjectId): number
  switches(project: ProjectId): FactorySwitches
  flip(project: ProjectId, f: FactorySwitches): Changes
  halted(project: ProjectId): boolean
  paused(project: ProjectId): boolean
  effectiveOr<T>(project: ProjectId, f: (s: ReturnType<Settings['effective']>) => T, none: T): T
  config(project: ProjectId): FactoryConfig | null
  lineOf(project: ProjectId): OwnLine // its line as its settings make it now, or what is wrong with them
  // The steps of an item's line: its own from its run's start, else its project's as it is now.
  stepsIn(r: Pick<ItemRow, 'project' | 'line'>): readonly StepRow[]
  // The review entries of an item (reviewerOrder), from the matrix row that its own line names.
  judgesOf(r: Pick<ItemRow, 'project' | 'line'>, builder: AgentKind): LineModel[]
  kindsOf(project: ProjectId, c?: FactoryConfig | null): Kinds
  rolesOf(project: ProjectId): Record<string, FactoryRole>
  gone(r: ItemRow): void
  gitEnv(h?: ReturnType<Settings['hostEnv']>): Record<string, string>
  send(
    r: ItemRow,
    session: SessionId,
    text: string,
    note: FactoryNote,
    extra?: { reply?: Reply; dispute?: Disputed },
  ): Promise<{}>
  ownedChat(
    id: SessionId | null | undefined,
    ws: WorkspaceId | null,
    is: (o: ReturnType<Db['sessionOpts']>) => unknown,
  ): Session | null
  chat(r: ItemRow): Session | null
  bindings: Bindings
  verdictOf(r: ItemRow, round?: number, seat?: number): FactoryVerdict | undefined
} & Machine
type DecideModel = { spec: string; admit: number; admitN: number; votes: number; pass: number }
type TurnEnd = Extract<SessionEvent, { type: 'turn_end' }>
// What the factory modules share: createFactory's arguments and the item's core (Deps), then each module's API to the
// others. A module reads Deps as it is created and the rest through mods(), once createFactory has built it.
export type Ctx = Deps & {
  // factory-engine.ts: the scheduler (tick, the item lock, admission, the step to an item's stage).
  serial(r: Pick<ItemRow, 'project' | 'key'>, f: () => Promise<unknown>): Promise<void>
  serving(r: Pick<ItemRow, 'project' | 'key'>): boolean // a serial run of r's now (its start, a judgment)
  tick(): void
  step(r: ItemRow): Promise<void>
  onward(r: ItemRow, v?: FactoryVerdict, outcome?: string): Promise<void>
  seatsNow(r: ItemRow, c: FactoryConfig): number
  again(r: ItemRow): void
  soon(r: ItemRow, f: () => Promise<unknown>): void // in its lock, once the caller has let go of it
  held(): Record<ProjectId, number>
  wipLeft(): { project(p: ProjectId): number; host: number }
  next(): FactoryNext
  midChats(r: ItemRow): Session[]
  // factory-stage-build.ts: a run's start, its builder's turns judged, its provider's wait.
  start(r: ItemRow): Promise<void>
  judgeNow(r: ItemRow): Promise<void>
  resume(r: ItemRow): Promise<void>
  bySession(id: SessionId): ItemRow | null
  byChat(id: SessionId): ItemRow | null
  author(
    r: ItemRow,
    rule: 'picked' | 'wrote',
    c: FactoryConfig,
    out?: ReadonlySet<AgentKind>,
  ): (AgentConfig & { why?: string }) | null
  reportedOf(project: ProjectId, agent: string, asked: string | null): string | null
  // factory-stage-check.ts: the project's check before a round's reviewers.
  check(r: ItemRow, names: string[]): Promise<void>
  // factory-stage-run.ts: a project's own step (its command run, its ask put, its agent's chat), and where a project's step's outcome takes the item.
  runStep(r: ItemRow, at: StepRow): Promise<void>
  take(
    r: ItemRow,
    at: StepRow,
    outcome: string,
    o: { facts?: Record<string, string>; how: string; text: string; by?: By; moved?: boolean },
  ): Promise<void>
  stepChat(r: ItemRow): Session | null // the agent's of the project's step that it stands at
  byStep(id: SessionId): ItemRow | null
  said(id: SessionId, wordOf: (at: StepRow) => string, note: string): Promise<void>
  // factory-stage-review.ts: a claimed item's round, each seat's reviewer, the verdict settled, diverge.
  openRound(r: ItemRow, c: FactoryConfig): Promise<void>
  reviewStep(r: ItemRow, c: FactoryConfig): Promise<void>
  unreviewed(r: ItemRow, c: FactoryConfig, check: boolean, refuse?: boolean): Promise<boolean>
  reviewerOf(r: ItemRow): Session | null
  byReviewer(id: SessionId): ItemRow | null
  // factory-views.ts: an item's views (the wire's FactoryItem) and its preview builds.
  view(r: ItemRow): FactoryItem
  // view for its waits: no verdict, no document's result. ruled: with the run's product decision (needOf reads it)
  lightView(r: ItemRow, ruled?: boolean): FactoryItem
  listView(rs: ItemRow[], ds: FactoryDecision[], project?: ProjectId, light?: boolean): FactoryItem[] // views of a list, its bindings in one read; ds: the list's decisions
  // factory-chats.ts: the line's chats as they run (events, outages, removal, the watchdog).
  waitBg(id: SessionId): void
  bgWaits(id: SessionId): boolean
  watch(r: ItemRow): void
  workChat(r: ItemRow): Session | null // the one that works on it where it stands
  // factory-race.ts: an item's twin, the race's win and its loser.
  race(r: ItemRow, c: FactoryConfig, b: AgentConfig, out: ReadonlySet<AgentKind>): void
  raced(r: ItemRow): ItemRow | null
  raceTick(r: ItemRow): boolean
  lose(r: ItemRow, why: FactoryWhy): void // a race's loser, or a twin whose race is over, dropped
  // factory-plan.ts: a deep item's planning stage.
  plannerOf(r: ItemRow): Session | null
  byPlanner(id: SessionId, planning?: boolean): ItemRow | null
  planPick(r: ItemRow, c: FactoryConfig): Promise<{ pick: AgentConfig } | { why: string } | null>
  plan(r: ItemRow, c: FactoryConfig): Promise<void>
  plannerGone(r: ItemRow): void
  // factory-seats.ts: protected paths, risk seats, a seat's review entry.
  riskOf(
    r: ItemRow,
    c: FactoryConfig,
    st: Result<'workspace.status'>,
    sha: string | null | undefined,
    hit?: FactoryWhy | null,
  ): Promise<{ risk?: number }>
  touched(
    r: ItemRow,
    base: string | null | undefined,
    sha: string | null | undefined,
    globs: string[],
  ): Promise<FactoryWhy | null>
  // what a when reads of its branch at sha, as its columns (none when no step of its line asks); null: git cannot say
  diffAt(r: ItemRow, st: Result<'workspace.status'>, sha: string | null | undefined): Promise<{ diff?: string } | null>
  seat(r: ItemRow, c: FactoryConfig): Promise<(LineModel & { fallback: AgentKind | null }) | null>
  // factory-human.ts: the human's acts on a parked item, stop, rank and halt; the To PR calls under way.
  doneAlready(r: ItemRow, w?: By): void
  prGoing(r: Pick<ItemRow, 'project' | 'key'>): Promise<void> | undefined
  // factory-outage.ts: the providers out (an outage, a probe, the human's clear), and the waits they put on the line.
  accountOf(agent: AgentKind, project: ProjectId, id?: SessionId): Promise<Account>
  outsOf(c: FactoryConfig, project: ProjectId, agents?: readonly AgentKind[]): Promise<Set<AgentKind>>
  outFor(agent: AgentKind, project: ProjectId, id?: SessionId): Promise<Out | null>
  outNow(agent: AgentKind, project: ProjectId): boolean
  markOut(id: SessionId, project: ProjectId, err: string, resetAt?: number | null): Promise<void>
  clearOut(key: string, by?: string | null): Promise<void>
  probeOuts(): void
  gated(r: ItemRow, s: Session): Promise<boolean>
  builderOf(r: Pick<ItemRow, 'project' | 'kind' | 'class'>, c: FactoryConfig): (AgentConfig & { why?: string }) | null
  blocksOf(r: Pick<ItemRow, 'project' | 'key' | 'kind' | 'done' | 'prompt' | 'parent' | 'parent_title'>): {
    lessons: string
    instruction: string
    kind: string
    why: string
    similar: string
  }
  roundOf(r: ItemRow, c: FactoryConfig | null, st: Result<'workspace.status'>): ItemPatch
  viewsAt(r: ItemRow, at: 'gate' | 'accept'): void
  dropDir(project: ProjectId, dir: string): Promise<void>
  // factory-roles.ts: a role's chats, the builder's questions and disputes answered, a document's acceptance.
  roleOf(r: ItemRow | RunRow, name: string): Session | null
  freshRole(r: ItemRow, name: string): void
  roleStep(at: ItemRow): Promise<void>
  onRoleTurn(r: ItemRow, name: string, e: TurnEnd): void
  onRoleSession(s: Session): void
  toRole(
    o: Side,
    name: string,
    open: () => boolean,
    human: (why: string) => void,
    first: () => Promise<string>,
    next: string,
    remind: string,
  ): Promise<void>
  deliver(r: ItemRow, outcome?: string): void
  accepting(r: ItemRow): string | null
  roleOwes(r: ItemRow, name: string): boolean
  acceptorOf(r: ItemRow): FactoryAcceptor
  answerBy(p: { project: ProjectId; key: string; text: string }, by: string): FactoryItem
  stepBy(r: ItemRow, outcome: string, note: string | null, by: string): Promise<void>
  disputeBy(
    p: { project: ProjectId; key: string; verdict: 'keep' | 'drop'; note?: string },
    by: string,
    revise?: { criterion: string; text: string },
    conf?: number | null,
  ): FactoryItem
  // factory-gate.ts: what goes on the line (enqueue, intake, proposals, the gate's verdicts), a run's ticket read, its
  // class.
  gateBy(p: GateCall, by: string, revising?: boolean, conf?: number | null): Promise<FactoryItem>
  readTicket(project: ProjectId, k: string): Promise<TicketView> // refused: no ticket of the mapped tracker here
  fresh(r: ItemRow): Promise<boolean>
  file(r: ItemRow): Promise<void>
  fixClass(r: ItemRow, answer?: string): void
  startRules(r: ItemRow): void // the project's, as its run starts
  raise(r: ItemRow): void // by its rules, on its work as it is now
  raiseClass(r: ItemRow): void
  cycleOf(project: ProjectId, key: string, ks: string[]): void
  sameAs(
    project: ProjectId,
    prompt: string,
    but?: string,
  ): Pick<ItemRow, 'key' | 'prompt' | keyof Standing | 'hold'> | undefined
  intakePoll(project: ProjectId, status: string): Promise<void>
  recheck(r: ItemRow): Promise<void>
  sync(r: ItemRow): Promise<void>
  fpKey(project: ProjectId): string
  splitPlan(r: ItemRow, tasks: NonNullable<Params<'factory.plan'>['subtasks']>): string | null
  subtasksWhy(r: ItemRow, tasks: NonNullable<Params<'factory.plan'>['subtasks']>): string | null
  // factory-writes.ts: a line chat's tracker writes, the write batch's go and its apply.
  applyBatch(r: ItemRow): Promise<void>
  goRows(r: ItemRow, picked: number[] | undefined): Promise<void>
  // factory-product.ts: the product's decisions and its journal, the watch on them.
  productOf(project: ProjectId): (NonNullable<FactoryConfig['product']> & { brief: string }) | null
  wants(project: ProjectId, subject: Exclude<FactorySubject, 'step'>): boolean
  askProduct(r: ItemRow, step: string, matter: string, minutes: number, over: string | null): void
  weekSpent(project: ProjectId): number
  openOf(
    d: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'at'>
      & Partial<Pick<DecisionRow, 'revises' | 'verdict'>>,
  ): ItemRow | null
  decisionOf(d: DecisionRow): FactoryDecision
  byProduct(id: SessionId): ProjectId | null
  onProductTurn(project: ProjectId, e: TurnEnd): void
  onProductSession(s: Session): void
  admissionOf(project: ProjectId): FactoryAdmission | null
  productTick(): void
  toProduct(r: ItemRow, subject: FactorySubject, at: number, matter: string, criterion?: string): void
  modelEnv(project: ProjectId, title: string): ReturnType<typeof gateEnv>
  pinned(spec: string): string // an eval's model
  // factory-decide.ts: the decide model's fast answers, its admission and evals.
  surely(
    project: ProjectId,
    q: Question,
    state: string,
  ): Promise<{ by: string; p: number; usd: number; answer: string | null } | null>
  escalate(r: ItemRow, subject: Exclude<FactorySubject, 'step'>, at: number, matter: string, criterion?: string): void
  thinks(r: ItemRow): boolean // its dispute or question is still with the decide model
  decideOf(project: ProjectId): DecideModel | null
  admitted(project: ProjectId, q: string, dc: DecideModel): boolean
  advise(r: ItemRow): void
  decideTick(project: ProjectId): void
  // factory-release.ts: the PR, its ticket's status, held windows, escape, the poll.
  pr(r: ItemRow, v?: FactoryVerdict): Promise<void>
  comment(r: ItemRow): Promise<void>
  ticket(r: ItemRow, state: 'started' | 'done'): void
  status(project: ProjectId, key: string): void
  decide(r: ItemRow | RunRow, to: 'kept' | 'escaped', why: FactoryWhy | null, w?: By): void
  headOf(dir: string, o: string, heads: Map<string, Promise<string>>, env: Record<string, string>): Promise<string>
  forge(project: ProjectId, dir: string, env: Record<string, string>): { f: ForgePort; cx: ForgeCx }
  fetchOf(
    dir: string,
    o: string,
    fetched: Fetched,
    env: Record<string, string>,
  ): Promise<{ code: number | null; stderr: string }>
  prPoll(): void
  // factory-late.ts: later commits that repair landed work.
  late(project: ProjectId, heads: Map<string, Promise<string>>, fetched: Fetched): Promise<void>
  // factory-cut.ts: [factory.release]'s cut and its sign-off.
  cut(project: ProjectId, rel: FactoryRelease, heads: Map<string, Promise<string>>, fetched: Fetched): Promise<unknown>
  signoffOf(project: ProjectId): string | false | undefined // the candidate that waits for the human's sign-off (R5)
  // factory-merge.ts: [factory.merge]'s facts on a pr item, the merge queue and the merge.
  mergeStep(r: ItemRow, m: FactoryMerge, v: ForgePr, dir: string, fetched: Fetched, head?: string): Promise<void>
  setWait(r: ItemRow, wait: FactoryWhy | null): void
  mergeQueue(): Partial<Record<ProjectId, string[]>>
  // factory-hooks.ts: the project's commands on an event of the line.
  runEnded(r: ItemRow | RunRow, to: EndId, why: FactoryWhy | null): void
  // factory-lessons.ts: lessons, and the search of past tasks.
  lessonsBlock(project: ProjectId): string
  similarOf(r: Pick<ItemRow, 'project' | 'key' | 'prompt'>): string
  indexEnd(r: ItemRow | RunRow, to: string, reason: string | null): void
  lessonFrom(
    r: ItemRow | RunRow,
    what: string,
    facts: string,
    stat: { dir?: string; args: string[] } | null,
  ): Promise<void>
  credit(r: ItemRow | RunRow, k: 'helped' | 'harmed', back?: boolean): void
  lessonOf(l: LessonRow): FactoryLesson
  // factory-foreman.ts: the advice on a parked item.
  foreman(r: ItemRow): void
  // factory-metrics.ts: what the line shows (list, metrics) and the router.
  routeOf(project: ProjectId): Omit<FactoryRoute, 'reviewers'>
}

// track: moves the ticket, through the trackers (trackers.ts move); null when nothing was sent. fileTicket: creates one
// (trackers.ts create), null when the repo has no tracker here. tell: comments on it (trackers.ts comment), as track;
// comment: the one to edit, the result's id the one made or edited. ticketOf: a blocker's ticket off the line (trackers.ts
// get), null when no mapped tracker has it here. released: sets its release version (trackers.ts release), as track.
// writeOf: a line chat's tracker write (trackers.ts write), as track. probe: whether an out provider's agent (with the
// project's env) is back, else till when its usage says; no model call (server.ts).
type FactoryArgs = Pick<
  Deps,
  | 'db'
  | 'sessions'
  | 'settings'
  | 'track'
  | 'fileTicket'
  | 'tell'
  | 'ticketOf'
  | 'released'
  | 'listOf'
  | 'views'
  | 'writeOf'
  | 'probe'
  | 'member'
> & {
  held?: boolean // host.shutdown's hold: every line halts before its first step
}
export function createFactory({
  db,
  sessions,
  settings,
  track,
  fileTicket,
  tell,
  ticketOf,
  released,
  listOf,
  views,
  writeOf,
  probe,
  member,
  held = false,
}: FactoryArgs) {
  const raw = db.raw
  const { moveItem, ...store } = createFactoryStore(raw),
    { get, must } = store
  // A builder's board wakes wait while the line judges or lands its commit (move lets them go).
  sessions.boardHold((id) => {
    const at = bindings.bindingOf(id)
    return at?.b.role === 'builder' && at.r && holdsTree(placeOf(at.r))
      ? 'held'
      : db.sessionOpts(id).reviewer && !(at?.b.role === 'reviewer' && at.r && inRound(at.r))
        ? 'retired' // no item it reviews now (stopped, parked, its seat given to another): a stale ask
        : db.sessionOpts(id).write && !cx.byStep(id)
          ? 'retired' // a step's agent past its step: a wake would change the tree that the line judges
          : null
  })
  // doc's, never a later row; redacted again with today's secrets (a value stored before it was one).
  const resultOf = (r: ItemRow): string | null => (r.doc ? settings.redactStored(store.resultText(r.doc)) : null)
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const machine = createMachine({ store, settings, raw, moveItem, stepsIn: (r) => stepsIn(r) }, mods),
    { logHere, hold } = machine
  // A build hostd's stop cut short: failed, its button builds again.
  for (const r of store.building()) {
    const vs = viewStates(r.views).map((v) =>
      v.state === 'building' ? { ...v, state: 'failed' as const, log: 'hostd restarted during its build' } : v,
    )
    store.setViews(r.project, r.key, vs)
  }
  const heldDaysOf = (project: ProjectId) => config(project)?.heldDays ?? DEFAULTS.heldDays
  // A project's value read once per synchronous pass (a microtask clears it): a tick and factory.list ask for every
  // item, and each read costs queries or files.
  const perPass = <V>(read: (p: ProjectId) => V) => {
    const m = new Map<ProjectId, V>()
    const get = (p: ProjectId) => {
      if (!m.size) queueMicrotask(() => m.clear())
      if (!m.has(p)) m.set(p, read(p))
      return m.get(p)!
    }
    return Object.assign(get, { clear: () => m.clear() })
  }
  // The project's switches (db.ts FactorySwitches). flip is their only writer.
  const switches = perPass((project) => db.settings(`factory:${project}`))
  const flip = (project: ProjectId, f: FactorySwitches) => {
    const r = db.setSettings(`factory:${project}`, { ...switches(project), ...f })
    switches.clear()
    return r
  }
  const halted = (project: ProjectId) => !!switches(project).halted
  const paused = (project: ProjectId) => !!switches(project).paused
  // From the gated layers each time, none from a broken trusted file.
  const effectiveOr = <T>(project: ProjectId, f: (s: ReturnType<Settings['effective']>) => T, none: T): T => {
    try {
      return f(settings.effective(project))
    } catch {
      return none
    }
  }
  // A project file edited since trust (an agent raising its limits) drops them, from the next pass on. No steps and no
  // rules of a line with an error: none decides by half of what the human wrote, and an item that runs has its own.
  const config = perPass((project): FactoryConfig | null =>
    effectiveOr(
      project,
      (s) => {
        const { steps, rules, ...f } = { ...DEFAULTS, ...s.factory },
          line = !ownLine(project).error && { ...(steps && { steps }), ...(rules && { rules }) }
        return s.factory ? factoryOf(lineConfig({ ...f, ...line }, s.tasks)) : null
      },
      null,
    ),
  )
  const ownLine = perPass((project): OwnLine => effectiveOr(project, (s) => lineOf(s), { line: LINE }))
  const stepsIn = (r: Pick<ItemRow, 'project' | 'line'>): readonly StepRow[] =>
    r.line ? JSON.parse(r.line) : (ownLine(r.project).line ?? LINE)
  const judgesOf: Deps['judgesOf'] = (r, builder) =>
    effectiveOr(
      r.project,
      (s) => {
        const row = stepsIn(r).find((x) => x.id === 'review')?.row,
          factory = { ...s.factory, steps: { review: { ...(row && { row }) } } }
        return reviewerOrder({ tasks: { review: lineModels({ factory, tasks: s.tasks }, 'review') } }, builder)
      },
      [],
    )
  const kindsOf = (project: ProjectId, c = config(project)) => kindsFrom(c)
  const gitEnv = (h = settings.hostEnv()) => netEnv(h.env)
  // Every send of the line, through the board (sessions-board.ts boardFactory): dropped if the item moved (a stop,
  // a park) while sessions.send prepared it (a trust restart, say); the chat may be idle all along, so a stop
  // interrupts nothing.
  const moved = (r: ItemRow) => store.lastMove(r)
  const send = (
    r: ItemRow,
    session: SessionId,
    text: string,
    note: FactoryNote,
    extra?: { reply?: Reply; dispute?: Disputed },
  ) => {
    const m = moved(r)
    return sessions.boardFactory({
      to: session,
      text,
      note,
      ticket: r.key,
      reply: extra?.reply,
      dispute: extra?.dispute,
      still: () => moved(r) === m,
    }) // a factory post
  }
  // A chat of the line by id, only while it is in that workspace with that mark (is): a removed chat's id can come back
  // as another chat.
  const ownedChat = (
    id: SessionId | null | undefined,
    ws: WorkspaceId | null,
    is: (o: ReturnType<Db['sessionOpts']>) => unknown,
  ) => {
    const s = id ? db.get(id) : null
    return s && s.workspace.id === ws && is(db.sessionOpts(s.id)) ? s : null
  }
  const bindings = createBindings({ db, store, sessions, get, ownedChat, send })
  // A pending question dies with its adapter, hostd starting, unless sessions kept it waiting (openAsks): its wait
  // ends now (metrics' human minutes). A kept one is answered as any (session.answer), sent to the resumed builder.
  for (const r of store.withAsk()) {
    const id = askOf(r.ask)?.id
    const s = bindings.of(r, 'builder')?.session
    if (s && sessions.asks(s).some(([k]) => k === id)) continue
    logHere(r, { code: 'questionDropped', text: 'question dropped (restart)' })
    store.dropAsk(r)
  }
  // The item's builder chat, only while it is the one the line started.
  const chat = (r: ItemRow) => bindings.chatOf(r, 'builder')
  const verdictOf = (r: ItemRow, round?: number, seat?: number): FactoryVerdict | undefined => {
    const v = store.verdict(r, round, seat)
    return v
      ? {
          run: v.run,
          round: v.round,
          sha: v.sha,
          pass: !!v.pass,
          criteria: JSON.parse(v.criteria),
          notes: v.notes,
          ts: v.ts,
        }
      : undefined
  }
  // The ref goes with its chat: kept, start would judge a chat that is no more, and its id may come back as another.
  const gone = (r: ItemRow) => {
    bindings.unbind(r, 'builder')
    hold(r, because('chatRemoved', {}))
  }
  const rolesOf = (project: ProjectId): Record<string, FactoryRole> => effectiveOr(project, (s) => s.roles ?? {}, {})
  {
    const [t0, f0, c0, r0] = [track, fileTicket, tell, released]
    track = (project, key, state) => mine(project, [key], () => t0(project, key, state))
    tell = (project, key, text, comment) => mine(project, [key], () => c0(project, key, text, comment))
    released = (project, key, version) => mine(project, [key], () => r0(project, key, version))
    fileTicket = (project, items) =>
      mine(
        project,
        items.flatMap((x) =>
          [...(x.relates ?? []), ...(x.blockedBy ?? []), ...(x.parent ? [x.parent] : [])].filter((k) => KEY.test(k)),
        ),
        () => f0(project, items),
      )
  }

  const deps = {
    db,
    raw,
    store,
    settings,
    sessions,
    views,
    track,
    fileTicket,
    tell,
    ticketOf,
    released,
    listOf,
    writeOf,
    probe,
    member,
    down: false,
    get,
    must,
    resultOf,
    ...machine,
    heldDaysOf,
    switches,
    flip,
    halted,
    paused,
    effectiveOr,
    config,
    lineOf: ownLine,
    stepsIn,
    judgesOf,
    kindsOf,
    rolesOf,
    gone,
    gitEnv,
    send,
    ownedChat,
    chat,
    bindings,
    verdictOf,
  } satisfies Deps
  const { api: engine, ...en } = createEngine(deps, mods)
  const { api: build, ...bu } = createBuild(deps, mods)
  const ck = createCheck(deps, mods)
  const { acts: stepActs, ...sr } = createStepRun(deps, mods)
  const { api: review, ...rv } = createReview(deps, mods)
  const { api: viewApi, gateViews, ...vw } = createViews(deps, mods)
  const { api: chats, ...ch } = createChats(deps, mods)
  const rc = createRace(deps, mods)
  const { api: plans, ...pl } = createPlan(deps, mods)
  const st = createSeats(deps, mods)
  const { api: human, acts: humanActs, ...hu } = createHuman(deps, mods)
  const out = createOutage(deps, mods)
  const { api: roles, acts: roleActs, ...o } = createRoles(deps, mods)
  const { api: gate, acts: gateActs, ...g } = createGate(deps, mods)
  const { api: line } = createLine(deps, mods)
  const { api: writes, mine, ...wr } = createWrites(deps, mods)
  const { api: product, ...pd } = createProduct(deps, mods)
  const { api: decide, ...dc } = createDecide(deps, mods)
  const { api: release, acts: releaseActs, ...rl } = createRelease(deps, mods)
  const { api: cut, acts: cutActs, ...ct } = createCut(deps, mods)
  const { acts: lateActs, ...lt } = createLate(deps, mods)
  const mg = createMerge(deps, mods)
  const { api: lessons, ...ls } = createLessons(deps, mods)
  const { api: metrics, ...m } = createMetrics(deps, mods)
  const hk = createHooks(deps)
  const { api: foreman, ...fm } = createForeman(deps, mods)
  const acts = createActs(deps, mods, {
    ...humanActs,
    ...stepActs,
    ...roleActs,
    ...gateActs,
    ...releaseActs,
    ...cutActs,
    ...lateActs,
  })
  const helpers: Omit<Ctx, keyof Deps> = {
    ...en,
    ...bu,
    ...ck,
    ...sr,
    ...rv,
    ...vw,
    ...ch,
    ...rc,
    ...pl,
    ...st,
    ...hu,
    ...out,
    ...o,
    ...g,
    ...wr,
    ...pd,
    ...dc,
    ...rl,
    ...ct,
    ...lt,
    ...mg,
    ...ls,
    ...m,
    ...hk,
    ...fm,
  }
  const cx: Ctx = Object.assign(deps, helpers)
  // The machine's listeners that the root owns: the ticket's status and the gate's views after a logged move; the
  // chat rows (sessions.onItem below) after a write of what they show; the board wakes that boardHold above held.
  const CHAT_COLS = [
    'hold',
    'asking',
    'answer',
    'dispute',
    'ask',
    'acceptor',
    'asked',
    'report',
    'watch',
    'signed',
    'merge_why',
  ]
  machine.on('log', (r, from, to) => (cx.status(r.project, r.key), gateViews(r.project, r.key, from, to)))
  machine.on('patch', (r, f) => {
    // its builder chat's row carries the open question and whether the item waits for the human (sessions.onItem):
    // sent again, after the caller's transaction (a chat its binding leaves: factory-bindings.ts)
    if (CHAT_COLS.some((c) => c in f)) bindings.shown(r)
  })
  machine.on('move', (r, now, to) => {
    const s = bindings.of(r, 'builder')?.session
    // Let go: its waiting wakes go now; back to its build, after the turn of the line's message (its end drains them).
    if (s && holdsTree(placeOf(now)) && !holdsTree(to) && to !== 'build') queueMicrotask(() => sessions.boardWake(s))
    const rev = bindings.of(now, 'reviewer')?.session // its review over: what waits for its reviewer is dropped, or goes
    if (rev && inRound(now) && !isJudging(to)) queueMicrotask(() => sessions.boardWake(rev))
  })

  if (held) for (const p of db.projects()) if (config(p.id) && !halted(p.id)) human.halt({ project: p.id, on: true })
  const life = lifetime(globalThis, mark)
  const pulse = { ticks: 0, polls: 0 }
  pulses.add(pulse)
  life.add(() => pulses.delete(pulse))
  const poll = () => (cx.prPoll(), pulse.polls++)
  life.every(limits.prPollMs, poll, { unref: true, name: 'timer factory PRs' })
  life.after(0, poll) // a restart: no wait of a whole interval

  const tick = () => (cx.tick(), pulse.ticks++)
  life.every(limits.factoryTickMs, tick, { unref: true, name: 'timer factory tick' })
  life.after(0, tick)

  // A builder chat: its working item's open question, and whether the item it builds waits for the human (needOf), in
  // any state.
  sessions.onLimit(chats.limitCanResume)
  sessions.onItem((id) => {
    const at = bindings.bindingOf(id),
      i = at?.b.role === 'builder' && at.r ? cx.lightView(at.r, true) : null,
      asking = i && waitOf(i, 'question')
    return {
      ...(asking && { asking: { ...asking, project: i.project, key: i.key } }),
      ...(i && needOf(i) && { owes: true as const }),
    }
  })
  return {
    ...engine,
    ...build,
    ...review,
    ...viewApi,
    ...chats,
    ...plans,
    ...human,
    ...acts,
    ...roles,
    ...gate,
    ...line,
    ...writes,
    ...product,
    ...decide,
    ...release,
    ...cut,
    ...lessons,
    ...foreman,
    ...metrics,
    // The factory tables' own writes so far (factory-store.ts rev): server.ts factorySeen's gate.
    rev: store.rev,
    stop() {
      cx.down = true
      life.stop()
    },
  }
}
