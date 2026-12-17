import type { SQLQueryBindings } from 'bun:sqlite'

import { outage as failedAtProvider } from '../adapters/usage-limit.ts'
import { because, FACTORY_WATCH, type Session, type SessionEvent, type SessionId } from '../protocol.ts'
import { chargeOf, NO_REVIEWER, NONE, paid } from './factory-line.ts'
import { actAfter, backoff, isDoc, overOf, roleAcceptor, watchLog, watchNote, type Act } from './factory-policy.ts'
import { askingOf, askOf, said, type Charge, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { limits } from './limits.ts'

// The line's chats as they run: each event of a chat the line started (its acts, questions, a turn's charge and where
// its end goes), a provider's outage, a chat's status and its removal, the watchdog's notes, and a limit's resume.
export function createChats(cx: Deps, mods: () => Ctx) {
  const { chat, config, db, gone, halted, log, must, park, sessions, set, store, verdictOf } = cx
  const bgWait = new Set<SessionId>() // builder chats whose judgment waits for their background tasks (judgeNow)
  // The provider's error that ended this turn (cost: its charge) or the chat (error status, NONE), if that is what
  // ended it: its cost counts, nothing else; its provider goes out (markOut), the item waits with it, and nothing
  // judges it meanwhile.
  const outage = (r: ItemRow, id: SessionId, cost: Charge, f: Record<string, SQLQueryBindings> = {}) => {
    const limit = sessions.limitOf(id)
    if (limit?.uncertain) {
      set(r, paid(r, cost))
      return true
    }
    const marked = limit && db.lastEvent(id, 'usage_limit')
    const err = marked?.type === 'usage_limit' ? marked.message : acts.get(id)?.err
    if (!err || (!limit && !failedAtProvider(err))) return false
    const why = said(because('outage', { err: err.slice(0, 300) }))
    set(r, { ...(limit ? {} : f), ...paid(r, cost), wait_until: limit?.resetAt ?? backoff(0, Date.now()), ...why }) // till markOut sets the provider's
    log(r, r.state, r.state, why.reason)
    void mods()
      .markOut(id, r.project, err, limit?.resetAt)
      .catch(() => {})
    const over = overOf(r, config(r.project))
    if (over) park(r, over)
    return true
  }

  // A reviewer's or planner's turn an outage cut short: sent again, review_sent back by one (never below the turns
  // counted).
  const rewound = (r: ItemRow) => ({ review_sent: Math.max(r.review_sent - 1, r.review_turns) })
  // Its item waits on the chat's answer: a reviewing one's verdict of its round, a planning one's plan.
  const owes = (r: ItemRow) =>
    r.state === 'reviewing' ? !verdictOf(r, r.round, r.seat) : r.state === 'planning' && !r.plan
  // The reviewer's or planner's turn, counted on the item (not for stalls); then step acts on what it left. An
  // outage's turn is sent again (review_sent back by one), once the wait is over.
  function onReviewerTurn(r: ItemRow, e: Extract<SessionEvent, { type: 'turn_end' }>) {
    if (owes(r) && outage(r, e.session, chargeOf(e), rewound(r))) return
    set(r, {
      turns: r.turns + 1,
      ...paid(r, chargeOf(e)),
      ...((r.state === 'reviewing' || r.state === 'planning') && { review_turns: r.review_turns + 1 }),
    })
    const over = overOf(r, config(r.project))
    if (over) return park(r, over)
    mods().again(r) // after the turn's own end: hostd sets the chat idle right after this event
  }

  const acts = new Map<string, Act>()
  // A chat the line starts is marked in its own row (sessions.create's factory), for good: replaced or orphaned, it
  // stays a factory one. Never from factory_items.session: that id outlives its chat, and ids come back.
  // A chat's factory mark is set as it is made and never changes: looked up once, not on every event.
  const marks = new Map<SessionId, boolean>()
  const ours = (id: SessionId) => marks.get(id) ?? (marks.set(id, !!db.sessionOpts(id).factory), marks.get(id)!)
  const own = (id: string) => store.ofChat(id).filter((r) => chat(r))

  // A turn's dollars go to the run whose chat it is, whatever it does now (stopped, dropped, enqueued again over); only
  // a working item's turn counts beyond them.
  const charge = (id: string, c: Charge) => {
    const r = own(id)[0]
    if (r) return set(r, paid(r, c))
    store.chargeRun(id, c)
  }

  function boardTurnEnd(e: Extract<SessionEvent, { type: 'turn_end' }>) {
    const c = chargeOf(e),
      q = mods().byReviewer(e.session, true) ?? mods().byPlanner(e.session),
      o = q ? null : mods().byRole(e.session),
      r = q ?? o?.r ?? mods().bySession(e.session)
    if (!r) return charge(e.session, c)
    set(r, paid(r, c))
    const over = overOf(r, config(r.project))
    if (over) return park(r, over)
    if (q) return mods().again(q)
    if (o) return void setTimeout(() => void mods().serial(r, () => mods().roleStep(r)))
    if (!r.asking && !r.dispute) setTimeout(() => void mods().serial(r, () => mods().judgeNow(must(r.project, r.key)))) // as stored then
  }

  // After each turn: the limits, then the artifacts.
  function onEvent(e: SessionEvent) {
    if (cx.down || !ours(e.session)) return
    const now = Date.now(),
      a: Act = acts.get(e.session) ?? { at: now, turn: null, call: '', tool: '', n: 0, asked: new Map() }
    acts.set(e.session, a)
    Object.assign(a, actAfter(a, e, now))
    if (e.type === 'question') {
      a.asked.set(e.id, now)
      for (const r of own(e.session)) if (r.state === 'working') log(r, r.state, r.state, 'question asked') // the wait's start, for metrics
    } else if (e.type === 'answered' && a.asked.has(e.id)) {
      // a wait a move or the turn's end dropped already logged its end
      for (const r of own(e.session))
        if (r.ask)
          log(
            r,
            r.state,
            r.state,
            `question ${e.answers ? 'answered' : e.by === 'agent' ? 'withdrawn' : 'declined'} after ${Math.round((now - a.asked.get(e.id)!) / 60_000)}m`,
          )
      a.asked.delete(e.id)
    }
    if (e.type !== 'turn_end') return
    a.turn = null
    // The model its builder runs, as it reports it, on the run whose chat it is, whatever it does now (as charge).
    const mine = own(e.session)
    if (e.model) {
      for (const r of mine) store.setBuilderModel(r.project, r.key, e.model) // no updated_at: the item did not move
      if (!mine.length) store.setRunModel(e.session, e.model)
    }
    for (const r of mine) if (r.ask) (log(r, r.state, r.state, 'question dropped (turn ended)'), set(r, { ask: null })) // its waits end with it
    // A turn a board post woke it to (a reply to the reviewer, say): paid, but no turn of its work to count; what
    // waited on its chat's turn goes on as after any.
    if (sessions.boardTurn(e.session)) return boardTurnEnd(e)
    const q = mods().byReviewer(e.session, true) ?? mods().byPlanner(e.session)
    if (q) return onReviewerTurn(q, e)
    if (store.reviewedRun(e.session)) return charge(e.session, chargeOf(e)) // a reviewer its key was enqueued again over
    const pp = mods().byProduct(e.session)
    if (pp) return mods().onProductTurn(pp, e)
    const o = mods().byRole(e.session)
    if (o) return mods().onRoleTurn(o.r, o.name, e)
    const r = mods().bySession(e.session)
    if (!r) return charge(e.session, chargeOf(e))
    if (sessions.limitOf(e.session) && outage(r, e.session, chargeOf(e))) return
    // Asked or disputing: its turn's end waits for the answer, judged by none (as an outage's wait: no defect, stall or turn).
    if (r.asking || r.dispute) {
      set(r, paid(r, chargeOf(e)))
      const over = overOf(r, config(r.project))
      return void (over ? park(r, over) : setTimeout(() => void mods().serial(r, () => mods().roleStep(r)))) // an answer in already goes now
    }
    if (outage(r, e.session, chargeOf(e))) return
    const stall = e.diffstat?.length || isDoc(r) || r.already ? 0 : r.stall + 1 // a document's turn need change no file, nor a claim of done already
    set(r, {
      turns: r.turns + 1,
      ...paid(r, chargeOf(e)),
      stall,
      wait_until: null,
    })
    const over = overOf(r, config(r.project), stall)
    if (over) return park(r, over)
    // After the turn's own end: hostd sets the chat idle right after this event.
    setTimeout(() => void mods().serial(r, () => mods().judgeNow(r)))
  }
  // The builder's ask: its oldest pending question, as sessions holds it (each change of them comes with a status).
  // A chat that fails or asks for approval needs the human; one waiting on questions alone does not, nor one failed
  // at the provider (outage).
  function onSession(s: Session) {
    if (cx.down || !ours(s.id)) return
    // A judgment held for background tasks whose end started no turn (one stopped, say): judged once a turn had time
    // to show (claude says turn_started at the model's first answer); one that did is its own turn_end's.
    if (!s.bg && bgWait.delete(s.id)) {
      const turn = db.lastEvent(s.id, 'turn_start')?.seq
      setTimeout(() => {
        if (cx.down) return // stopped within the grace: its database is closed
        const r = mods().bySession(s.id)
        if (r && db.lastEvent(s.id, 'turn_start')?.seq === turn) void mods().serial(r, () => mods().judgeNow(r))
      }, limits.factoryBgGraceMs).unref() // a stopped hostd's exit does not wait out the grace
    }
    const pending = sessions.asks(s.id),
      first = pending.find(([, qs]) => qs)
    const w = mods().bySession(s.id),
      was = askOf(w?.ask)?.id
    if (w && was !== first?.[0]) {
      // gone with no answer event (its agent stopped): the wait's end, for metrics
      if (was && acts.get(s.id)?.asked.delete(was)) log(w, w.state, w.state, 'question dropped (agent stopped)')
      set(w, {
        ask: first
          ? JSON.stringify({ id: first[0], questions: first[1], ts: acts.get(s.id)?.asked.get(first[0]) ?? Date.now() })
          : null,
      })
    }
    if (s.status !== 'error' && s.status !== 'needs-approval') return
    if (w && (s.status === 'error' ? !outage(w, s.id, NONE) : pending.some(([, qs]) => !qs)))
      park(w, because('chat', { status: s.status }))
    mods().onRoleSession(s)
    mods().onProductSession(s)
    // A reviewer failed at the provider: its unfinished turn is sent again to the same chat, once the wait is over.
    const q = mods().byReviewer(s.id) ?? mods().byPlanner(s.id, true)
    if (q && !(s.status === 'error' && owes(q) && (q.wait_until || outage(q, s.id, NONE, rewound(q)))))
      park(q, because(q.state === 'planning' ? 'plannerChat' : 'reviewerChat', { status: s.status }))
  }

  // Only a working item needs the human; any other lets go of the ref (start makes a new chat).
  function onRemoved(id: SessionId) {
    if (cx.down) return
    acts.delete(id)
    marks.delete(id) // its id may come back as another chat
    bgWait.delete(id)
    store.dropProductChat(id)
    for (const r of store.ofChat(id)) {
      if (r.state === 'working') gone(r)
      else set(r, { session: null })
    }
    for (const r of store.ofReviewer(id)) {
      set(r, NO_REVIEWER)
      if (r.state === 'reviewing') park(r, because('reviewerRemoved', {}))
    }
    mods().plannerGone(id)
    setTimeout(mods().tick) // a wip place may be free
  }

  // The watchdog's note on an item's running chat, past a threshold; null once it is not.
  const watchOf = (r: ItemRow) => {
    const s =
        r.state === 'working'
          ? r.asking
            ? null
            : chat(r)
          : r.state === 'reviewing'
            ? mods().reviewerOf(r)
            : r.state === 'planning'
              ? mods().plannerOf(r)
              : null,
      a = s && acts.get(s.id),
      c = config(r.project) // asking: its quiet is the wait
    if (!s || s.status !== 'working' || !a || !c) return null
    return watchNote(a, FACTORY_WATCH, Date.now())
  }
  // The tick's watch on an item: its note stored as it changes, and logged when watchLog says.
  const watch = (r: ItemRow) => {
    const note = watchOf(r),
      w = watchLog(note, r.watch)
    if (w.set) {
      if (w.log) log(r, r.state, r.state, w.log)
      store.setWatch(r.project, r.key, note) // no updated_at: the item did not move
    }
  }
  return {
    api: {
      onEvent,
      onSession,
      onRemoved,
      limitCanResume(s: Session) {
        if (!db.sessionOpts(s.id).factory) return true
        if (halted(s.workspace.projectId)) return false
        const r = mods().bySession(s.id)
        if (r) return r.state === 'working'
        const q = mods().byReviewer(s.id) ?? mods().byPlanner(s.id)
        if (q) return owes(q)
        const role = mods().byRole(s.id)
        if (role)
          return (
            (role.r.state === 'working' && askingOf(role.r.asking)?.to === role.name && role.r.answer == null)
            || (role.r.state === 'delivered' && roleAcceptor(role.r.acceptor)?.name === role.name)
          )
        const project = mods().byProduct(s.id)
        return !!project && store.decision(store.product(project)?.decision ?? 0)?.outcome === 'asked'
      },
    },
    // A builder chat's judgment held for its background tasks (judgeNow): onSession judges it once they end.
    waitBg: (id: SessionId) => void bgWait.add(id),
    watch,
  }
}
