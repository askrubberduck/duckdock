import type { Changes, SQLQueryBindings } from 'bun:sqlite'

// The factory line (protocol.ts factory.*): a human enqueues a ticket by key (or its tracker status brings it in,
// [factory.intake]), each source's checked by the same facts at the gate; hostd reads it and runs it in its own worktree
// chat and judges the chat's claim of done by artifacts (commits ahead, a clean tree), never by what the agent says.
// Only this file moves an item; its agent tools, the inspector's factory_verdict, the builder's factory_propose and
// factory_ask, and a role's factory_answer, are checked like any input. A proposal waits in the gate (proposed) for the
// human's go, or the owner's rule's. A document kind's done is its builder's factory_result (stored, judged by the
// inspector, accepted by the human). A builder's question goes to a role's read-only chat or to the human; the
// builder waits, unjudged, for the answer as its next message; so it does for the human's verdict on a criterion it
// disputes (factory_dispute). A document's acceptor may be a role: the same read-only role chat, its verdict
// factory_accept_verdict. The project's product (a role, in one read-only chat of the project) decides first what
// waits for the human (a proposal no rule let go, a dispute, a question to the human): its factory_decide is journaled
// (factory_decisions) and takes effect through the human's own paths only once the watch (decide.ts) finds it in order.
// Its factory_revise of a decision in effect goes the same way, as heavy as the revise rule lets it; the watch decides
// alone only once admitted on the recorded set (factory_watch_evals), else it answers in shadow and the human confirms.
// Before the product, typed questions go to a decide model (fast decisions, decide.ts ask): the gate's J1–J5, a
// dispute's keep, a question's route; an answer counts only sure and admitted on that question, else it is shadow.
import { KEY } from '../params-schema.ts'
import {
  canMove,
  ENDS,
  factoryOf,
  FACTORY_DEFAULTS as DEFAULTS,
  FACTORY_KINDS,
  type AgentKind,
  type AgentUsage,
  type FactoryAcceptor,
  type FactoryAdmission,
  type FactoryDecision,
  type FactoryItem,
  type FactoryLesson,
  type FactoryRole,
  type FactoryKindSettings,
  type FactoryRoute,
  type FactorySettings,
  type FactoryState,
  type FactorySubject,
  type FactoryVerdict,
  type FactoryWriteOp,
  type Params,
  type Result,
  type Session,
  type SessionEvent,
  type TicketDraft,
  type TrackerArgs,
} from '../protocol.ts'
import type { TicketList, TicketView } from '../tickets.ts'
import type { Db, FactorySwitches } from './db.ts'
import { createGate } from './factory-gate.ts'
import { createLessons } from './factory-lessons.ts'
import { createLine } from './factory-line.ts'
import { createMetrics } from './factory-metrics.ts'
import { kindIn, overOf, type FactoryConfig, type Kinds } from './factory-policy.ts'
import { createProduct } from './factory-product.ts'
import { createRelease } from './factory-release.ts'
import { createRoles, type Side } from './factory-roles.ts'
import {
  askingOf,
  createFactoryStore,
  viewStates,
  type DecisionRow,
  type ItemRow,
  type LessonRow,
  type RunRow,
} from './factory-store.ts'
import { limits } from './limits.ts'
import type { Sessions } from './sessions.ts'
import type { Settings } from './settings.ts'
import type { Views } from './views.ts'

type Deps = {
  db: Db
  raw: Db['raw']
  store: ReturnType<typeof createFactoryStore>
  settings: Settings
  sessions: Sessions
  views: Views | null
  // createFactory's tracker callbacks; track, fileTicket, tell and released as the gate's mine wraps them.
  track: (project: string, key: string, state: 'started' | 'done') => Promise<unknown>
  fileTicket: (project: string, items: TicketDraft[]) => Promise<{ created: { key: string }[]; error?: string } | null>
  tell: (project: string, key: string, text: string, comment?: string) => Promise<{ id: string } | null | unknown>
  ticketOf: (project: string, key: string) => Promise<TicketView | null>
  released: (project: string, key: string, version: string) => Promise<unknown>
  listOf: (project: string) => Promise<TicketList | null>
  writeOf: (project: string, op: FactoryWriteOp, args: TrackerArgs) => Promise<unknown>
  probe: (agent: AgentKind, project: string) => Promise<Omit<AgentUsage, 'fetchedAt'>>
  down: boolean // hostd stopping: the db closes under work in flight
  // The item as stored, its one write (set) and its one state change (move), the log, and what every module reads.
  get(project: string, key: string): ItemRow | null
  must(project: string, key: string): ItemRow
  resultOf(r: ItemRow): string | null
  log(r: Pick<ItemRow, 'project' | 'key' | 'run'>, from: string | null, to: string, reason: string | null): void
  set(r: ItemRow, f: Record<string, SQLQueryBindings>): void
  move(r: ItemRow, to: FactoryState, reason: string | null, f?: Record<string, SQLQueryBindings>): void
  heldDaysOf(project: string): number
  switches(project: string): FactorySwitches
  flip(project: string, f: FactorySwitches): Changes
  halted(project: string): boolean
  paused(project: string): boolean
  config(project: string): FactoryConfig | null
  kindsOf(project: string, c?: FactoryConfig | null): Kinds
  kindOf(project: string, v: unknown, what?: string): { kind: string; done: 'commits' | 'document' }
  rolesOf(project: string): Record<string, FactoryRole>
  still(r: ItemRow, state: FactoryState): boolean
  park(r: ItemRow, reason: string): undefined
  gone(r: ItemRow): void
  gitEnv(h?: ReturnType<Settings['hostEnv']>): { GIT_TERMINAL_PROMPT: string }
  send(r: ItemRow, session: string, text: string): Promise<{}>
  ownedChat(
    id: string | null | undefined,
    ws: string | null,
    is: (o: ReturnType<Db['sessionOpts']>) => unknown,
  ): Session | null
  chat(r: ItemRow): Session | null
  inspectorOf(r: ItemRow): Session | null
  verdictOf(r: ItemRow, round?: number): FactoryVerdict | undefined
}
type DecideModel = { spec: string; admit: number; admitN: number; votes: number; pass: (q: string) => number }
type TurnEnd = Extract<SessionEvent, { type: 'turn_end' }>
// What the factory modules share: createFactory's arguments and the item's core (Deps), then each module's API to the
// others. Filled once, before any is called.
export type Ctx = Deps & {
  // factory-line.ts: the queue's tick, a run's start, its builder and inspector chats, settle, and the views.
  serial(r: Pick<ItemRow, 'project' | 'key'>, f: () => Promise<unknown>): Promise<void>
  tick(): void
  again(r: ItemRow): void
  view(r: ItemRow): FactoryItem
  bySession(id: string): ItemRow | null
  byChat(id: string): ItemRow | null
  builderOf(r: Pick<ItemRow, 'project' | 'kind'>, c: FactoryConfig): { agent: AgentKind; model?: string; why?: string }
  blocksOf(r: Pick<ItemRow, 'project' | 'key' | 'kind' | 'done' | 'prompt' | 'parent' | 'parent_title'>): {
    lessons: string
    instruction: string
    kind: string
    why: string
    similar: string
  }
  roundOf(r: ItemRow, c: FactoryConfig | null, st: Result<'workspace.status'>): Record<string, SQLQueryBindings>
  touched(
    r: ItemRow,
    base: string | null | undefined,
    sha: string | null | undefined,
    globs: string[],
  ): Promise<string | null>
  viewsAt(r: ItemRow, at: 'gate' | 'accept'): void
  gateViews(project: string, key: string, from: string | null, to: string): void
  dropDir(project: string, dir: string): Promise<void>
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
  answerBy(p: { project: string; key: string; text: unknown }, by: string): FactoryItem
  disputeBy(
    p: { project: string; key: string; verdict: unknown; note?: unknown },
    by: string,
    revise?: { criterion: string; text: string },
  ): FactoryItem
  // factory-gate.ts: what goes on the line (enqueue, intake, proposals, the gate's verdicts), a run's ticket read, its
  // class, and the line's tracker writes.
  gateBy(p: Params<'factory.gate'>, by: string, revising?: boolean): Promise<FactoryItem>
  fresh(r: ItemRow): Promise<boolean>
  file(r: ItemRow): Promise<void>
  fixClass(r: ItemRow, answer?: string): void
  raiseClass(r: ItemRow): void
  cycleOf(project: string, key: string, ks: string[]): void
  sameAs(project: string, prompt: string, but?: string): Pick<ItemRow, 'key' | 'prompt' | 'state'> | undefined
  intakePoll(project: string, status: string): Promise<void>
  recheck(r: ItemRow): Promise<void>
  mine<T>(project: string, keys: string[], f: () => Promise<T>): Promise<T>
  // factory-product.ts: the product's decisions and its journal, the watch on them, the decide model's fast answers.
  productOf(project: string): (NonNullable<FactoryConfig['product']> & { brief: string }) | null
  wants(project: string, subject: FactorySubject): boolean
  toProduct(r: ItemRow, subject: FactorySubject, at: number, matter: string, criterion?: string): void
  journal(
    r: ItemRow,
    subject: FactorySubject,
    verdict: string,
    note: string | null,
    matter: string,
    text?: string | null,
    criterion?: string,
  ): void
  weekSpent(project: string): number
  openOf(
    d: Pick<DecisionRow, 'project' | 'key' | 'run' | 'subject' | 'at'>
      & Partial<Pick<DecisionRow, 'revises' | 'verdict'>>,
  ): ItemRow | null
  decisionOf(d: DecisionRow): FactoryDecision
  byProduct(id: string): string | null
  onProductTurn(project: string, e: TurnEnd): void
  onProductSession(s: Session): void
  admissionOf(project: string): FactoryAdmission | null
  decideOf(project: string): DecideModel | null
  admitted(project: string, q: string, dc: DecideModel): boolean
  advise(r: ItemRow): void
  gateFast(r0: ItemRow): Promise<void>
  disputeFast(r0: ItemRow, at: number, criterion: string, matter: string): Promise<void>
  routeFast(r0: ItemRow, at: number, question: string): Promise<void>
  productTick(): void
  // factory-release.ts: the PR, its ticket's status, merge, held windows, escape, release and cut.
  pr(r: ItemRow, v?: FactoryVerdict): Promise<void>
  comment(r: ItemRow): Promise<void>
  ticket(r: ItemRow, state: 'started' | 'done'): void
  status(project: string, key: string): void
  decide(r: ItemRow | RunRow, to: 'kept' | 'escaped', reason: string | null): void
  headOf(dir: string, heads: Map<string, Promise<string>>, env: Record<string, string>): Promise<string>
  // factory-lessons.ts: lessons, and the search of past tasks.
  lessonsBlock(project: string): string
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
  routeOf(project: string): FactoryRoute
}

// track: moves the ticket, through the trackers (trackers.ts move); null when nothing was sent. fileTicket: creates one
// (trackers.ts create), null when the repo has no tracker here. tell: comments on it (trackers.ts comment), as track;
// comment: the one to edit, the result's id the one made or edited. ticketOf: a blocker's ticket off the line (trackers.ts
// get), null when no mapped tracker has it here. released: sets its release version (trackers.ts release), as track.
// writeOf: a line chat's tracker write (trackers.ts write), as track. probe: whether an out provider's agent (with the
// project's env) is back, else till when its usage says; no model call (server.ts).
export function createFactory(
  db: Db,
  sessions: Sessions,
  settings: Settings,
  track: (project: string, key: string, state: 'started' | 'done') => Promise<unknown>,
  fileTicket: (
    project: string,
    items: TicketDraft[],
  ) => Promise<{ created: { key: string }[]; error?: string } | null> = async () => null,
  tell: (
    project: string,
    key: string,
    text: string,
    comment?: string,
  ) => Promise<{ id: string } | null | unknown> = async () => null,
  ticketOf: (project: string, key: string) => Promise<TicketView | null> = async () => null,
  released: (project: string, key: string, version: string) => Promise<unknown> = async () => null,
  listOf: (project: string) => Promise<TicketList | null> = async () => null,
  views: Views | null = null,
  writeOf: (project: string, op: FactoryWriteOp, args: TrackerArgs) => Promise<unknown> = async () => null,
  probe: (agent: AgentKind, project: string) => Promise<Omit<AgentUsage, 'fetchedAt'>> = async () => ({
    windows: [],
    error: 'no probe',
  }),
) {
  const raw = db.raw
  const store = createFactoryStore(raw),
    { get, must } = store
  // doc's, never a later row; redacted again with today's secrets (a value stored before it was one).
  const resultOf = (r: ItemRow): string | null => (r.doc ? settings.redactStored(store.resultText(r.doc)) : null)
  // A move (from is not to) rewrites the ticket's status, once the move is stored (status).
  const log = (r: Pick<ItemRow, 'project' | 'key' | 'run'>, from: string | null, to: string, reason: string | null) => {
    store.log(r, from, to, reason)
    if (from !== to) setTimeout(() => (cx.status(r.project, r.key), cx.gateViews(r.project, r.key, from, to)))
  }
  // A pending question dies with its adapter, hostd starting: its wait ends now (metrics' human minutes).
  for (const r of store.withAsk()) log(r, r.state, r.state, 'question dropped (restart)')
  store.dropAsks()
  // A build hostd's stop cut short: failed, its button builds again.
  for (const r of store.building()) {
    const vs = viewStates(r.views).map((v) =>
      v.state === 'building' ? { ...v, state: 'failed' as const, log: 'hostd restarted during its build' } : v,
    )
    store.setViews(r.project, r.key, vs)
  }
  const set = (r: ItemRow, f: Record<string, SQLQueryBindings>) => {
    store.setItem(r, f)
    const was = r.session
    Object.assign(r, f)
    // its builder chat's row carries the open question (sessions.onAsking): sent again, after the caller's transaction;
    // a chat it leaves too, its question gone from it
    if ('asking' in f || 'answer' in f || 'session' in f)
      queueMicrotask(() => new Set([was, r.session]).forEach((id) => id && sessions.touch(id)))
  }
  const move = (r: ItemRow, to: FactoryState, reason: string | null, f: Record<string, SQLQueryBindings> = {}) => {
    const now = must(r.project, r.key)
    r.state = now.state // as stored: a turn_end may have parked it while r's holder awaited
    if (!canMove(r.state, to)) throw new Error(`factory item ${r.key} cannot go from ${r.state} to ${to}`)
    // Only a working item asks: its question's wait (human minutes) ends with the move, the human's turn now the item's.
    if (now.ask) log(r, r.state, r.state, `question dropped (${to})`)
    if (now.asking) log(r, r.state, r.state, `ask closed (${to})`) // its answer, if one comes, moves nothing
    if (now.dispute) log(r, r.state, r.state, `dispute closed (${to})`) // a drop already made stands
    log(r, r.state, to, reason)
    if (ENDS.includes(to)) cx.indexEnd(r, to, reason)
    set(r, {
      ...f,
      state: to,
      reason,
      ...(now.ask && { ask: null }),
      ...(now.asking && { asking: null, answer: null, role_sent: 0, role_turns: 0 }),
      ...(now.dispute && { dispute: null }),
    })
  }
  const heldDaysOf = (project: string) => config(project)?.heldDays ?? DEFAULTS.heldDays
  // The project's switches (db.ts FactorySwitches).
  const switches = (project: string) => db.settings(`factory:${project}`)
  const flip = (project: string, f: FactorySwitches) =>
    db.setSettings(`factory:${project}`, { ...switches(project), ...f })
  const halted = (project: string) => !!switches(project).halted
  const paused = (project: string) => !!switches(project).paused
  // From the gated layers each time: a project file edited since trust (an agent raising its limits) drops them.
  const config = (project: string): (typeof DEFAULTS & FactorySettings) | null => {
    try {
      const f = settings.effective(project).factory
      return f ? factoryOf({ ...DEFAULTS, ...f }) : null
    } catch {
      return null // a broken trusted file
    }
  }
  // The project's kinds: the built-in ones (their done fixed) with the owner's additions, and the owner's own.
  const kindsOf = (
    project: string,
    c = config(project),
  ): Record<string, FactoryKindSettings & { done: 'commits' | 'document' }> => ({
    ...Object.fromEntries(FACTORY_KINDS.map((k) => [k, { done: k === 'code' ? 'commits' : 'document' }])),
    ...Object.fromEntries(
      Object.entries(c?.kinds ?? {}).map(([k, v]) => [
        k,
        {
          ...v,
          done: (FACTORY_KINDS as readonly string[]).includes(k) ? (k === 'code' ? 'commits' : 'document') : v.done!,
        },
      ]),
    ),
  })
  const kindOf = (project: string, v: unknown, what = 'kind') => kindIn(kindsOf(project), v, what)
  // After an await, before the act that follows it: the item as step would judge it now. Moved or halted: no act (a
  // later step sees it); over a limit: parked. An act already under way is not called back (protocol.ts factory.halt).
  const still = (r: ItemRow, state: FactoryState) => {
    const now = must(r.project, r.key)
    if (now.state !== state || halted(r.project)) return false
    const over = overOf(now, config(r.project))
    return over ? (park(r, over), false) : true
  }
  const park = (r: ItemRow, reason: string) =>
    void (canMove(must(r.project, r.key).state, 'waiting-human') && move(r, 'waiting-human', reason))
  const gitEnv = (h = settings.hostEnv()) => ({ ...h.env, GIT_TERMINAL_PROMPT: '0' })
  // Every send of the line: dropped if the item moved (a stop, a park) while sessions.send prepared it (a trust
  // restart, say); the chat may be idle all along, so a stop interrupts nothing.
  const moved = (r: ItemRow) => store.lastMove(r)
  const send = (r: ItemRow, session: string, text: string) => {
    const m = moved(r)
    return sessions.send({ session, text }, undefined, () => moved(r) === m)
  }
  // A chat of the line by id, only while it is in that workspace with that mark (is): a removed chat's id can come back
  // as another chat.
  const ownedChat = (
    id: string | null | undefined,
    ws: string | null,
    is: (o: ReturnType<Db['sessionOpts']>) => unknown,
  ) => {
    const s = id ? db.get(id) : null
    return s && s.workspace.id === ws && is(db.sessionOpts(s.id)) ? s : null
  }
  // The item's chat, only while it is the one the line started.
  const chat = (r: ItemRow) => ownedChat(r.session, r.workspace, (o) => o.factory)
  const inspectorOf = (r: ItemRow) => ownedChat(r.inspector, r.workspace, (o) => o.inspector)
  const verdictOf = (r: ItemRow, round?: number): FactoryVerdict | undefined => {
    const v = store.verdict(r, round)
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
    park(r, 'its chat was removed')
  }
  // From the gated layers each time, as config.
  const rolesOf = (project: string): Record<string, FactoryRole> => {
    try {
      return settings.effective(project).roles ?? {}
    } catch {
      return {}
    }
  }
  {
    const [t0, f0, c0, r0] = [track, fileTicket, tell, released]
    track = (project, key, state) => cx.mine(project, [key], () => t0(project, key, state))
    tell = (project, key, text, comment) => cx.mine(project, [key], () => c0(project, key, text, comment))
    released = (project, key, version) => cx.mine(project, [key], () => r0(project, key, version))
    fileTicket = (project, items) =>
      cx.mine(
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
    config,
    kindsOf,
    kindOf,
    rolesOf,
    still,
    park,
    gone,
    gitEnv,
    send,
    ownedChat,
    chat,
    inspectorOf,
    verdictOf,
  } satisfies Deps
  const cx = deps as Ctx // the module helpers are set below (checked there), before any is called
  const { api: line, judgeNow, ...l } = createLine(cx)
  const { api: roles, ...o } = createRoles(cx)
  const { api: gate, ...g } = createGate(cx)
  const { api: product, ...pd } = createProduct(cx)
  const { api: release, prPoll, ...rl } = createRelease(cx)
  const { api: lessons, ...ls } = createLessons(cx)
  const { api: metrics, ...m } = createMetrics(cx)
  const helpers: Omit<Ctx, keyof Deps> = { ...l, ...o, ...g, ...pd, ...rl, ...ls, ...m }
  Object.assign(cx, helpers)

  // Rows from before spent and held_until (spent never falls below cost_usd once kept). ponytail: runs on every start;
  // drop once no host has such rows.
  store.fixSpent()
  for (const r of store.mergedUnheld())
    store.setHeld(r.project, r.key, r.updated_at + heldDaysOf(r.project) * 86_400_000, heldDaysOf(r.project))
  // Rows from before held_days: a merged one's from its window. ponytail: drop once no host has such rows.
  store.fixHeldDays()
  const prTimer = setInterval(prPoll, limits.prPollMs)
  prTimer.unref()
  setTimeout(prPoll) // a restart: no wait of a whole interval

  // A restart left working chats idle (sessions marks them so): judged as they are. Inspections: tick's step.
  for (const r of store.workingChats()) void cx.serial(r, () => judgeNow(r))
  const timer = setInterval(cx.tick, 2000)
  timer.unref()
  setTimeout(cx.tick)

  sessions.onAsking((id) => {
    const r = cx.bySession(id),
      q = askingOf(r?.asking)
    return q
      ? {
          ...q,
          question: settings.redactStored(q.question),
          ...(q.options && { options: settings.redactStored(q.options) }),
          project: r!.project,
          key: r!.key,
          ...(r!.answer != null && { answered: true }),
        }
      : undefined
  })
  return {
    ...line,
    ...roles,
    ...gate,
    ...product,
    ...release,
    ...lessons,
    ...metrics,
    stop() {
      cx.down = true
      clearInterval(timer)
      clearInterval(prTimer)
    },
  }
}
