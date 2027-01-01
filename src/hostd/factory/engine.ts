// The scheduler: the tick over the items, the item lock (serial), admission to a wip place, and the step that hands
// an item to its stage (factory/stage/review.ts). Each stage reads its facts, asks its decide in
// factory/steps.ts, and applies it through the machine. A run's start and its builder's judgment are
// factory/stage/build.ts's, the project's check factory/stage/check.ts's.
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import {
  because,
  midTurn,
  settled,
  nameOf,
  type FactoryVerdict,
  type ProjectId,
  type Session,
  type SessionId,
  placeOf,
  baseOf,
  isOwn,
  standsFast,
  isJudging,
  readsSteps,
  isOffLine,
  hasPr,
  needsTree,
} from '../../protocol.ts'
import type { Ctx, Deps } from './factory.ts'
import { limitsOf, overOf, overWeek, seatsOf } from './policy/line.ts'
import { serialHolds } from './policy/merge.ts'
import { buildersIn, holds, nextStart, picks, type FactoryConfig } from './policy/policy.ts'
import { tickOf } from './steps.ts'
import { isDoc } from './store/rows.ts'
import { said, whyOf, type ItemRow } from './store/store.ts'

export function createEngine(cx: Deps, mods: () => Ctx) {
  const { advance, bindings, chat, config, db, get, halted, hold, leads, patch, sessions, stepsIn, store, walks } = cx
  // The item's chats mid-turn (builder, its seat's reviewer): what a stop interrupts.
  const midChats = (r: ItemRow) =>
    store
      .chatsOf(r)
      .filter((b) => b.role !== 'reviewer' || b.seat === r.seat)
      .map((b) => bindings.chatOf(r, b.role, b.seat))
      .filter((s): s is Session => !!s && midTurn(s.status))
  // One judgment or start per item at a time; a trigger meanwhile is dropped (the next turn_end judges again).
  const busy = new Set<string>()
  const serial = async (r: Pick<ItemRow, 'project' | 'key'>, f: () => Promise<unknown>) => {
    const k = `${r.project}\n${r.key}`
    if (busy.has(k) || cx.down) return
    busy.add(k)
    try {
      await f()
    } catch (e) {
      if (cx.down) return
      const now = get(r.project, r.key)
      // A wait set meanwhile (a send whose agent failed to start at the provider, outage): the wait stands.
      if (now && !hasPr(placeOf(now)) && !isOffLine(placeOf(now)) && !(now.wait_until! > Date.now()))
        hold(now, because('factory', { text: String((e as Error)?.message ?? e) }))
    } finally {
      busy.delete(k)
    }
  }
  // The line's cycle on an item at a step that it works itself (tick, each turn_end and a halt's end call it). It reads
  // the item as stored now; a step with no outcome yet goes to the executor of its type, one with an outcome to where
  // that leads (advance). A build starts and is judged by its builder's turns (start, judgeNow); a PR, a merge and a
  // window follow the forge (prPoll). Every act after an await is preceded by apply(). What changed meanwhile is the next
  // call's to see.
  async function step(was: ItemRow): Promise<void> {
    const r = get(was.project, was.key)
    if (!r) return
    const at = stepsIn(r).find((s) => s.id === placeOf(r))
    const own = !!at && isOwn(at.id),
      fast = own && standsFast(at.id)
    if (!at || (!own && !isJudging(at.id))) return
    const c = config(r.project)
    const over = fast ? null : overOf(r, c)
    if (over) return hold(r, over)
    // its commands and its review wait for the halt to end, its step's time with them
    if (halted(r.project)) return void (own && store.setStepAt(r, Date.now()))
    if (fast || (own && baseOf(at.id) === 'build')) return mods().runStep(r, at)
    const seats = seatsNow(r, c!),
      due = walks(r, 'check') && r.check_out === null // the project's check, once a round
    // built, its round not open yet
    if (r.criteria === null) {
      if (seats) return mods().openRound(r, c!)
      if (!maybeReviewed(r) && !(await mods().unreviewed(r, c!, due))) return
    }
    if (own) return mods().runStep(r, at)
    const go = (outcome: string) => (advance(r, outcome, whyOf(r.why)) ? step(r) : undefined)
    if (due) return at.id === 'check' ? mods().check(r, c!.check!) : go('unchecked')
    if (at.id === 'review' && r.criteria !== null) return mods().reviewStep(r, c!)
    // passed, or its check or its reviewers gone from the settings meanwhile
    return onward(r)
  }
  // Its step passed: to the next one, its PR made on the way there.
  async function onward(r: ItemRow, v?: FactoryVerdict, outcome = 'pass'): Promise<void> {
    const to = leads(r, outcome, r.step ?? 'build')
    if ((to === 'pr' || to === 'accept') && r.criteria === null && maybeReviewed(r)) {
      const c = config(r.project)
      if (!c || !(await mods().unreviewed(r, c, false))) return // its review passed over after all
    }
    if (to === 'pr') return mods().pr(r, v)
    // A document that its review passed is accepted by that, unless the project's line puts a question of its own there;
    // any other waits for the human's word (the act choose), holding no wip place. Nothing is pushed.
    if (to === 'accept') {
      const passed = v?.pass || (walks(r, 'review') && !!cx.verdictOf(r)?.pass),
        asks = stepsIn(r).find((s) => s.id === 'accept')?.question
      return void (advance(r, outcome, null) && passed && !asks && mods().accepted(r))
    }
    if (advance(r, outcome, whyOf(r.why))) again(r) // in the item's lock: an act (skip) comes here without it
  }
  // Its review still ahead, for the outcomes of the project's steps to say: no claim of an unreviewed item yet.
  const maybeReviewed = (r: ItemRow) => {
    const line = stepsIn(r),
      n = line.findIndex((s) => s.id === 'review')
    return (
      readsSteps(line[n]?.only) && !line[n]!.off && line.findIndex((s) => s.id === r.step) < n && !walks(r, 'review')
    )
  }
  // The reviewers its round takes: none where its line has no review.
  const seatsNow = (r: ItemRow, c: FactoryConfig) => (walks(r, 'review') ? seatsOf(r, c) : 0)
  // Past its step's minutes: the human's, its chats stopped. A wait (the human's, a provider's) and a halt stop the
  // clock: it starts again after them. The check has its minutes as its run's limit.
  const late = (r: ItemRow) => {
    const at = stepsIn(r).find((s) => s.id === placeOf(r)),
      minutes = at?.minutes
    if (!at || !minutes || at.type === 'run') return false // a command's: its own limit
    const now = Date.now()
    if (!r.step_at || halted(r.project) || mods().lightView(r).waits.length) return (store.setStepAt(r, now), false)
    if (now - r.step_at < minutes * Duration.Minute) return false
    const chats = midChats(r)
    hold(r, because('late', { step: nameOf(at.id), n: minutes }))
    for (const s of chats) void sessions.interrupt({ session: s.id }).catch(() => {})
    return true
  }
  // Once this call has let go of the item.
  const soon = (r: ItemRow, f: () => Promise<unknown>) => void setTimeout(() => void serial(r, f))
  const again = (r: ItemRow) => soon(r, () => step(r))
  // Whether the builder the item would start on is (maybe) out: start asks again for sure.
  const waitsOut = (r: ItemRow, c: FactoryConfig) => {
    const out = new Set(buildersIn(c).filter((a) => mods().outNow(a, r.project)))
    const b = mods().author(r, 'picked', c, out)
    return !!b && mods().outNow(b.agent, r.project)
  }
  // A working item whose builder chat the line owes an act: gone, or idle with a turn no trigger judged (a lost one,
  // R1; a restart's) or with no brief yet (a restart before its send). judgeNow acts once: its judged mark (I4).
  const owed = (r: ItemRow, now: number) => {
    const s = chat(r)
    if (!s) return true
    if (s.status !== 'idle' || mods().bgWaits(s.id, now)) return false
    const judged = bindings.of(r, 'builder')?.judged ?? 0,
      user = db.lastEvent(s.id, 'user')?.seq ?? 0
    return !user || bindings.lastTurn(s.id) > judged || user < judged // user < judged: a claim cut short
  }
  // An item at its build that nothing holds, nobody works on and the tick has no act for: no event is left to move it, so
  // it goes to the human. Its last message may still begin its turn.
  const lost = (r: ItemRow, now: number) => {
    const s = chat(r)
    return (
      placeOf(r) === 'build'
      && !!s
      && settled(s.status) // released: the human has it
      && !busy.has(`${r.project}\n${r.key}`)
      && !halted(r.project)
      && !mods().bgWaits(s.id, now)
      && now - (db.lastEvent(s.id, 'user')?.ts ?? 0) >= limits.factoryTurnMs
      && !mods().lightView(r).waits.length
    )
  }
  // Queued items start while the host (its factory.wip) and their project (wip) have room, the projects in turn (after:
  // the last to get a place); those judged step (after a halt, a restart).
  let after: ProjectId | null = null
  function tick() {
    if (cx.down) return
    mods().probeOuts()
    const items = store.toTick()
    for (const r of store.owingPr()) void serial(r, () => mods().owed(r))
    for (const r of store.pastPr()) {
      if (late(r)) continue
      mods().watch(r)
      void serial(r, () => step(r))
    }
    for (const r of store.toAdvise()) r.hold ? mods().climb(r) : mods().foreman(r)
    for (const r of items) {
      if (late(r)) continue
      mods().watch(r)
      // One now for both: a grace over between two reads of the clock is not owed yet and lost already.
      const now = Date.now(),
        act = tickOf(r, () => owed(r, now), now)
      if (act === 'step') void serial(r, () => step(r))
      else if (act === 'start') void mods().start(r)
      else if (act === 'judge') void serial(r, () => mods().judgeNow(r))
      else if (act === 'resume') void mods().resume(r)
      else if (act === 'file') void mods().file(r)
      else if (lost(r, now)) hold(r, because('stuck', {}))
    }
    const weekRoom = weekWaits(items)
    // after moves on with each pick, even one whose start bails (its provider out after all): the next project's turn.
    for (const r of picks(items, busy, canStart(), (p) => config(p)?.wip ?? 0, db.settings('host').factory?.wip, after))
      if (weekRoom(r)) ((after = r.project), void mods().start(r))
  }
  // Queued with no press of the human's, past the week's dollars for such work (weekUsd): it waits with why till they
  // free. What such work under way may still spend is taken already. The answer: whether r has room now, and takes it.
  function weekWaits(items: readonly (ItemRow & { session: SessionId | null })[]) {
    const spent = new Map<ProjectId, number>() // the limit of a task is its class's, so each is asked for itself
    const leftOf = (r: ItemRow) => {
      const c = config(r.project)
      return c ? Math.max(0, limitsOf(r, c).maxUsd - r.cost_usd) : 0
    }
    const works = (r: ItemRow & { session: SessionId | null }) => placeOf(r) !== 'hold' && holds(r, busy)
    const spentIn = (p: ProjectId) => {
      if (!spent.has(p))
        spent.set(
          p,
          items
            .filter((x) => x.project === p && works(x) && store.readyAlone(x))
            .reduce((n, x) => n + leftOf(x), mods().weekSpent(p)),
        )
      return spent.get(p)!
    }
    // The cap that leaves no room for r; null: room.
    const capOf = (r: ItemRow) => {
      const c = config(r.project)
      const over = c && overWeek({ cap: c.weekUsd, spent: () => spentIn(r.project), usd: limitsOf(r, c).maxUsd })
      return over === null || !c ? null : Number(c.weekUsd)
    }
    for (const r of items) {
      if (placeOf(r) !== 'queued' || r.blocked) continue
      const was = whyOf(r.why)?.code,
        retry = was === 'unreadable' && !(r.wait_until! > Date.now()) // its wait over, it may start
      const cap = was === undefined || was === 'week' || retry ? store.readyAlone(r) && capOf(r) : null
      if (typeof cap === 'number' && was !== 'week') patch(r, said(because('week', { usd: cap })))
      else if (typeof cap !== 'number' && was === 'week') patch(r, said(null))
    }
    return (r: ItemRow) => {
      if (!store.readyAlone(r)) return true
      if (capOf(r) !== null) return false // the next tick says why
      spent.set(r.project, spentIn(r.project) + leftOf(r))
      return true
    }
  }
  // A blocked one waits for prPoll's blocks, one whose ticket was unreadable for its wait: neither holds a place. One
  // whose builder's provider is (maybe) out holds none either: busy would count it; nor one of a halted project.
  // One canStart() judges a whole queue: the PRs and the halts are read once for it, not once an item.
  const canStart = () => {
    const outs = store.providersOut().length
    let pr: ItemRow[] | undefined
    const stops = new Map<ProjectId, boolean>()
    const stopped = (p: ProjectId) => stops.get(p) ?? (stops.set(p, halted(p)), stops.get(p)!)
    const inPr = (p: ProjectId) => (pr ??= store.inPr()).filter((x) => x.project === p).length
    return (r: ItemRow) => {
      const c = config(r.project)
      return (
        !r.file
        && !stopped(r.project)
        && !(r.wait_until! > Date.now())
        && whyOf(r.why)?.code !== 'week'
        && !!c
        && !!cx.lineOf(r.project).line // its settings make no line: the human sees why (settingsError)
        && !serialHolds(c.merge?.serial, isDoc(r), inPr(r.project))
        && !(outs && waitsOut(r, c))
      )
    }
  }
  // The item tick starts once a place frees (protocol.ts FactoryNext).
  const next = () => nextStart(store.toTick(), busy, canStart(), after)
  // The wip places held now, by project, as picks counts them.
  const held = () => {
    const n: Record<ProjectId, number> = {}
    for (const x of store.toTick()) if (holds(x, busy)) n[x.project] = (n[x.project] ?? 0) + 1
    return n
  }
  return {
    api: {
      holds: (session: SessionId) => db.sessionOpts(session).factory === true, // a chat the line started
      // A chat an item on the line works or reviews with: session.archive refuses it.
      onLine: (session: SessionId) => !!mods().byChat(session) || !!mods().byReviewer(session),
      named: (session: SessionId) => store.namesChat(session), // a chat whose events a prune keeps (server/server.ts)
      // A workspace an item still on the line works in: session.start never puts a user's chat there, and a remove of it
      // asks first.
      busy: (workspace: string) => store.inWorkspace(workspace).some((r) => !isOffLine(placeOf(r))),
      // One whose worktree the line still works in: an archive asks first.
      needsTree: (workspace: string) => store.inWorkspace(workspace).some((r) => needsTree(r.step ?? placeOf(r))),
    },
    midChats,
    tick,
    held,
    next,
    serial,
    step,
    onward,
    seatsNow,
    serving: (r: Pick<ItemRow, 'project' | 'key'>) => busy.has(`${r.project}\n${r.key}`),
    again,
    soon,
  }
}
