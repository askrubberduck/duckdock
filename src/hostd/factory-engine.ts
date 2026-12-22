import {
  because,
  midTurn,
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
  takesWip,
} from '../protocol.ts'
import { serialHolds } from './factory-policy-merge.ts'
import { overOf, seatsOf } from './factory-policy-rules.ts'
import { buildersIn, holds, isDoc, nextStart, picks, roomOf, type FactoryConfig } from './factory-policy.ts'
import { STEP_MIN, tickOf } from './factory-steps.ts'
import { whyOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { limits } from './limits.ts'

// The scheduler: the tick over the items, the item lock (serial), admission to a wip place, and the step that hands
// an item to its stage (factory-plan.ts, factory-stage-review.ts). Each stage reads its facts, asks its decide in
// factory-steps.ts, and applies it through the machine. A run's start and its builder's judgment are
// factory-stage-build.ts's, the project's check factory-stage-check.ts's.
export function createEngine(cx: Deps, mods: () => Ctx) {
  const { advance, bindings, chat, config, db, get, halted, hold, leads, sessions, stepsIn, store, walks } = cx
  // The item's chats mid-turn (builder, its seat's reviewer, planner, roles): what a stop interrupts.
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
    if (at && unjudged(r, at.id)) return
    if (at?.id === 'accept') return mods().roleStep(r) // its acceptor's answer: the role's own limits
    const own = !!at && isOwn(at.id),
      fast = own && standsFast(at.id)
    if (!at || (!own && !isJudging(at.id) && at.id !== 'plan')) return
    const c = config(r.project)
    const over = fast ? null : overOf(r, c)
    if (over) return hold(r, over)
    // its plan, its commands and its review wait for the halt to end, its step's time with them
    if (halted(r.project)) return void (own && store.setStepAt(r, Date.now()))
    if (fast || (own && baseOf(at.id) === 'plan')) return mods().runStep(r, at)
    if (at.id === 'plan') return mods().plan(r, c!)
    const seats = seatsNow(r, c!),
      due = walks(r, 'check') && r.check_out === null // the project's check, once a round
    // built, its round not open yet; an agent that commits works first: the round opens on its commit
    if (r.criteria === null && !at.write) {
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
  // A twin that no review judged, at a step after it: dropped. The review alone hands a twin's build on (raced), so a
  // twin never acts there.
  const unjudged = (r: ItemRow, to: string) => {
    const ids = stepsIn(r).map((s) => s.id as string)
    if (!r.race || ids.indexOf(to) <= ids.indexOf('review')) return false
    mods().lose(r, because('raceOff', { text: 'no review judges it' }))
    return true
  }
  // Its step passed: to the next one, its PR made or its document given to its acceptor on the way there.
  async function onward(r: ItemRow, v?: FactoryVerdict, outcome = 'pass'): Promise<void> {
    const to = leads(r, outcome, r.step ?? 'build')
    if (unjudged(r, to)) return
    const wrote = stepsIn(r).find((s) => s.id === r.step)?.write // its claim not judged since (step)
    if ((to === 'pr' || to === 'accept') && r.criteria === null && (wrote || maybeReviewed(r))) {
      const c = config(r.project)
      if (!c || !(await mods().unreviewed(r, c, false))) return // its review passed over after all
    }
    if (to === 'pr') return mods().pr(r, v)
    if (to === 'accept') return mods().deliver(r, outcome)
    if (advance(r, outcome, whyOf(r.why))) again(r) // in the item's lock: an act (skip, choose) comes here without it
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
  // clock: it starts again after them. A project's agent always has a limit. The check has its minutes as its run's limit.
  const late = (r: ItemRow) => {
    const at = stepsIn(r).find((s) => s.id === placeOf(r)),
      minutes = at?.minutes ?? (at?.type === 'agent' ? STEP_MIN : 0)
    if (!at || !minutes || at.type === 'run' || at.type === 'ask') return false // a command's and a question's: their own limits
    const now = Date.now(),
      s = mods().stepChat(r),
      waits =
        at.type === 'agent' ? r.wait_until! > now || (s && sessions.limitOf(s.id)) : mods().lightView(r).waits.length
    if (!r.step_at || halted(r.project) || waits) return (store.setStepAt(r, now), false)
    if (now - r.step_at < minutes * 60_000) return false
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
  const owed = (r: ItemRow) => {
    const s = chat(r)
    if (!s) return true
    if (s.status !== 'idle' || sessions.bgOf(s.id) || mods().bgWaits(s.id)) return false // its tasks' end judges it
    const judged = bindings.of(r, 'builder')?.judged ?? 0,
      user = db.lastEvent(s.id, 'user')?.seq ?? 0
    return !user || bindings.lastTurn(s.id) > judged || user < judged // user < judged: its answer never went
  }
  // An item before its PR that nothing holds and nobody works on, for STUCK ticks' time, goes to the human: no event is
  // left to move it. By the clock: a tick comes on events too. A provider out holds any item.
  const STUCK = 3
  let idle = new Map<string, { at: string; since: number }>()
  let ticked = 0
  const idles = (r: ItemRow) => {
    return (
      takesWip(placeOf(r))
      && !busy.has(`${r.project}\n${r.key}`)
      && !(r.race && busy.has(`${r.project}\n${r.race}`)) // a twin that passed waits for its item's own act (raced)
      && !halted(r.project)
      && !r.poll_at // its step's command runs again later
      && !store.providersOut().length
      && !mods().midChats(r).length
      && !store.chatsOf(r).some((b) => bindings.chatOf(r, b.role, b.seat)?.status === 'released') // the human has it
      && ![chat(r), mods().stepChat(r)].some((s) => s && (sessions.bgOf(s.id) || mods().bgWaits(s.id)))
      && !mods().lightView(r).waits.length
    )
  }
  // Whether it gave one to the human: the rows read before it are stale then.
  const unstick = (items: ItemRow[]) => {
    let held = false
    const now = Date.now(),
      was = now - ticked < STUCK * limits.factoryTickMs ? idle : new Map<string, { at: string; since: number }>() // the host slept
    ticked = now
    idle = new Map()
    for (const r of items) {
      if (!idles(r)) continue
      const k = `${r.project}\n${r.key}`,
        at = `${r.ver} ${r.updated_at}`,
        x = was.get(k),
        since = x?.at === at ? x.since : now
      if (now - since < STUCK * limits.factoryTickMs) idle.set(k, { at, since })
      else ((held = true), hold(r, because('stuck', {})))
    }
    return held
  }
  // Queued items start while the host (its factory.wip) and their project (wip) have room, the projects in turn (after:
  // the last to get a place); those judged step (after a halt, a restart).
  let after: ProjectId | null = null
  function tick() {
    if (cx.down) return
    mods().probeOuts()
    let items = store.toTick()
    if (unstick(items)) items = store.toTick()
    for (const r of store.owingComment()) void serial(r, () => mods().comment(r))
    for (const r of store.roleAccepts()) void serial(r, () => step(r)) // a role accepts: no wip place
    for (const r of store.pastPr()) {
      if (late(r)) continue
      mods().watch(r)
      void serial(r, () => step(r))
    }
    for (const x of db.projects()) mods().decideTick(x.id)
    for (const r of store.toAdvise()) mods().foreman(r)
    for (const r of items) {
      if (r.race && mods().raceTick(r)) continue
      if (late(r)) continue
      mods().watch(r)
      const act = tickOf(r, () => owed(r), Date.now())
      if (act === 'step') void serial(r, () => step(r))
      else if (act === 'start') void mods().start(r)
      else if (act === 'judge') void serial(r, () => mods().judgeNow(r))
      else if (act === 'role') void serial(r, () => mods().roleStep(r))
      else if (act === 'resume') void mods().resume(r)
      else if (act === 'file') void mods().file(r)
    }
    // after moves on with each pick, even one whose start bails (its provider out after all): the next project's turn.
    for (const r of picks(items, busy, canStart(), (p) => config(p)?.wip ?? 0, db.settings('host').factory?.wip, after))
      ((after = r.project), void mods().start(r))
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
        && !!c
        && !!cx.lineOf(r.project).line // its settings make no line: the human sees why (settingsError)
        && !serialHolds(c.merge?.serial, isDoc(r), inPr(r.project))
        && !(outs && waitsOut(r, c))
      )
    }
  }
  // The item tick starts once a place frees (protocol.ts FactoryNext).
  const next = () => nextStart(store.toTick(), busy, canStart(), after)
  // The wip places left now, as picks counts them (roomOf).
  const wipLeft = () => roomOf(store.toTick(), busy, (p) => config(p)?.wip ?? 0, db.settings('host').factory?.wip)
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
      onLine: (session: SessionId) =>
        !!mods().byChat(session)
        || !!mods().byReviewer(session)
        || !!mods().byPlanner(session, true)
        || !!mods().byStep(session),
      plans: (session: SessionId) => !!mods().byPlanner(session), // a planner chat: its MCP server lists factory_plan alone
      named: (session: SessionId) => store.namesChat(session), // a chat whose events a prune keeps (server.ts)
      // A workspace an item still on the line works in: session.start never puts a user's chat there.
      busy: (workspace: string) => store.inWorkspace(workspace).some((r) => !isOffLine(placeOf(r))),
    },
    midChats,
    tick,
    held,
    wipLeft,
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
