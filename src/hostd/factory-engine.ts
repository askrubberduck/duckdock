import {
  because,
  midTurn,
  type ProjectId,
  type Session,
  type SessionId,
  placeOf,
  isJudging,
  isOffLine,
  hasPr,
} from '../protocol.ts'
import { holds, isDoc, nextStart, overOf, picks, roomOf, serialHolds, type FactoryConfig } from './factory-policy.ts'
import { tickOf } from './factory-steps.ts'
import { whyOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// The scheduler: the tick over the items, the item lock (serial), admission to a wip place, and the step that hands
// an item to its stage (factory-plan.ts, factory-stage-review.ts). Each stage reads its facts, asks its decide in
// factory-steps.ts, and applies it through the machine. A run's start and its builder's judgment are
// factory-stage-build.ts's, the project's check factory-stage-check.ts's.
export function createEngine(cx: Deps, mods: () => Ctx) {
  const { bindings, chat, config, db, get, halted, hold, sessions, store, transition } = cx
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
  // Past its claim the line acts here alone (tick, each turn_end and a halt's end call it). Each call reads the item as
  // stored now, its limits and the halt, and hands it to its stage, which acts on that; every act after an await is
  // preceded by apply(). What changed meanwhile is the next call's to see.
  async function step(at: ItemRow): Promise<void> {
    const r = get(at.project, at.key)
    if (!r || (!isJudging(placeOf(r)) && placeOf(r) !== 'plan')) return
    const c = config(r.project)
    const over = overOf(r, c)
    if (over) return hold(r, over)
    if (halted(r.project)) return // its plan, its check and its review wait for the halt to end
    if (placeOf(r) === 'plan') return mods().plan(r, c!)
    if (r.criteria === null) return mods().openRound(r, c!) // built, its round not open yet
    // The project's check first, once a round; passed, or gone from the settings meanwhile: the reviewers.
    const check = !!c!.check?.length && !isDoc(r) && r.check_out === null,
      to = check ? 'check' : 'review'
    if (placeOf(r) !== to) return transition(r, to, whyOf(r.why)) ? step(r) : undefined
    return check ? mods().check(r, c!.check!) : mods().reviewStep(r, c!)
  }
  const again = (r: ItemRow) => void setTimeout(() => void serial(r, () => step(r))) // once this call has let go of the item
  // Whether the builder the item would start on is (maybe) out: start asks again for sure.
  const waitsOut = (r: ItemRow, c: FactoryConfig) => {
    const out = new Set(
      [...(c.tasks?.code ?? []), ...(c.tasks?.routine ?? [])]
        .map((e) => e.agent)
        .filter((a) => mods().outNow(a, r.project)),
    )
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
  // Queued items start while the host (its factory.wip) and their project (wip) have room, the projects in turn (after:
  // the last to get a place); those judged step (after a halt, a restart).
  let after: ProjectId | null = null
  function tick() {
    if (cx.down) return
    mods().probeOuts()
    const items = store.toTick()
    for (const r of store.owingComment()) void serial(r, () => mods().comment(r))
    for (const r of store.roleAccepts()) void serial(r, () => mods().roleStep(r)) // a role accepts: no wip place
    mods().productTick()
    for (const r of items) {
      if (r.race && mods().raceTick(r)) continue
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
  const canStart = (outs = store.providersOut().length) => {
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
        !!mods().byChat(session) || !!mods().byReviewer(session) || !!mods().byPlanner(session, true),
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
    serving: (r: Pick<ItemRow, 'project' | 'key'>) => busy.has(`${r.project}\n${r.key}`),
    again,
  }
}
