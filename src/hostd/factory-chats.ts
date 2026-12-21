import { outage as failedAtProvider } from '../adapters/usage-limit.ts'
import {
  because,
  FACTORY_WATCH,
  isOwn,
  nameOf,
  type Session,
  type SessionEvent,
  type SessionId,
  placeOf,
  standsFast,
} from '../protocol.ts'
import { human } from './approval-review.ts'
import { overOf } from './factory-policy-rules.ts'
import {
  inRound,
  actAfter,
  backoff,
  chargeOf,
  isDoc,
  NONE,
  paid,
  watchLog,
  watchNote,
  type Act,
} from './factory-policy.ts'
import { askOf, said, whyOf, type Charge, type ChatRow, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'
import { limits } from './limits.ts'

// The line's chats as they run, the turn router: each event of a chat the line started goes by its binding
// (factory-bindings.ts bindingOf: its acts, questions, a turn's charge and where its end goes), a provider's outage, a
// chat's status and its removal, the watchdog's notes, and a limit's resume.
export function createChats(cx: Deps, mods: () => Ctx) {
  const { bindings, chat, config, db, gone, halted, logHere, must, hold, sessions, patch, store, verdictOf } = cx
  type At = NonNullable<ReturnType<typeof bindings.bindingOf>>
  const bgWait = new Set<SessionId>() // chats whose judgment waits for their background tasks (judgeNow, a step's agentStep)
  const graced = new Map<SessionId, number>() // and those past them: the graces still open, a turn to show (onSession)
  // Past its PR the item's limit stops no work: the spend counts for the week alone.
  const overNow = (r: ItemRow) => (standsFast(placeOf(r)) ? null : overOf(r, config(r.project)))
  // The provider's error that ended this turn (cost: its charge) or the chat (error status, NONE), if that is what
  // ended it: its cost counts, nothing else; its provider goes out (markOut), the item waits with it, and nothing
  // judges it meanwhile.
  // rewind: what a turn of a chat that owes an answer (answers) undoes so it is sent again.
  const outage = (r: ItemRow, id: SessionId, cost: Charge, rewind?: () => void) => {
    const limit = sessions.limitOf(id)
    if (limit?.uncertain) {
      patch(r, paid(r, cost))
      return true
    }
    const marked = limit && db.lastEvent(id, 'usage_limit')
    const err = marked?.type === 'usage_limit' ? marked.message : acts.get(id)?.err
    if (!err || (!limit && !failedAtProvider(err))) return false
    const why = because('outage', { err: err.slice(0, 300) })
    if (!limit) rewind?.()
    patch(r, {
      ...paid(r, cost),
      wait_until: limit?.resetAt ?? backoff(0, Date.now()), // till markOut sets the provider's
      ...(!standsFast(placeOf(r)) && said(why)), // past its PR its why stays the PR's, or the merge's
    })
    logHere(r, why)
    void mods()
      .markOut(id, r.project, err, limit?.resetAt)
      .catch(() => {})
    const over = overNow(r)
    if (over) hold(r, over)
    return true
  }

  // A chat with an answer of its own to give, asked by bindings.ask: a reviewer's, a planner's, a project's step's
  // agent's. Not a role's, which its own module follows (factory-roles.ts).
  const answers = (b: ChatRow) => b.role !== 'builder' && !b.role.startsWith('role:')
  // Its item stands where it answers; owes: and it waits for that answer.
  const standsAt = (r: ItemRow, b: ChatRow) =>
    b.role === 'reviewer' ? inRound(r) : b.role === 'planner' ? placeOf(r) === 'plan' : !r.hold && placeOf(r) === b.role
  // Such a turn an outage cut short: sent again, its binding's sent back by one (never below the
  // turns counted).
  const rewound = (r: ItemRow, b: ChatRow) => () =>
    bindings.put(r, b.role, b.seat, { sent: Math.max(b.sent - 1, b.turns) })
  const owes = (r: ItemRow, b: ChatRow) =>
    standsAt(r, b)
    && !(b.role === 'reviewer' ? verdictOf(r, r.round, r.seat) : b.role === 'planner' ? r.plan : r.outcome)
  // The turn of one of them, counted on the item (not for stalls) and on its binding while the item waits on
  // it; then step acts on what it left. An outage's turn is sent again (its sent back by one), once the wait is over.
  function onAnswerTurn(r: ItemRow, b: ChatRow, e: Extract<SessionEvent, { type: 'turn_end' }>) {
    if (owes(r, b) && outage(r, e.session, chargeOf(e), rewound(r, b))) return
    patch(r, { turns: r.turns + 1, ...paid(r, chargeOf(e)) })
    // a step's agent: no more turns than it was sent, so one that a stop cut short counts for no later message
    if (standsAt(r, b))
      bindings.put(r, b.role, b.seat, { turns: isOwn(b.role) ? Math.min(b.turns + 1, b.sent) : b.turns + 1 })
    graced.delete(e.session) // the turn that its background tasks' end started, if any, is over
    const over = overNow(r)
    if (over) return hold(r, over)
    mods().again(r) // after the turn's own end: hostd sets the chat idle right after this event
  }

  const acts = new Map<string, Act>()
  // A chat the line starts is marked in its own row (sessions.create's factory), for good: replaced or orphaned, it
  // stays a factory one. A chat's factory mark is set as it is made and never changes: looked up once, not on every
  // event.
  const marks = new Map<SessionId, boolean>()
  const ours = (id: SessionId) => marks.get(id) ?? (marks.set(id, !!db.sessionOpts(id).factory), marks.get(id)!)
  // The item whose builder the chat is, in any state.
  const builtBy = (at: At | null) => (at?.b.role === 'builder' ? at.r : null)

  // A turn's dollars go to the run whose chat it is, whatever it does now (stopped, dropped, enqueued again over); only
  // a working item's turn counts beyond them.
  const charge = (at: At | null, c: Charge) => {
    if (at?.r) patch(at.r, paid(at.r, c))
    else if (at) store.chargeRunOf(at.b, c)
  }

  function boardTurnEnd(e: Extract<SessionEvent, { type: 'turn_end' }>, at: At | null) {
    const c = chargeOf(e),
      r = at?.r
    if (!at || !r || (at.b.role === 'builder' && placeOf(r) !== 'build')) return charge(at, c)
    patch(r, paid(r, c))
    const over = overNow(r)
    if (over) return hold(r, over)
    if (answers(at.b)) return mods().again(r)
    if (at.b.role !== 'builder') return void mods().soon(r, () => mods().roleStep(r))
    if (!r.asking && !r.dispute) mods().soon(r, () => mods().judgeNow(must(r.project, r.key))) // as stored then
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
      const r = builtBy(bindings.bindingOf(e.session))
      if (r && placeOf(r) === 'build') logHere(r, { code: 'questionAsked', text: 'question asked' }) // the wait's start, for metrics
      const [q, ...more] = e.questions
      if (r && q)
        store.talk(r, 'ask', {
          to: 'human',
          // several: each question with its choices under it
          ...(more.length
            ? { text: e.questions.map((x) => [x.text, ...x.options.map((o) => `- ${o.label}`)].join('\n')).join('\n') }
            : { text: q.text, options: q.options }),
        })
    } else if (e.type === 'answered' && a.asked.has(e.id)) {
      // a wait a move or the turn's end dropped already logged its end
      const r = builtBy(bindings.bindingOf(e.session))
      if (r?.ask)
        logHere(r, {
          code: 'questionOver',
          text: `question ${e.answers ? 'answered' : e.by === 'agent' ? 'withdrawn' : 'declined'} after ${Math.round((now - a.asked.get(e.id)!) / 60_000)}m`,
        })
      a.asked.delete(e.id)
    }
    // an answer to a question from before a restart too
    if (e.type === 'answered' && e.answers) {
      const r = builtBy(bindings.bindingOf(e.session))
      if (r) store.talk(r, 'answer', { by: 'the human', text: e.answers.map((x) => x.join(', ')).join('\n') })
    }
    if (e.type === 'user' && human(e)) {
      const to = bindings.bindingOf(e.session)?.b
      if (to) store.talk(to, 'said', { to: to.role, seat: to.seat, text: e.text })
    }
    if (e.type !== 'turn_end') return
    a.turn = null
    // The model its builder runs, as it reports it, on the run whose chat it is, whatever it does now (as charge).
    const at = bindings.bindingOf(e.session),
      mine = builtBy(at)
    if (e.model && at?.b.role === 'builder') {
      if (mine) store.setBuilderModel(mine.project, mine.key, e.model) // no updated_at: the item did not move
      else store.setRunModel(at.b, e.model)
    }
    if (mine?.ask)
      (logHere(mine, { code: 'questionDropped', text: 'question dropped (turn ended)' }), patch(mine, { ask: null })) // its waits end with it
    // A turn a board post woke it to (a reply to the reviewer, say): paid, but no turn of its work to count; what
    // waited on its chat's turn goes on as after any.
    if (sessions.boardTurn(e.session)) return boardTurnEnd(e, at)
    if (!at) {
      const pp = mods().byProduct(e.session)
      return pp ? mods().onProductTurn(pp, e) : undefined
    }
    const r = at.r
    if (!r) return charge(at, chargeOf(e)) // an earlier run's chat (its key enqueued again over), or a seat's before
    if (answers(at.b)) return onAnswerTurn(r, at.b, e)
    if (at.b.role !== 'builder') return mods().onRoleTurn(r, at.b.role.slice('role:'.length), e)
    if (placeOf(r) !== 'build') return charge(at, chargeOf(e))
    if (sessions.limitOf(e.session) && outage(r, e.session, chargeOf(e))) return
    // Asked or disputing: its turn's end waits for the answer, judged by none (as an outage's wait: no defect, stall or turn).
    if (r.asking || r.dispute) {
      patch(r, paid(r, chargeOf(e)))
      const over = overOf(r, config(r.project))
      return void (over ? hold(r, over) : mods().soon(r, () => mods().roleStep(r))) // an answer in already goes now
    }
    if (outage(r, e.session, chargeOf(e))) return
    const stall = e.diffstat?.length || isDoc(r) || r.already ? 0 : r.stall + 1 // a document's turn need change no file, nor a claim of done already
    patch(r, {
      turns: r.turns + 1,
      ...paid(r, chargeOf(e)),
      stall,
      wait_until: null,
    })
    const over = overOf(r, config(r.project), stall)
    if (over) return hold(r, over)
    // After the turn's own end: hostd sets the chat idle right after this event.
    mods().soon(r, () => mods().judgeNow(r))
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
      graced.set(s.id, (graced.get(s.id) ?? 0) + 1)
      setTimeout(() => {
        const n = graced.get(s.id)! - 1
        if (n) graced.set(s.id, n)
        else graced.delete(s.id)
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
      if (was && acts.get(s.id)?.asked.delete(was))
        logHere(w, { code: 'questionDropped', text: 'question dropped (agent stopped)' })
      patch(w, {
        ask: first
          ? JSON.stringify({ id: first[0], questions: first[1], ts: acts.get(s.id)?.asked.get(first[0]) ?? Date.now() })
          : null,
      })
    }
    if (s.status !== 'error' && s.status !== 'needs-approval') return
    // Its failed chat shows again (a rename, a diff read late): the outage it waits out already, not a new one.
    const known = w?.wait_until && !sessions.limitOf(s.id) && whyOf(w.why)?.code === 'outage'
    if (w && (s.status === 'error' ? !known && !outage(w, s.id, NONE) : pending.some(([, qs]) => !qs)))
      hold(w, because('chat', { status: s.status }))
    mods().onRoleSession(s)
    mods().onProductSession(s)
    // One that owes an answer failed at the provider: its unfinished turn is sent again to the same chat, once the wait is over.
    const at = bindings.bindingOf(s.id),
      q = at?.r,
      b = at?.b
    if (!q || !b || !answers(b) || !standsAt(q, b)) return
    if (isOwn(b.role) && s.status === 'error' && !owes(q, b)) return mods().again(q) // a step's outcome stands
    if (!(s.status === 'error' && owes(q, b) && (q.wait_until || outage(q, s.id, NONE, rewound(q, b)))))
      hold(
        q,
        b.role === 'reviewer' || b.role === 'planner'
          ? because(b.role === 'planner' ? 'plannerChat' : 'reviewerChat', { status: s.status })
          : because('stepChat', { step: nameOf(q.step!), status: s.status }),
      )
  }

  // Each binding lets go of it (start, step make a new chat); only an item that waits on it needs the human: a working
  // one's builder, a reviewing one's reviewer of its seat. A planning one builds on (plannerGone).
  function onRemoved(id: SessionId) {
    if (cx.down) return
    acts.delete(id)
    marks.delete(id) // its id may come back as another chat
    bgWait.delete(id)
    store.dropProductChat(id)
    const at = bindings.bindingOf(id, false)
    store.unbind(id)
    const r = at?.r
    if (r && at.b.role === 'builder' && placeOf(r) === 'build') gone(r)
    if (r && at.b.role === 'reviewer' && inRound(r)) hold(r, because('reviewerRemoved', {}))
    if (r && at.b.role === 'planner') mods().plannerGone(r)
    if (r && at.b.role === r.step && standsAt(r, at.b)) hold(r, because('stepRemoved', { step: nameOf(r.step) }))
    setTimeout(mods().tick) // a wip place may be free
  }

  // The chat that works on an item where it stands: its builder, its present seat's reviewer, its planner, the agent
  // of a project's step.
  const workChat = (r: ItemRow) => {
    const at = placeOf(r)
    return isOwn(at)
      ? mods().stepChat(r)
      : at === 'build'
        ? chat(r)
        : inRound(r)
          ? mods().reviewerOf(r)
          : at === 'plan'
            ? mods().plannerOf(r)
            : null
  }
  // The watchdog's note on an item's running chat, past a threshold; null once it is not.
  const watchOf = (r: ItemRow) => {
    const s = placeOf(r) === 'build' && r.asking ? null : workChat(r),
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
      if (w.log) logHere(r, w.log)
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
        const at = bindings.bindingOf(s.id)
        if (at) {
          const { b, r } = at
          if (!r) return false
          if (b.role === 'builder') return placeOf(r) === 'build'
          if (answers(b)) return owes(r, b)
          return mods().roleOwes(r, b.role.slice('role:'.length))
        }
        const project = mods().byProduct(s.id)
        return !!project && store.decision(store.product(project)?.decision ?? 0)?.outcome === 'asked'
      },
    },
    // A chat's judgment held for its background tasks (judgeNow): onSession judges a builder's once they end, the tick
    // steps a step's agent's.
    waitBg: (id: SessionId) => void bgWait.add(id),
    // Its judgment is the background tasks' end's (onSession), not the tick's.
    bgWaits: (id: SessionId) => bgWait.has(id) || graced.has(id),
    watch,
    workChat,
  }
}
