// The factory line (protocol.ts factory.*): tickets that chats of the line build, review and merge. createFactory builds
// the modules of this folder and joins them. Read Ctx first: it lists each module with what it gives the others.
// engine.ts steps an item to its stage (stage/), and only machine.ts moves it. policy/ decides without I/O, store/ holds
// the rows. docs/factory.md tells what the human sees.
// hostd judges a claim of done by artifacts (commits ahead, a clean tree), never by what the agent says, and checks the
// agents' tools (factory_verdict, factory_propose, factory_ask, factory_result, factory_dispute) like any input.
import type { Changes } from 'bun:sqlite'

import type { ForgeCx, ForgePort, ForgePr } from '../../forges/forges.ts'
import { lifetime } from '../../lib/lifetime.ts'
import { netEnv } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import { mark } from '../../node/watchdog.ts'
import {
  because,
  needOf,
  lineConfig,
  lineModels,
  mayAlone,
  reviewerOrder,
  FACTORY_DEFAULTS as DEFAULTS,
  type Account,
  type AgentConfig,
  type AgentId,
  type AgentKind,
  type AgentUsage,
  type FactoryItem,
  type HelperId,
  type FactoryCause,
  type FactoryOffer,
  type FactFail,
  type ForemanDid,
  type FactoryNext,
  type FactoryNote,
  type FactoryRelease,
  type FactoryRoute,
  type FactoryVerdict,
  type FactoryMerge,
  type FactoryWhy,
  type FactoryWriteOp,
  type LineModel,
  type Result,
  type Session,
  type TicketDraft,
  type TrackerArgs,
  type SessionId,
  type WorkspaceId,
  type ProjectId,
  waitOf,
  type Place,
  placeOf,
  isJudging,
  isStep,
  holdsTree,
  LINE,
  lineOf,
  type OwnLine,
  type Params,
  type StepRow,
} from '../../protocol.ts'
import { KEY } from '../../schema/params/params.ts'
import type { TicketList, TicketView } from '../../trackers/tickets.ts'
import type { createHelpers } from '../bots/helpers.ts'
import type { Db, FactorySwitches } from '../db.ts'
import type { gateEnv } from '../decide.ts'
import type { HubMember } from '../hub/member.ts'
import type { MemoryPort } from '../notes/notes.ts'
import type { Sessions } from '../sessions/sessions.ts'
import type { Settings } from '../settings/settings.ts'
import { createActs } from './acts.ts'
import { createAnswers } from './answers.ts'
import { createBindings, type Bindings } from './bindings.ts'
import { createCauses } from './causes.ts'
import { createChats } from './chats.ts'
import { createCut } from './cut.ts'
import { createDid } from './did.ts'
import { createEngine } from './engine.ts'
import { createForeman } from './foreman.ts'
import { createGate } from './gate.ts'
import { createHuman } from './human.ts'
import { createJournal } from './journal.ts'
import { createLadder } from './ladder.ts'
import { createLine } from './line.ts'
import { createMachine, type Machine } from './machine.ts'
import { createMerge } from './merge.ts'
import { createMetrics } from './metrics.ts'
import { createOffers } from './offers.ts'
import { createOutage } from './outage.ts'
import type { Failed } from './policy/causes.ts'
import type { TicketWait } from './policy/foreman.ts'
import { takenRow } from './policy/merge.ts'
import { inRound, kindsFrom, type FactoryConfig, type Kinds } from './policy/policy.ts'
import { createRelease, type Fetched } from './release.ts'
import { createSeats } from './seats.ts'
import { createShown } from './shown.ts'
import { createSimilar } from './similar.ts'
import { createBuild } from './stage/build.ts'
import { createCheck } from './stage/check.ts'
import { createReview } from './stage/review.ts'
import { createStepRun } from './stage/run.ts'
import {
  askOf,
  createFactoryStore,
  type By,
  type Due,
  type ItemPatch,
  type ItemRow,
  type CauseRow,
  type Out,
  type RunRow,
} from './store/store.ts'
import { createLineTalk } from './talk-line.ts'
import { createWrites } from './writes.ts'

// Each live line's ticks and PR polls run so far: a test waits for a count of them (hostd-harness.ts aTick, polls),
// not for a time that a loaded machine may not reach.
export const pulses = new Set<{ ticks: number; polls: number }>()

export type Deps = {
  db: Db
  raw: Db['raw']
  store: Omit<ReturnType<typeof createFactoryStore>, 'moveItem'> // its moveItem: the machine's alone
  settings: Settings
  sessions: Sessions
  memory: Pick<MemoryPort, 'recall' | 'save' | 'list'> // the foreman's
  helpers: Pick<ReturnType<typeof createHelpers>, 'advisers' | 'paid' | 'get' | 'merges'>
  // createFactory's tracker callbacks; track, fileTicket, tell and released as mine (factory/writes.ts) wraps them.
  answered: () => void // the foreman, to the human's question about the line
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
  member: Pick<HubMember, 'claim' | 'drop' | 'epoch' | 'hubbed'> // this host's hub (hub/member.ts): a tracker key's claim before its put
  down: boolean // hostd stopping: the db closes under work in flight
  // The item as stored, and what every module reads. Its writes, the log and their listeners: the machine's (Machine).
  get(project: ProjectId, key: string): ItemRow | null
  must(project: ProjectId, key: string): ItemRow
  resultOf(r: ItemRow): string | null
  switches(project: ProjectId): FactorySwitches
  flip(project: ProjectId, f: FactorySwitches): Changes
  halted(project: ProjectId): boolean
  config(project: ProjectId): FactoryConfig | null
  lineOf(project: ProjectId): OwnLine // its line as its settings make it now, or what is wrong with them
  // The steps of an item's line: its own from its run's start, else its project's as it is now.
  stepsIn(r: Pick<ItemRow, 'project' | 'line'>): readonly StepRow[]
  // The review entries of an item (reviewerOrder), from the matrix row that its own line names.
  judgesOf(r: Pick<ItemRow, 'project' | 'line'>, builder: AgentKind): LineModel[]
  kindsOf(project: ProjectId, c?: FactoryConfig | null): Kinds
  gone(r: ItemRow): void
  gitEnv(h?: ReturnType<Settings['hostEnv']>): Record<string, string>
  send(r: ItemRow, session: SessionId, text: string, note: FactoryNote): Promise<{}>
  ownedChat(
    id: SessionId | null | undefined,
    ws: WorkspaceId | null,
    is: (o: ReturnType<Db['sessionOpts']>) => unknown,
  ): Session | null
  chat(r: ItemRow): Session | null
  bindings: Bindings
  verdictOf(r: ItemRow, round?: number, seat?: number): FactoryVerdict | undefined
} & Machine
// What the factory modules share: createFactory's arguments and the item's core (Deps), then each module's API to the
// others. A module reads Deps as it is created and the rest through mods(), once createFactory has built it.
export type Ctx = Deps & {
  // factory/engine.ts: the scheduler (tick, the item lock, admission, the step to an item's stage).
  serial(r: Pick<ItemRow, 'project' | 'key'>, f: () => Promise<unknown>): Promise<void>
  serving(r: Pick<ItemRow, 'project' | 'key'>): boolean // a serial run of r's now (its start, a judgment)
  tick(): void
  step(r: ItemRow): Promise<void>
  onward(r: ItemRow, v?: FactoryVerdict, outcome?: string): Promise<void>
  seatsNow(r: ItemRow, c: FactoryConfig): number
  again(r: ItemRow): void
  soon(r: ItemRow, f: () => Promise<unknown>): void // in its lock, once the caller has let go of it
  held(): Record<ProjectId, number>
  next(): FactoryNext
  midChats(r: ItemRow): Session[]
  // factory/stage/build.ts: a run's start, its builder's turns judged, its provider's wait.
  start(r: ItemRow): Promise<void>
  judgeNow(r: ItemRow): Promise<void>
  sendBack(r: ItemRow, outcome: string, why: FactoryWhy, m: Due, f?: ItemPatch, w?: By): Promise<void>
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
  // factory/stage/check.ts: the project's check before a round's reviewers.
  check(r: ItemRow, names: string[]): Promise<void>
  // factory/stage/run.ts: a project's own step (its command run).
  runStep(r: ItemRow, at: StepRow): Promise<void>
  // factory/stage/review.ts: a claimed item's round, each seat's reviewer, the verdict settled, another builder.
  openRound(r: ItemRow, c: FactoryConfig): Promise<void>
  reviewStep(r: ItemRow, c: FactoryConfig): Promise<void>
  unreviewed(r: ItemRow, c: FactoryConfig, check: boolean, refuse?: boolean): Promise<boolean>
  reviewerOf(r: ItemRow): Session | null
  byReviewer(id: SessionId): ItemRow | null
  // factory/shown.ts: an item as shown (the wire's FactoryItem).
  view(r: ItemRow): FactoryItem
  // view for its waits: no verdict, no document's result.
  lightView(r: ItemRow): FactoryItem
  listView(rs: ItemRow[], project?: ProjectId, light?: boolean): FactoryItem[] // a list's items, their bindings in one read
  // factory/chats.ts: the line's chats as they run (events, outages, removal, the watchdog).
  bgWaits(id: SessionId, now: number): boolean
  watch(r: ItemRow): void
  workChat(r: ItemRow): Session | null // the one that works on it where it stands
  // factory/seats.ts: protected paths, risk seats, a seat's review entry.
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
  // what tells how big the change from base to sha is; lines null: git cannot say
  sizeFacts(
    r: ItemRow,
    base: string | null | undefined,
    sha: string,
    most: number,
  ): Promise<{ hit: FactoryWhy | null; lines: number | null; binary: boolean; near: boolean }>
  // what a when reads of its branch at sha, as its columns (none when no step of its line asks); null: git cannot say
  diffAt(r: ItemRow, st: Result<'workspace.status'>, sha: string | null | undefined): Promise<{ diff?: string } | null>
  seat(r: ItemRow, c: FactoryConfig): Promise<(LineModel & { fallback: AgentKind | null }) | null>
  // factory/human.ts: the human's acts on a parked item, stop, rank and halt; the To PR calls under way.
  doneAlready(r: ItemRow, w?: By): void
  reworkBy(r: ItemRow, note: string | undefined, by: string, may?: () => boolean): Promise<void>
  swapBy(r: ItemRow, note: string | undefined, by: string, may?: () => boolean): Promise<void>
  requeueBy(r: ItemRow, by: string): void
  judgeAgainBy(r: ItemRow, by: string, may: () => boolean): Promise<void>
  answerBy(p: { project: ProjectId; key: string; text: string }, proof?: string): FactoryItem // factory/answers.ts
  correct(r: ItemRow, asked: string, words: string): void
  didOf(project: ProjectId | undefined): ForemanDid[] // factory/did.ts
  leading(r: ItemRow): boolean // factory/foreman.ts
  act(p: Params<'factory.act'>): FactoryItem | Promise<FactoryItem> // factory/acts.ts
  // a ticket as the foreman read its text; fill: it reads it now; force: the human lets it go
  specTicket(
    project: ProjectId,
    key: string,
    fill?: boolean | 'force',
  ): Promise<(TicketView & { desc: string; wait?: TicketWait | null }) | null>
  asks(r: ItemRow, q: Extract<TicketWait, { to: 'ask' }>): void
  canSwap(r: ItemRow, c: FactoryConfig): Promise<boolean>
  swapAt(r: ItemRow, outcome: string, why: FactoryWhy, text: string): Promise<boolean> // from its PR's step, once a run
  maySwap(r: ItemRow): boolean
  liveBuilder(r: ItemRow): Session | null
  chainMark(r: ItemRow): string
  going(r: ItemRow, f: () => Promise<void>): Promise<void> // its way to the PR, one at a time
  parked(r: ItemRow): ItemRow // throws unless it is parked still, with nothing under way on it
  prGoing(r: Pick<ItemRow, 'project' | 'key'>): Promise<void> | undefined
  // factory/outage.ts: the providers out (an outage, a probe, the human's clear), and the waits they put on the line.
  accountOf(agent: AgentId, project: ProjectId, id?: SessionId): Promise<Account>
  outsOf(c: FactoryConfig, project: ProjectId, agents?: readonly AgentKind[]): Promise<Set<AgentKind>>
  outFor(agent: AgentId, project: ProjectId, id?: SessionId): Promise<Out | null>
  outNow(agent: AgentKind, project: ProjectId): boolean
  markOut(id: SessionId, project: ProjectId, err: string, resetAt?: number | null): Promise<void>
  clearOut(key: string, by?: string | null): Promise<void>
  probeOuts(): void
  gated(r: ItemRow, s: Session): Promise<boolean>
  pastLimit(r: ItemRow, s: Session): Promise<void>
  builderOf(r: Pick<ItemRow, 'project' | 'kind' | 'class'>, c: FactoryConfig): (AgentConfig & { why?: string }) | null
  blocksOf(r: Pick<ItemRow, 'project' | 'key' | 'kind' | 'done' | 'prompt' | 'parent' | 'parent_title'>): {
    instruction: string
    kind: string
    why: string
    similar: string
  }
  roundOf(r: ItemRow, c: FactoryConfig | null, st: Result<'workspace.status'>): ItemPatch
  // factory/answers.ts: the builder's questions answered, a document's acceptance.
  accepted(r: ItemRow): void // its review's pass is its accept
  // factory/gate.ts: what goes on the line (enqueue, intake, proposals, the gate's verdicts), a run's ticket read, its
  // class.
  readTicket(project: ProjectId, k: string): Promise<TicketView> // refused: no ticket of the mapped tracker here
  fresh(r: ItemRow): Promise<boolean>
  file(r: ItemRow): Promise<void>
  raiseClass(r: ItemRow): void
  cycleOf(project: ProjectId, key: string, ks: string[]): void
  intakePoll(project: ProjectId, status: string): Promise<void>
  recheck(r: ItemRow): Promise<void>
  putOff(r: ItemRow, why: FactoryWhy): void
  sync(r: ItemRow, read: Deps['ticketOf']): Promise<void>
  fpKey(project: ProjectId): string
  putMade(project: ProjectId, from: string, prompt: string, by: string): string
  // factory/writes.ts: a line chat's tracker writes, the write batch's go and its apply.
  applyBatch(r: ItemRow): Promise<void>
  goRows(r: ItemRow, picked: number[] | undefined): Promise<void>
  // factory/foreman.ts: whether its dollars of the day are used, with more, at a share of them.
  spent(project: ProjectId, more?: number, share?: number): boolean
  // One call of the foreman's model, on its dollars of the day (share of them). null: no model, none left, no answer.
  askModel(
    project: ProjectId,
    title: string,
    system: string,
    text: string,
    share?: number,
  ): Promise<{ text: string; usd: number } | null>
  // Redacts, with the secrets of the runs' own chats: a value rotated since they started is still one to them.
  cleaner(...rs: (ItemRow | RunRow | null)[]): <T>(v: T) => T
  // The human's words at a choice, for the foreman's memory; about: what they answer.
  keepWords(r: ItemRow, about: string, words: string): Promise<void>
  // factory/journal.ts: the journal, the week cap's count.
  weekSpent(project: ProjectId): number
  modelEnv(project: ProjectId, title: string): ReturnType<typeof gateEnv>
  // factory/release.ts: the PR, its ticket's status, held windows, escape, the poll.
  pr(r: ItemRow, v?: FactoryVerdict, unmet?: { what: string; tell: boolean }): Promise<void>
  owed(r: ItemRow): Promise<void>
  ticket(r: ItemRow, state: 'started' | 'done'): void
  status(project: ProjectId, key: string): void
  headOf(dir: string, o: string, heads: Map<string, Promise<string>>, env: Record<string, string>): Promise<string>
  forge(project: ProjectId, dir: string, env: Record<string, string>): { f: ForgePort; cx: ForgeCx }
  fetchOf(
    dir: string,
    o: string,
    fetched: Fetched,
    env: Record<string, string>,
  ): Promise<{ code: number | null; stderr: string }>
  prPoll(): void
  // factory/cut.ts: [factory.release]'s cut and its sign-off.
  cut(project: ProjectId, rel: FactoryRelease, heads: Map<string, Promise<string>>, fetched: Fetched): Promise<unknown>
  signoffOf(project: ProjectId): string | false | undefined // the candidate that waits for the human's sign-off (R5)
  // factory/merge.ts: [factory.merge]'s facts on a pr item, the merge queue and the merge.
  mergeStep(r: ItemRow, m: FactoryMerge, v: ForgePr, dir: string, fetched: Fetched, head?: string): Promise<void>
  setWait(r: ItemRow, wait: FactoryWhy | null, head?: string): void
  mergeQueue(): Partial<Record<ProjectId, string[]>>
  mergeHeads(): Partial<Record<ProjectId, string>> // whose turn it is to merge, read once a poll
  // factory/similar.ts: the search of past tasks.
  similarOf(r: Pick<ItemRow, 'project' | 'key' | 'prompt'>): string
  indexEnd(r: ItemRow | RunRow, to: string, reason: string | null): void
  // factory/causes.ts: why reviews fail, and the change proposed against a repeated cause.
  causeOf(
    r: ItemRow | RunRow,
    what: string,
    facts: { failed: Failed[]; notes: string },
    stat: { dir?: string; args: string[] } | null,
  ): Promise<void>
  causeView(c: CauseRow): FactoryCause
  // factory/offers.ts: what the foreman proposes by itself.
  offersOpen(project: ProjectId | undefined): FactoryOffer[]
  offersLook(): Promise<void>
  goFirst(project: ProjectId, key: string, reason?: string): boolean
  // factory/ladder.ts: what the line does by itself with a parked item.
  climb(r: ItemRow): void
  climbing(r: ItemRow): boolean
  // factory/foreman.ts: its model on a builder's question.
  foreman(r: ItemRow): void
  factFails(project: ProjectId): FactFail[] // factory/scripts.ts, for the project's settings
  // factory/metrics.ts: what the line shows (list, metrics) and the router.
  routeOf(project: ProjectId): FactoryRoute
}

// track: moves the ticket, through the trackers (trackers/trackers.ts move); null when nothing was sent. fileTicket: creates one
// (trackers/trackers.ts create), null when the repo has no tracker here. tell: comments on it (trackers/trackers.ts comment), as track;
// comment: the one to edit, the result's id the one made or edited. ticketOf: a blocker's ticket off the line (trackers/trackers.ts
// get), null when no mapped tracker has it here. released: sets its release version (trackers/trackers.ts release), as track.
// writeOf: a line chat's tracker write (trackers/trackers.ts write), as track. probe: whether an out provider's agent (with the
// project's env) is back, else till when its usage says; no model call (server/server.ts).
// What a bot put on the line went on to a place. from: the one before. alone: hostd merged it with nobody's accept. taken: takenRow of its.
export type BotItem = {
  item: FactoryItem & { bot: HelperId }
  from: Place
  to: Place
  alone: boolean
  taken: number[]
}
type FactoryArgs = Pick<
  Deps,
  | 'db'
  | 'sessions'
  | 'settings'
  | 'memory'
  | 'helpers'
  | 'answered'
  | 'track'
  | 'fileTicket'
  | 'tell'
  | 'ticketOf'
  | 'released'
  | 'listOf'
  | 'writeOf'
  | 'probe'
  | 'member'
> & {
  botItem: (e: BotItem) => void
  held?: boolean // host.shutdown's hold: every line halts before its first step
}
export function createFactory({
  db,
  sessions,
  settings,
  memory,
  helpers: advisers,
  answered,
  track,
  fileTicket,
  tell,
  ticketOf,
  released,
  listOf,
  writeOf,
  probe,
  member,
  botItem,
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
        : null
  })
  // doc's, never a later row; redacted again with today's secrets (a value stored before it was one).
  const resultOf = (r: ItemRow): string | null => (r.doc ? settings.redactStored(store.resultText(r.doc)) : null)
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const machine = createMachine({ store, settings, raw, moveItem, stepsIn: (r) => stepsIn(r) }, mods),
    { logHere, hold } = machine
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
  // From the gated layers each time, none from a broken trusted file.
  const effectiveOr = <T>(project: ProjectId, f: (s: ReturnType<Settings['effective']>) => T, none: T): T => {
    try {
      return f(settings.effective(project))
    } catch {
      return none
    }
  }
  // A project file edited since trust (an agent raising its limits) drops them, from the next pass on. No steps
  // of a line with an error: none decides by half of what the human wrote, and an item that runs has its own.
  const config = perPass((project): FactoryConfig | null =>
    effectiveOr(
      project,
      (s) => {
        const { steps, ...f } = { ...DEFAULTS, ...s.factory },
          line = !ownLine(project).error && steps && { steps }
        return s.factory ? lineConfig({ ...f, ...line }, s.tasks) : null
      },
      null,
    ),
  )
  const ownLine = perPass((project): OwnLine => effectiveOr(project, (s) => lineOf(s), { line: LINE }))
  // A stored line may hold a step that this build does not have (plan): it is left out.
  const stepsIn = (r: Pick<ItemRow, 'project' | 'line'>): readonly StepRow[] =>
    r.line ? (JSON.parse(r.line) as StepRow[]).filter((s) => isStep(s.id)) : (ownLine(r.project).line ?? LINE)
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
  // The line's message to a reviewer, and a note to a builder that no move causes (a builder's own messages: factory/stage/build.ts
  // deliver), through the board (sessions/board.ts boardFactory): dropped if the item moved since r (a stop,
  // a park), also while sessions.send prepared it (a trust restart, say); the chat may be idle all along, so a stop
  // interrupts nothing.
  const send = (r: ItemRow, session: SessionId, text: string, note: FactoryNote) =>
    sessions.boardFactory({
      to: session,
      text,
      note,
      ticket: r.key,
      still: () => !!machine.current(r),
    }) // a factory post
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
  const bindings = createBindings({ db, store, sessions, get, ownedChat })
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
    bindings.unbind(r)
    hold(r, because('chatRemoved', {}))
  }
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
    memory,
    helpers: advisers,
    sessions,
    answered,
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
    switches,
    flip,
    halted,
    config,
    lineOf: ownLine,
    stepsIn,
    judgesOf,
    kindsOf,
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
  const shown = createShown(deps, mods)
  const { api: chats, ...ch } = createChats(deps, mods)
  const st = createSeats(deps, mods)
  const { api: human, acts: humanActs, ...hu } = createHuman(deps, mods)
  const out = createOutage(deps, mods)
  const { api: answers, acts: answerActs, ...an } = createAnswers(deps, mods)
  const { api: gate, acts: gateActs, ...g } = createGate(deps, mods)
  const { api: line } = createLine(deps, mods)
  const { api: writes, mine, ...wr } = createWrites(deps, mods)
  const { api: journal, ...jn } = createJournal(deps)
  const { api: release, acts: releaseActs, ...rl } = createRelease(deps, mods)
  const { api: cut, acts: cutActs, ...ct } = createCut(deps, mods)
  const mg = createMerge(deps, mods)
  const ls = createSimilar(deps)
  const { api: causes, ...cs } = createCauses(deps, mods)
  const { api: offers, ...of } = createOffers(deps, mods)
  const { api: lineTalk, lineAsk } = createLineTalk(deps, mods)
  const { api: metrics, ...m } = createMetrics(deps, mods)
  const { api: foreman, ...fm } = createForeman(deps, mods)
  const { api: ladder, ...ld } = createLadder(deps, mods)
  const { api: did, ...dd } = createDid(deps, mods)
  const acts = createActs(deps, mods, {
    ...humanActs,
    ...stepActs,
    ...answerActs,
    ...gateActs,
    ...releaseActs,
    ...cutActs,
  })
  const helpers: Omit<Ctx, keyof Deps> = {
    ...en,
    ...bu,
    ...ck,
    ...sr,
    ...rv,
    ...shown,
    ...ch,
    ...st,
    ...hu,
    ...out,
    ...an,
    ...g,
    ...wr,
    ...jn,
    ...rl,
    ...ct,
    ...mg,
    ...ls,
    ...cs,
    ...of,
    ...m,
    ...fm,
    ...ld,
    ...dd,
    act: acts.act,
  }
  const cx: Ctx = Object.assign(deps, helpers)
  // The machine's listeners that the root owns: the ticket's status after a logged move; the chat rows
  // (sessions.onItem below) after a write of what they show; the board wakes that boardHold above held.
  const CHAT_COLS = ['hold', 'asking', 'dispute', 'ask', 'watch', 'signed', 'merge_why']
  machine.on('log', (r) => cx.status(r.project, r.key))
  machine.on('patch', (r, f) => {
    // its builder chat's row carries the open question and whether the item waits for the human (sessions.onItem):
    // sent again, after the caller's transaction (a chat its binding leaves: factory/bindings.ts)
    if (CHAT_COLS.some((c) => c in f)) bindings.shown(r)
  })
  machine.on('move', (r, now, to) => {
    const { bot } = r,
      from = placeOf(now)
    if (bot)
      queueMicrotask(() =>
        botItem({
          item: { ...cx.lightView(must(r.project, r.key)), bot },
          from,
          to,
          alone: store.mergedAlone(r),
          // where no rule merges a small change, there is no right to ask for
          taken: takenRow(
            store.signedOf(bot).filter((x) => mayAlone('small', config(x.project)?.merge?.alone ?? 'none')),
          ),
        }),
      )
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

  life.every(limits.offersTickMs, () => void cx.offersLook(), { unref: true, name: 'timer factory proposals' })

  // A builder chat: its working item's open question, and whether the item it builds waits for the human (needOf), in
  // any state.
  sessions.onLimit(chats.limitCanResume)
  sessions.onItem((id) => {
    const at = bindings.bindingOf(id),
      i = at?.b.role === 'builder' && at.r ? cx.lightView(at.r) : null,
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
    ...chats,
    ...human,
    ...acts,
    ...answers,
    ...gate,
    ...line,
    ...writes,
    ...journal,
    ...release,
    ...cut,
    ...causes,
    ...offers,
    ...lineTalk,
    lineAsk,
    ...foreman,
    ...ladder,
    ...did,
    ...metrics,
    // The factory tables' own writes so far (factory/store/store.ts rev): server/server.ts factorySeen's gate.
    rev: store.rev,
    stop() {
      cx.down = true
      life.stop()
    },
  }
}
