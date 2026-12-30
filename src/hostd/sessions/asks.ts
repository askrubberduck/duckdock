// The live chats' asks: approvals and questions, the dead ones a restart left, plans, the auto reviewer.
import { traitsOf } from '../../agents.ts'
import { maskAnswers } from '../../lib/redact.ts'
import {
  CODEX_PLAN,
  HostError,
  REVIEW_MS,
  REVIEW_STOP,
  approveCheck,
  handOffOk,
  implementPlan,
  MCP_CALL_SEC,
  permissionsOf,
  planOf,
  reviewVerdict,
  stopOf,
  type AdapterEvent,
  type AgentEvent,
  type GateConfig,
  type Params,
  type Question,
  type Session,
  type SessionEvent,
  type SessionId,
  type SessionStatus,
  liveEvents,
} from '../../protocol.ts'
import { MAX_SEND } from '../../schema/params/params.ts'
import { askerOf, gateEnv } from '../decide.ts'
import { review, reviewState } from './approval-review.ts'
import type { Ask, Live, Queued } from './live.ts'
import type { Deps, Via } from './sessions.ts'

const AWAY = 'answered on claude.ai already'
type Resolved = Extract<AgentEvent, { type: 'approval_resolved' | 'answered' }>
type Atts = Pick<Params<'session.send'>, 'images' | 'files'>
// What the asks need of createTurns' own closure: its live chats, events, status and its send.
type Port = {
  lives: Map<SessionId, Live>
  live: (id: SessionId) => Live
  append: (id: SessionId, e: AgentEvent) => SessionEvent
  setStatus: (id: SessionId, status: SessionStatus) => void
  track: (l: Live, id: SessionId, p: Promise<void>) => void
  endTurn: (id: SessionId) => Promise<void>
  setPlan: (id: SessionId, on: boolean) => void
  handle: (id: SessionId, l: Live, e: AdapterEvent, q?: Queued) => Promise<void> | void
  cutShort: (s: Session, why: string, quiet?: boolean) => void
  liveSession: (id: SessionId) => Session
  removingSessions: { has(id: string): boolean }
  stopShells: (id: SessionId) => void
  msgQueue: { pause(id: SessionId): void }
  turns: {
    send(p: Params<'session.send'>, via?: Via): Promise<{}>
    interrupt(p: Params<'session.interrupt'>): Promise<{}>
  }
}

export function createAsks(cx: Deps, t: Port) {
  const { db, settings, mcp, must, redact, broadcast } = cx
  const { lives, live, append, setStatus, track, endTurn, setPlan, handle, cutShort, liveSession } = t
  const { removingSessions, stopShells, msgQueue, turns } = t
  // A turn still waiting on an approval or question of the chat's, else just running.
  const turnStatus = (l: Live): SessionStatus => (l.asks.size ? 'needs-approval' : 'working')
  // hostAsk's open asks, by id: each one's answer, undefined allowed, else why it did not run
  const own = new Map<string, (no?: string) => void>()
  // hostd started: the asks the turn its restart cut short left open, read from the log, wait again, dead. A question
  // with a secret is not: its answer would go to the agent as plain text. true: the chat waits on them.
  const openAsks = (s: Session) => {
    if (s.status !== 'needs-approval') return false
    const start = db.lastEvent(s.id, 'turn_start')
    const es = start ? db.events(s.id, start.seq - 1) : []
    const done = new Set(es.flatMap((e) => (e.type === 'approval_resolved' || e.type === 'answered' ? [e.id] : [])))
    const open = es.filter((e): e is Ask => (e.type === 'approval_request' || e.type === 'question') && !done.has(e.id))
    if (!open.length || open.some((e) => e.type === 'question' && e.questions.some((q) => q.secret))) return false
    const l = live(s.id)
    l.started = start?.ts // the turn goes on: its end's duration counts from its start
    for (const ev of open) l.asks.set(ev.id, { qs: ev.type === 'question' ? ev.questions : null, ev, dead: true })
    return true
  }
  const deadOf = (l: Live) =>
    [...l.asks.values()].filter(({ dead, ev }) => dead && !(ev.type === 'approval_request' && ev.tool === CODEX_PLAN)) // a plan cuts no turn
  const proposalOf = (l: Live) =>
    [...l.asks.values()].find(({ ev }) => ev.type === 'approval_request' && ev.tool === CODEX_PLAN)
  function dismissProposal(id: SessionId, l: Live) {
    const ask = proposalOf(l)
    if (!ask) return
    l.asks.delete(ask.ev.id)
    append(id, { type: 'approval_resolved', id: ask.ev.id, decision: 'deny' })
    setStatus(id, 'idle')
  }

  // A plan comment's attachments (session.approve images, files): a message of their own, in the comment's turn.
  const attsOf = (p: Atts): Atts | undefined =>
    p.images?.length || p.files?.length ? { images: p.images, files: p.files } : undefined
  const attached = (a?: Atts) => a && { text: 'Attachments for my comment on the plan.', ...a }
  // The deny reaches the agent before them: it is told they come, or it answers a comment whose files it has not seen.
  // An agent that takes no message mid-turn gets them only after its turn: it is not told to wait.
  const attsFollow = (midTurn: boolean) =>
    midTurn
      ? 'My attachments for this comment come in the next message. Wait for them before you answer.'
      : 'My attachments for this comment come after this turn.'
  async function answerProposal(p: Params<'session.approve'>, l: Live, ev: Extract<Ask, { type: 'approval_request' }>) {
    const plan = planOf(ev)
    if (!plan) throw new HostError('stale', 'the full plan is unavailable')
    const allow = p.decision === 'allow' || p.decision === 'always'
    const message = p.to ? undefined : p.message
    l.asks.delete(p.id)
    append(p.session, {
      type: 'approval_resolved',
      id: p.id,
      decision: allow ? 'allow' : 'deny',
      ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
      ...(message && { message }),
    })
    const told = allow ? [implementPlan(plan), message].filter(Boolean).join('\n\n') : message,
      atts = attsOf(p)
    if (!told && !atts) {
      setStatus(p.session, 'idle')
      return {}
    }
    // The follow-up opens its own turn and holds board wakes until it settles.
    // before the send: an agent it starts starts out of plan mode. Before the idle: its broadcast must not say that the
    // chat rests, or an automation's run ends there.
    if (allow) setPlan(p.session, false)
    db.setStatus(p.session, 'idle')
    try {
      return await turns.send(
        { session: p.session, text: '', ...attached(atts) },
        { ...(told && { told }), ...(allow && { exitPlan: true }) },
      )
    } catch (e) {
      if (allow) setPlan(p.session, true) // the plan was not sent: the chat keeps planning
      if (db.get(p.session)?.status === 'idle') setStatus(p.session, 'idle')
      throw e
    }
  }
  // Answers a dead ask (openAsks): e goes in the log, text waits. Once none is left, what they said is the text the
  // caller resumes the agent with (resume): the cut turn goes on; with nothing to say it ends. Without e: those left
  // are declined (a send, an interrupt).
  async function deadReply(id: SessionId, l: Live, e?: Resolved, text = '') {
    if (e) (l.asks.delete(e.id), append(id, e))
    if (text) (l.held ??= []).push(text)
    const left = deadOf(l)
    if (e && left.length) return (setStatus(id, turnStatus(l)), '')
    for (const { ev } of left) closeAsk(id, l, ev)
    const held = (l.held ?? []).join('\n\n')
    l.held = undefined
    if (held) return held
    track(l, id, endTurn(id)) // a send waits for it (ending): its turn comes after this one's end
    await l.ending
    return ''
  }
  // The agent resumed in the cut turn, which goes on: no turn_end between, so the factory line judges one end. A send
  // that fails ends the turn cut short, not left working with no agent.
  const resume = (p: Params<'session.send'>, via?: Via): Promise<{}> => (
    setStatus(p.session, 'working'),
    turns.send(p, via).catch((e: Error) => {
      cutShort(must(p.session), e.message)
      throw e
    })
  )
  // session.approve of a dead ask: its call never runs, the agent is told. An approved plan leaves plan mode and is
  // implemented, told as a hand-off's new chat is; a denied one goes on with the message, or ends without (a hand-off).
  async function deadApprove(p: Params<'session.approve'>, l: Live, ev: Extract<Ask, { type: 'approval_request' }>) {
    const allow = p.decision === 'allow' || p.decision === 'always', // no rule to keep: the agent asks again
      plan = planOf(ev),
      msg = p.message ? `\n\n${p.message}` : ''
    mcp?.decided?.(p.session, p.id, allow)
    const text = p.to
      ? ''
      : plan !== undefined
        ? allow
          ? implementPlan(plan) + msg
          : (p.message ?? '')
        : allow
          ? `hostd restarted before ${ev.tool} ran: the call did not run. Run it again if it is still needed.${msg}`
          : `hostd restarted while ${ev.tool} waited for approval: the user denied it.${msg}`
    // a plan comment's attachments go with the resume, so the cut turn must go on with this answer
    const atts = attsOf(p)
    if (atts && deadOf(l).length > 1)
      throw new HostError(
        'busy',
        "answer the other requests first: a plan comment's attachments go with the last answer",
      )
    if (plan !== undefined && allow) setPlan(p.session, false)
    const t = await deadReply(
      p.session,
      l,
      {
        type: 'approval_resolved',
        id: p.id,
        decision: allow ? 'allow' : 'deny',
        ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
        ...(plan !== undefined && !p.to && p.message && { message: p.message }),
      },
      text || (atts ? 'See the attachments for my comment on the plan.' : ''),
    )
    if (t) await resume({ session: p.session, text: '', ...attached(atts) }, { told: t })
    return {}
  }
  // The host's reviewer model for an auto chat's asks; none while it is stopped there (Session.autoStop).
  const reviewerOf = (id: SessionId, l: Live) => {
    if (must(id).permission !== 'auto' || l.autoStop) return undefined
    const v = settings.get({})
    return permissionsOf(v.app, v.host).reviewer
  }
  async function reviewAsk(
    id: SessionId,
    l: Live,
    e: Extract<AdapterEvent, { type: 'approval_request' }>,
    gate: GateConfig,
  ) {
    const gen = l.gen,
      s = must(id),
      env = gateEnv(settings, db, db.raw, s.workspace.projectId, 'approvals: review', REVIEW_MS)
    ;(l.reviewing ??= new Map()).set(e.id, e)
    const r = await review(
      () => reviewState(liveEvents(db.events(id, 0)), s.workspace.dir, e.tool, redact(e.input, l.secrets)),
      (stopped, signal) => askerOf(gate, { ...env, signal }, 1, { stopped }),
      settings.redact,
    )
    // its adapter stopped or its turn ended meanwhile: the ask went with them
    if (lives.get(id) !== l || l.gen !== gen || l.reviewing.get(e.id) !== e) return
    l.reviewing.delete(e.id)
    // stopped meanwhile, the reviewer or auto turned off: the human's, as any ask now
    if (!reviewerOf(id, l)) return handle(id, l, e)
    if ('failed' in r) return handle(id, l, { ...e, review: r })
    const d = reviewVerdict(r.risk, r.asked)
    if (d === 'ask') return handle(id, l, { ...e, review: { risk: r.risk, why: r.why } })
    l.reviews = [...(l.reviews ?? []), d === 'deny'].slice(-REVIEW_STOP.last) // its own answers: an ask counts neither way
    append(id, e)
    append(id, {
      type: 'approval_resolved',
      id: e.id,
      decision: d,
      by: 'reviewer',
      risk: r.risk,
      ...(r.why && { message: r.why }),
    })
    if ((l.autoStop = stopOf(l.reviews))) broadcast('session', must(id))
    // its risk alone: its why, in the human's log, would tell the agent what to word otherwise
    void l.adapter?.then((a) =>
      a.approve(e.id, d, d === 'deny' ? `denied by the human's reviewer: risk ${r.risk}` : undefined),
    )
  }
  // The human answered it on claude.ai: neither the reviewer nor a client answers it any more. A ticket_edit's call may be
  // on its way: it counts as allowed till the answer comes (a denied one makes no call).
  function askAway(id: SessionId, l: Live, ask: string) {
    if (l.edits?.has(ask)) mcp?.decided?.(id, ask, true)
    const r = l.reviewing?.get(ask)
    if (r) {
      l.reviewing!.delete(ask)
      const ev = append(id, r)
      if (ev.type === 'approval_request') l.asks.set(ask, { ev, qs: null })
    }
    const a = l.asks.get(ask)
    if (a && !a.dead) a.away = true
  }
  // The agent closed an open ask: it closes as the agent's answer. One under review goes in the log with its close (its
  // verdict then answers nothing); one the human answered meanwhile is gone already.
  function askClosed(id: SessionId, l: Live, ask: string, allowed: boolean) {
    const by = allowed || !l.interrupted?.has(ask) ? 'agent' : undefined
    const r = l.reviewing?.get(ask)
    if (r) {
      l.reviewing!.delete(ask)
      const ev = append(id, r)
      return void (ev.type === 'approval_request' && closeAsk(id, l, ev, by, allowed))
    }
    const a = l.asks.get(ask)
    if (!a || a.dead) return
    closeAsk(id, l, a.ev, by, allowed)
    setStatus(id, turnStatus(l))
  }
  // A queued ask the agent closed before it came up (its Live.queued record): never open. An approval goes in the log
  // with its close (the decision taken); a question decided nothing and goes nowhere.
  function closedEarly(
    id: SessionId,
    l: Live,
    e: Extract<AdapterEvent, { type: 'approval_request' | 'question' }>,
    allowed: boolean,
  ) {
    if (e.type === 'question') return
    const ev = append(id, e)
    if (ev.type === 'approval_request') closeAsk(id, l, ev, 'agent', allowed)
  }
  // An open ask closed without the human's answer: denied (allow: allowed on the agent's side) or declined. by: who
  // closed it, when not the human.
  function closeAsk(id: SessionId, l: Live, ev: Ask, by?: 'agent', allow = false) {
    l.asks.delete(ev.id)
    own.get(ev.id)?.("The chat's turn or agent ended before the human answered: nothing changed.")
    if (l.edits?.delete(ev.id)) mcp?.decided?.(id, ev.id, allow)
    append(
      id,
      ev.type === 'question'
        ? { type: 'answered', id: ev.id, answers: null, ...(by && { by }) }
        : { type: 'approval_resolved', id: ev.id, decision: allow ? 'allow' : 'deny', ...(by && { by }) },
    )
  }
  // The turn's or the adapter's asks all go (its end, its stop): hostd's own close as closeAsk does, the agent's with it.
  function dropAsks(id: SessionId, l: Live) {
    for (const { ev } of l.asks.values()) if (own.has(ev.id)) closeAsk(id, l, ev)
    l.asks.clear()
  }
  // The human's own message or allow starts the reviewer again where it stopped.
  const reviewAgain = (id: SessionId, l: Live | undefined) => {
    if (!l?.reviews) return
    const stopped = !!l.autoStop
    l.reviews = l.autoStop = undefined
    if (stopped) broadcast('session', must(id))
  }

  const api = {
    // The chat's pending asks, oldest first: a question's id and questions, or an approval's id and null (the factory's).
    // Redacted as its event was: a question may repeat an earlier secret answer.
    asks: (id: SessionId) => {
      const l = lives.get(id)
      return [...(l?.asks ?? [])].map(([k, { qs }]): [string, Question[] | null] => [k, qs && redact(qs, l!.secrets)])
    },
    // Approvals still waiting (requests die with their adapter), as session.events gives them.
    pending(id: SessionId) {
      const l = lives.get(id),
        asks = [...(l?.asks.values() ?? [])].flatMap(({ ev }) => (ev.type === 'approval_request' ? [ev] : []))
      return settings.redactStored(asks, l?.secrets)
    },

    async approve(p: Params<'session.approve'>) {
      liveSession(p.session)
      const l = lives.get(p.session),
        ask = l?.asks.get(p.id),
        none = new Error(`no pending approval ${p.id} in session ${p.session}`)
      // Pending requests die with their adapter (stop, exit); a hostd restart's are dead until answered (openAsks).
      if (!l || ask?.ev.type !== 'approval_request') throw none
      if (ask.away) throw new HostError('stale', AWAY)
      if (
        p.to
        && (planOf(ask.ev) === undefined
          || removingSessions.has(p.to)
          || !handOffOk(p.session, p.decision, db.get(p.to) ?? undefined, p.host))
      )
        throw new HostError('stale', `session ${p.to} is no chat this plan was handed off to`)
      approveCheck(p, planOf(ask.ev))
      if (ask.ev.tool === CODEX_PLAN) return answerProposal(p, l, ask.ev)
      const mine = own.get(p.id)
      if (mine) {
        const allow = p.decision === 'allow' || p.decision === 'always' // this one only
        l.asks.delete(p.id)
        append(p.session, {
          type: 'approval_resolved',
          id: p.id,
          decision: allow ? 'allow' : 'deny',
          ...(p.stop && { stop: true }),
        })
        if (!allow && p.message) append(p.session, { type: 'user', text: p.message })
        mine(
          allow
            ? undefined
            : `The human declined: nothing changed.${p.message ? `\n\nThe human said: ${p.message}` : ''}`,
        )
        setStatus(p.session, turnStatus(l))
        if (p.stop) await turns.interrupt({ session: p.session }) // as the human's interrupt
        return {}
      }
      if (ask.dead && p.stop) {
        // a restart's ask the human denies and stops on: the cut turn ends, never resumed, the rest declined with it
        l.asks.delete(p.id)
        append(p.session, { type: 'approval_resolved', id: p.id, decision: 'deny', stop: true })
        mcp?.decided?.(p.session, p.id, false)
        msgQueue.pause(p.session)
        l.held = undefined
        await deadReply(p.session, l)
        return {}
      }
      if (ask.dead) return deadApprove(p, l, ask.ev)
      if (!l.adapter) throw none
      l.asks.delete(p.id)
      const edit = !!l.edits?.delete(p.id),
        decision = edit && p.decision === 'always' ? 'allow' : p.decision, // an edit: this one only
        said = !p.to && p.message, // a hand-off's message is the agent's alone
        plan = planOf(ask.ev) !== undefined,
        reason = said && decision === 'deny' && plan, // a plan's deny: on its block
        // A plan's allow: the agent goes on in this turn. Its message is sent after, to steer into that turn.
        steer = said && plan && (decision === 'allow' || decision === 'always') ? said : undefined
      append(p.session, {
        type: 'approval_resolved',
        id: p.id,
        decision,
        ...(p.to && { to: p.to, ...(p.host && { host: p.host }) }),
        ...(reason && { message: said }),
        ...(p.stop && { stop: true }),
      })
      mcp?.decided?.(p.session, p.id, decision === 'allow')
      if (decision === 'allow' || decision === 'always') reviewAgain(p.session, l)
      if (said && !reason && !steer) append(p.session, { type: 'user', text: said })
      setStatus(p.session, turnStatus(l)) // others still wait
      const a = await l.adapter,
        atts = attsOf(p),
        midTurn = traitsOf(must(p.session).agent).steersMidTurn,
        told = atts ? [p.message, attsFollow(midTurn)].filter(Boolean).join('\n\n') : p.message
      a.approve(p.id, decision, steer ? undefined : told, p.to || p.stop ? true : undefined)
      if (p.to) (stopShells(p.session), (l.interrupted = new Set(l.asks.keys())), await a.interrupt())
      if (p.stop) await turns.interrupt({ session: p.session }) // as the human's interrupt: queue, shells, the other asks
      // A plan's allow message or its comment's attachments go into the turn the answer goes on with; an agent that
      // takes no message mid-turn gets them after the turn, from the queue.
      const later = steer ? { text: steer } : attached(atts)
      if (later) {
        const via: Via = midTurn ? {} : { queue: true }
        await turns.send({ session: p.session, ...later }, via)
      }
      return {}
    },

    // A write hostd asks the human itself (MCP_HOSTD_ASKS), in every permission mode: its approval_request, the human's
    // alone (no rule, no reviewer), open till the human answers, the ask closes (a turn's end, the agent's stop) or the
    // agent's call has given up (MCP_CALL_SEC). undefined: allowed; else why the write did not run.
    hostAsk(id: SessionId, tool: string, input: unknown): Promise<string | undefined> {
      const l = lives.get(id),
        gone = "This chat's agent is not running: nothing changed."
      if (!l?.adapter) return Promise.resolve(gone)
      const ask = crypto.randomUUID()
      return new Promise<string | undefined>((res) => {
        const timer = setTimeout(() => {
          done('No answer from the human in time: nothing changed.') // first: the close below answers no more
          const a = l.asks.get(ask)
          if (a) (closeAsk(id, l, a.ev), setStatus(id, turnStatus(l)))
        }, MCP_CALL_SEC * 1000)
        const done = (no?: string) => (clearTimeout(timer), own.delete(ask), res(no))
        own.set(ask, done)
        const ev = append(id, { type: 'approval_request', id: ask, tool, input, human: true })
        if (ev.type !== 'approval_request') return done(gone)
        l.asks.set(ask, { ev, qs: null })
        setStatus(id, turnStatus(l))
      })
    },

    // bot: the name of the bot that answers, not the human.
    async answer(p: Params<'session.answer'>, bot?: string) {
      liveSession(p.session)
      const l = lives.get(p.session),
        ask = l?.asks.get(p.id),
        adapter = l?.adapter
      if (!l || !ask?.qs || (!ask.dead && !adapter))
        throw new Error(`no pending question ${p.id} in session ${p.session}`)
      if (ask.away) throw new HostError('stale', AWAY)
      const qs = ask.qs,
        by = bot ? { bot } : {}
      const bad = (m: string) => new Error(`answers ${m}`)
      if (p.answers !== null) {
        if (p.answers.length !== qs.length) throw bad(`must be null or one array per question (${qs.length})`)
        qs.forEach((q, i) => {
          const a = p.answers![i]!
          if (!a.every((x) => x.length > 0 && x.length <= MAX_SEND))
            throw bad(`[${i}] must be an array of non-empty strings of at most ${MAX_SEND} characters`)
          if (!a.length || (!q.multi && a.length > 1))
            throw bad(`[${i}] must hold ${q.multi ? 'one answer at least' : 'one answer'}`)
          const typed = a.filter((x) => !q.options.some((o) => o.label === x)).length // multi: its options and one typed answer
          if (typed > (q.custom ? 1 : 0) || new Set(a).size < a.length)
            throw bad(
              `[${i}] must be among the question's options${q.custom ? ', or one typed answer' : ''}, each once`,
            )
        })
        // A secret answer the agent repeats (its text, a command's output) is redacted like a configured secret, for as
        // long as the chat lives: stored with it, an adapter's idle stop and resume and a hostd restart keep it.
        const secret = qs.flatMap((q, i) => (q.secret ? p.answers![i]! : []))
        for (const x of secret) {
          l.answers = { ...l.answers, [`ANSWER_${Object.keys(l.answers ?? {}).length}`]: x }
          l.secrets = { ...l.secrets, ...l.answers }
        }
        if (secret.length) db.setAnswers(p.session, l.answers!)
      }
      if (ask.dead) {
        // each question, then its answers: what the agent's own call would have got
        const text = p.answers ? qs.map((q, i) => `${q.text}\n${p.answers![i]!.join(', ')}`).join('\n') : ''
        const answers = p.answers && maskAnswers(qs, p.answers)
        const t = await deadReply(p.session, l, { type: 'answered', id: p.id, answers, ...by }, text)
        if (t) await resume({ session: p.session, text: '' }, { told: t })
        return {}
      }
      l.asks.delete(p.id)
      append(p.session, { type: 'answered', id: p.id, answers: p.answers && maskAnswers(qs, p.answers), ...by })
      setStatus(p.session, turnStatus(l))
      ;(await adapter)?.answer?.(p.id, p.answers)
      return {}
    },
  }
  return {
    api,
    turnStatus,
    openAsks,
    deadOf,
    dismissProposal,
    deadReply,
    resume,
    reviewerOf,
    reviewAsk,
    askAway,
    askClosed,
    closedEarly,
    reviewAgain,
    dropAsks,
  }
}
