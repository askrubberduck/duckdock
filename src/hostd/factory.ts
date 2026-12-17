import type { Changes, SQLQueryBindings } from 'bun:sqlite'

// The factory line (protocol.ts factory.*): a human enqueues a ticket by key (or its tracker status brings it in,
// [factory.intake]), each source's checked by the same facts at the gate; hostd reads it and runs it in its own worktree
// chat and judges the chat's claim of done by artifacts (commits ahead, a clean tree), never by what the agent says.
// Only this file moves an item; its agent tools, the reviewer's factory_verdict, the builder's factory_propose and
// factory_ask, and a role's factory_answer, are checked like any input. A proposal waits in the gate (proposed) for the
// human's go, or the owner's rule's. A document kind's done is its builder's factory_result (stored, judged by the
// reviewer, accepted by the human). A builder's question goes to a role's read-only chat or to the human; the
// builder waits, unjudged, for the answer as its next message; so it does for the human's verdict on a criterion it
// disputes (factory_dispute). A document's acceptor may be a role: the same read-only role chat, its verdict
// factory_accept_verdict. The project's product (a role, in one read-only chat of the project) decides first what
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
  whyText,
  type Disputed,
  canMove,
  ENDS,
  needsHuman,
  TREE_HELD,
  factoryOf,
  lineConfig,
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
  type FactoryRole,
  type FactoryRoute,
  type FactoryState,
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
} from '../protocol.ts'
import type { TicketList, TicketView } from '../tickets.ts'
import type { Db, FactorySwitches } from './db.ts'
import { createChats } from './factory-chats.ts'
import { createGate } from './factory-gate.ts'
import { createHuman } from './factory-human.ts'
import { createLessons } from './factory-lessons.ts'
import { createLine } from './factory-line.ts'
import { createMerge } from './factory-merge.ts'
import { createMetrics } from './factory-metrics.ts'
import { createOutage } from './factory-outage.ts'
import { createPlan } from './factory-plan.ts'
import { askShown, kindsFrom, overOf, type FactoryConfig, type Kinds } from './factory-policy.ts'
import { createProduct } from './factory-product.ts'
import { createRace } from './factory-race.ts'
import { createRelease, type Fetched } from './factory-release.ts'
import { createRoles, type Side } from './factory-roles.ts'
import { createSeats } from './factory-seats.ts'
import {
  askingOf,
  askOf,
  createFactoryStore,
  said,
  viewStates,
  type DecisionRow,
  type By,
  type ItemRow,
  type LessonRow,
  type Out,
  type RunRow,
} from './factory-store.ts'
import { createWrites } from './factory-writes.ts'
import { netEnv } from './git.ts'
import type { HubMember } from './hub-member.ts'
import { limits } from './limits.ts'
import type { Reply } from './sessions-board.ts'
import type { Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'
import type { Views } from './views.ts'

// Each live line's ticks and PR polls run so far: a test waits for a count of them (hostd-harness.ts aTick, polls),
// not for a time that a loaded machine may not reach.
export const pulses = new Set<{ ticks: number; polls: number }>()

export type Deps = {
  db: Db
  raw: Db['raw']
  store: ReturnType<typeof createFactoryStore>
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
  // The item as stored, its one write (set) and its one state change (move), the log, and what every module reads.
  get(project: ProjectId, key: string): ItemRow | null
  must(project: ProjectId, key: string): ItemRow
  resultOf(r: ItemRow): string | null
  log(r: Pick<ItemRow, 'project' | 'key' | 'run'>, from: string | null, to: string, reason: string | null, w?: By): void
  set(r: ItemRow, f: Record<string, SQLQueryBindings>): void
  move(r: ItemRow, to: FactoryState, why: FactoryWhy | null, f?: Record<string, SQLQueryBindings>, w?: By): void
  heldDaysOf(project: ProjectId): number
  switches(project: ProjectId): FactorySwitches
  flip(project: ProjectId, f: FactorySwitches): Changes
  halted(project: ProjectId): boolean
  paused(project: ProjectId): boolean
  effectiveOr<T>(project: ProjectId, f: (s: ReturnType<Settings['effective']>) => T, none: T): T
  config(project: ProjectId): FactoryConfig | null
  kindsOf(project: ProjectId, c?: FactoryConfig | null): Kinds
  rolesOf(project: ProjectId): Record<string, FactoryRole>
  still(r: ItemRow, state: FactoryState): boolean
  park(r: ItemRow, why: FactoryWhy): undefined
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
  verdictOf(r: ItemRow, round?: number, seat?: number): FactoryVerdict | undefined
}
type DecideModel = { spec: string; admit: number; admitN: number; votes: number; pass: number }
type TurnEnd = Extract<SessionEvent, { type: 'turn_end' }>
// What the factory modules share: createFactory's arguments and the item's core (Deps), then each module's API to the
// others. A module reads Deps as it is created and the rest through mods(), once createFactory has built it.
export type Ctx = Deps & {
  // factory-line.ts: the queue's tick, a run's start, its builder and reviewer chats, settle, and the views.
  serial(r: Pick<ItemRow, 'project' | 'key'>, f: () => Promise<unknown>): Promise<void>
  serving(r: Pick<ItemRow, 'project' | 'key'>): boolean // a serial run of r's now (its start, a judgment)
  tick(): void
  start(r: ItemRow): Promise<void>
  judgeNow(r: ItemRow): Promise<void>
  held(): Record<ProjectId, number>
  next(): FactoryNext
  reviewerOf(r: ItemRow): Session | null
  byReviewer(id: string, all?: boolean): ItemRow | null
  again(r: ItemRow): void
  midChats(r: ItemRow): Session[]
  view(r: ItemRow): FactoryItem
  lightView(r: ItemRow): FactoryItem // view without the verdict and a document's result (factory.counts)
  bySession(id: string): ItemRow | null
  byChat(id: string): ItemRow | null
  builderAgentOf(r: ItemRow, c: FactoryConfig, out?: ReadonlySet<AgentKind>): (AgentConfig & { why?: string }) | null
  // factory-chats.ts: the line's chats as they run (events, outages, removal, the watchdog).
  waitBg(id: SessionId): void
  watch(r: ItemRow): void
  // factory-race.ts: an item's twin, the race's win and its loser.
  race(r: ItemRow, c: FactoryConfig, b: AgentConfig, out: ReadonlySet<AgentKind>): void
  raced(r: ItemRow): ItemRow | null
  raceTick(r: ItemRow): boolean
  lose(r: ItemRow, why: FactoryWhy): void // a race's loser, or a twin whose race is over, dropped
  // factory-plan.ts: a deep item's planning stage.
  plannerOf(r: ItemRow): Session | null
  byPlanner(id: string, planning?: boolean): ItemRow | null
  planPick(r: ItemRow, c: FactoryConfig): Promise<{ pick: AgentConfig } | { why: string } | null>
  plan(r: ItemRow, c: FactoryConfig): Promise<void>
  plannerGone(id: SessionId): void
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
  seat(r: ItemRow, c: FactoryConfig): Promise<(LineModel & { fallback: AgentKind | null }) | null>
  // factory-human.ts: the human's resolve, stop, rank and halt; the To PR calls under way.
  doneAlready(r: ItemRow, w?: By): void
  prGoing(r: Pick<ItemRow, 'project' | 'key'>): boolean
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
  roundOf(r: ItemRow, c: FactoryConfig | null, st: Result<'workspace.status'>): Record<string, SQLQueryBindings>
  viewsAt(r: ItemRow, at: 'gate' | 'accept'): void
  dropDir(project: ProjectId, dir: string): Promise<void>
  // factory-roles.ts: a role's chats, the builder's questions and disputes answered, a document's acceptance.
  roleOf(r: Pick<ItemRow, 'roles' | 'workspace'>, name: string): Session | null
  byRole(id: string): { r: ItemRow; name: string } | null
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
  deliver(r: ItemRow): void
  acceptorOf(r: ItemRow): FactoryAcceptor
  answerBy(p: { project: ProjectId; key: string; text: string }, by: string): FactoryItem
  disputeBy(
    p: { project: ProjectId; key: string; verdict: 'keep' | 'drop'; note?: string },
    by: string,
    revise?: { criterion: string; text: string },
    conf?: number | null,
  ): FactoryItem
  // factory-gate.ts: what goes on the line (enqueue, intake, proposals, the gate's verdicts), a run's ticket read, its
  // class.
  gateBy(p: Params<'factory.gate'>, by: string, revising?: boolean, conf?: number | null): Promise<FactoryItem>
  fresh(r: ItemRow): Promise<boolean>
  file(r: ItemRow): Promise<void>
  fixClass(r: ItemRow, answer?: string): void
  raiseClass(r: ItemRow): void
  cycleOf(project: ProjectId, key: string, ks: string[]): void
  sameAs(project: ProjectId, prompt: string, but?: string): Pick<ItemRow, 'key' | 'prompt' | 'state'> | undefined
  intakePoll(project: ProjectId, status: string): Promise<void>
  recheck(r: ItemRow): Promise<void>
  sync(r: ItemRow): Promise<void>
  fpKey(project: ProjectId): string
  splitPlan(r: ItemRow, tasks: NonNullable<Params<'factory.plan'>['subtasks']>): string | null
  subtasksWhy(r: ItemRow, tasks: NonNullable<Params<'factory.plan'>['subtasks']>): string | null
  // factory-writes.ts: a line chat's tracker writes, the write batch's go and its apply.
  applyBatch(r: ItemRow): Promise<void>
  goRows(r: ItemRow, picked: number[] | undefined): Promise<void>
  // factory-product.ts: the product's decisions and its journal, the watch on them, the decide model's fast answers.
  productOf(project: ProjectId): (NonNullable<FactoryConfig['product']> & { brief: string }) | null
  wants(project: ProjectId, subject: FactorySubject): boolean
  escalate(r: ItemRow, subject: FactorySubject, at: number, matter: string, criterion?: string): void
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
  decideOf(project: ProjectId): DecideModel | null
  admitted(project: ProjectId, q: string, dc: DecideModel): boolean
  advise(r: ItemRow): void
  productTick(): void
  // factory-release.ts: the PR, its ticket's status, held windows, escape, release and cut.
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
  // factory-merge.ts: [factory.merge]'s facts on a pr item, the merge queue and the merge.
  mergeStep(r: ItemRow, m: FactoryMerge, v: ForgePr, dir: string, fetched: Fetched, head?: string): Promise<void>
  setWait(r: ItemRow, wait: FactoryWhy | null): void
  mergeQueue(): Partial<Record<ProjectId, string[]>>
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
  credit(r: ItemRow | RunRow, k: 'helped' | 'harmed'): void
  lessonOf(l: LessonRow): FactoryLesson
  // factory-metrics.ts: what the line shows (list, metrics) and the router.
  routeOf(project: ProjectId): FactoryRoute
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
  const store = createFactoryStore(raw),
    { get, must } = store
  // A builder's board wakes wait while the line judges or lands its commit (move lets them go).
  sessions.boardHold((id) =>
    store.ofChat(id).some((r) => TREE_HELD.includes(r.state))
      ? 'held'
      : db.sessionOpts(id).reviewer && !store.reviewingWith(id).length
        ? 'retired' // no item it reviews now (stopped, parked, its seat given to another): a stale ask
        : null,
  )
  // doc's, never a later row; redacted again with today's secrets (a value stored before it was one).
  const resultOf = (r: ItemRow): string | null => (r.doc ? settings.redactStored(store.resultText(r.doc)) : null)
  // A move (from is not to) rewrites the ticket's status, once the move is stored (status).
  const log = (
    r: Pick<ItemRow, 'project' | 'key' | 'run'>,
    from: string | null,
    to: string,
    reason: string | null,
    w?: By,
  ) => {
    store.log(r, from, to, reason, w)
    if (from !== to)
      setTimeout(() => {
        if (cx.down) return // stopped since: its database is closed
        cx.status(r.project, r.key)
        gateViews(r.project, r.key, from, to)
      })
  }
  // A pending question dies with its adapter, hostd starting, unless sessions kept it waiting (openAsks): its wait
  // ends now (metrics' human minutes). A kept one is answered as any (session.answer), sent to the resumed builder.
  for (const r of store.withAsk()) {
    const id = askOf(r.ask)?.id
    if (r.session && sessions.asks(r.session).some(([k]) => k === id)) continue
    log(r, r.state, r.state, 'question dropped (restart)')
    store.dropAsk(r)
  }
  // A build hostd's stop cut short: failed, its button builds again.
  for (const r of store.building()) {
    const vs = viewStates(r.views).map((v) =>
      v.state === 'building' ? { ...v, state: 'failed' as const, log: 'hostd restarted during its build' } : v,
    )
    store.setViews(r.project, r.key, vs)
  }
  const CHAT_COLS = ['state', 'asking', 'answer', 'session', 'dispute', 'ask', 'acceptor', 'report', 'watch']
  const set = (r: ItemRow, f: Record<string, SQLQueryBindings>) => {
    store.setItem(r, f)
    const was = r.session
    Object.assign(r, f)
    // its builder chat's row carries the open question and whether the item waits for the human (sessions.onItem):
    // sent again, after the caller's transaction; a chat it leaves too, both gone from it
    if (CHAT_COLS.some((c) => c in f))
      queueMicrotask(() => new Set([was, r.session]).forEach((id) => id && sessions.touch(id)))
  }
  const move = (
    r: ItemRow,
    to: FactoryState,
    why: FactoryWhy | null,
    f: Record<string, SQLQueryBindings> = {},
    w?: By,
  ) => {
    const now = must(r.project, r.key)
    r.state = now.state // as stored: a turn_end may have parked it while r's holder awaited
    if (!canMove(r.state, to)) throw new Error(`factory item ${r.key} cannot go from ${r.state} to ${to}`)
    // Only a working item asks: its question's wait (human minutes) ends with the move, the human's turn now the item's.
    if (now.ask) log(r, r.state, r.state, `question dropped (${to})`)
    if (now.asking) log(r, r.state, r.state, `ask closed (${to})`) // its answer, if one comes, moves nothing
    if (now.dispute) log(r, r.state, r.state, `dispute closed (${to})`) // a drop already made stands
    const { reason } = said(why)
    log(r, r.state, to, reason, w)
    if (ENDS.includes(to)) cx.indexEnd(r, to, reason)
    set(r, {
      ...f,
      state: to,
      ...said(why),
      ...(now.ask && { ask: null }),
      ...(now.asking && { asking: null, answer: null, role_sent: 0, role_turns: 0 }),
      ...(now.dispute && { dispute: null }),
      ...(to === 'working' && now.already && { already: null }), // a claim of done already holds one working stint
    })
    const s = r.session
    // Let go: its waiting wakes go now; back to working, after the turn of the line's message (its end drains them).
    if (s && TREE_HELD.includes(now.state) && !TREE_HELD.includes(to) && to !== 'working')
      queueMicrotask(() => sessions.boardWake(s))
    const rev = now.reviewer // its review over: what waits for its reviewer is dropped, or goes
    if (rev && now.state === 'reviewing' && to !== 'reviewing') queueMicrotask(() => sessions.boardWake(rev))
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
  // A project file edited since trust (an agent raising its limits) drops them, from the next pass on.
  const config = perPass((project): FactoryConfig | null =>
    effectiveOr(
      project,
      (s) => (s.factory ? factoryOf(lineConfig({ ...DEFAULTS, ...s.factory }, s.tasks)) : null),
      null,
    ),
  )
  const kindsOf = (project: ProjectId, c = config(project)) => kindsFrom(c)
  // After an await, before the act that follows it: the item as step would judge it now. Moved or halted: no act (a
  // later step sees it); over a limit: parked. An act already under way is not called back (protocol.ts factory.halt).
  const still = (r: ItemRow, state: FactoryState) => {
    const now = must(r.project, r.key)
    if (now.state !== state || halted(r.project)) return false
    const over = overOf(now, config(r.project))
    return over ? (park(r, over), false) : true
  }
  // No settings because the trusted file is broken: the item parks with the file's error, not a bare noSettings.
  const brokenOr = (project: ProjectId, why: FactoryWhy) => {
    if (why.code !== 'noSettings') return why
    try {
      settings.effective(project)
      return why
    } catch (e) {
      return because('badSettings', { error: settings.errorText(project, e) })
    }
  }
  // A race's twin never waits for the human: it drops, and its item builds on alone (factory-race.ts lose).
  const park = (r: ItemRow, why: FactoryWhy) =>
    void (r.race && canMove(must(r.project, r.key).state, 'dropped')
      ? cx.lose(r, because('raceOff', { text: whyText(brokenOr(r.project, why)) }))
      : canMove(must(r.project, r.key).state, 'waiting-human') && move(r, 'waiting-human', brokenOr(r.project, why)))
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
  // The item's chat, only while it is the one the line started.
  const chat = (r: ItemRow) => ownedChat(r.session, r.workspace, (o) => o.factory)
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
    set(r, { session: null })
    park(r, because('chatRemoved', {}))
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
    log,
    set,
    move,
    heldDaysOf,
    switches,
    flip,
    halted,
    paused,
    effectiveOr,
    config,
    kindsOf,
    rolesOf,
    still,
    park,
    gone,
    gitEnv,
    send,
    ownedChat,
    chat,
    verdictOf,
  } satisfies Deps
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const { api: line, gateViews, ...l } = createLine(deps, mods)
  const { api: chats, ...ch } = createChats(deps, mods)
  const rc = createRace(deps, mods)
  const { api: plans, ...pl } = createPlan(deps, mods)
  const st = createSeats(deps, mods)
  const { api: human, ...hu } = createHuman(deps, mods)
  const out = createOutage(deps, mods)
  const { api: roles, ...o } = createRoles(deps, mods)
  const { api: gate, ...g } = createGate(deps, mods)
  const { api: writes, mine, ...wr } = createWrites(deps, mods)
  const { api: product, ...pd } = createProduct(deps, mods)
  const { api: release, prPoll, ...rl } = createRelease(deps, mods)
  const mg = createMerge(deps, mods)
  const { api: lessons, ...ls } = createLessons(deps, mods)
  const { api: metrics, ...m } = createMetrics(deps, mods)
  const helpers: Omit<Ctx, keyof Deps> = {
    ...l,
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
    ...rl,
    ...mg,
    ...ls,
    ...m,
  }
  const cx: Ctx = Object.assign(deps, helpers)

  if (held) for (const p of db.projects()) if (config(p.id) && !halted(p.id)) human.halt({ project: p.id, on: true })
  const life = lifetime()
  const pulse = { ticks: 0, polls: 0 }
  pulses.add(pulse)
  life.add(() => pulses.delete(pulse))
  const poll = () => (prPoll(), pulse.polls++)
  life.every(limits.prPollMs, poll, { unref: true })
  life.after(0, poll) // a restart: no wait of a whole interval

  // A restart left working chats idle (sessions marks them so): judged as they are. Reviews: tick's step.
  for (const r of store.workingChats()) void cx.serial(r, () => cx.judgeNow(r))
  const tick = () => (cx.tick(), pulse.ticks++)
  life.every(limits.factoryTickMs, tick, { unref: true })
  life.after(0, tick)

  // A builder chat: its working item's open question, and whether any item it builds waits for the human (a park, a
  // dispute, an accept… in any state: needsHuman over its view, busy too; an answered question no more).
  sessions.onLimit(chats.limitCanResume)
  sessions.onItem((id) => {
    const r = cx.bySession(id),
      q = askingOf(r?.asking),
      owes = store.ofChat(id).some((x) => needsHuman(cx.lightView(x)))
    return {
      ...(q && {
        asking: {
          ...askShown(q, settings.redactStored),
          project: r!.project,
          key: r!.key,
          ...(r!.answer != null && { answered: true }),
        },
      }),
      ...(owes && { owes: true as const }),
    }
  })
  return {
    ...line,
    ...chats,
    ...plans,
    ...human,
    ...roles,
    ...gate,
    ...writes,
    ...product,
    ...release,
    ...lessons,
    ...metrics,
    // The factory tables' own writes so far (factory-store.ts rev): server.ts factorySeen's gate.
    rev: store.rev,
    stop() {
      cx.down = true
      life.stop()
    },
  }
}
