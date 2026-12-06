import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename, join } from 'node:path'

import { zeroTokens } from '../adapters/turn-usage.ts'
import { usageLimit } from '../adapters/usage-limit.ts'
import { AGENT_TRAITS, canSteerQueued } from '../agents.ts'
import { flights } from '../cache.ts'
import { renamed } from '../ducks.ts'
import type { Lifetime } from '../lifetime.ts'
import { nativeCmd } from '../native-cmd.ts'
import { MAX_SEND } from '../params-schema.ts'
import {
  cleanName,
  canAutoAnswerApproval,
  HostError,
  planOf,
  CODEX_PLAN,
  settled,
  midTurn,
  atWork,
  fitAsk,
  TASK_CMD,
  TEXT_CAP,
  ACTIVITY,
  ASIDE_REPLY,
  REPLY,
  type Account,
  type AdapterEvent,
  type AgentEvent,
  type AgentKind,
  type Params,
  type Result,
  type Session,
  PENDING_ACCOUNT,
  type SessionEvent,
  type SessionStatus,
  bareToolName,
  mcpTrouble,
  type SessionId,
  type ProjectId,
} from '../protocol.ts'
import { decide, ruleText } from '../rules.ts'
import { human } from './approval-review.ts'
import { snippetOf } from './chat-search.ts'
import { titleOf } from './db.ts'
import { checkFiles, createFiles, filesText } from './files.ts'
import { checkpoint, git, removeCheckpoints } from './git.ts'
import { FORKED_EARLIER, forkedEarlier, handoffText, liveEvents } from './handoff.ts'
import { checkImages, createImages } from './images.ts'
import { eventBytes } from './limits.ts'
import { exitOf, killGroup } from './proc.ts'
import { capHead, capRedacted, redactStream } from './redact.ts'
import { createAgent } from './sessions-agent.ts'
import { createAsks } from './sessions-asks.ts'
import { createHandles } from './sessions-handles.ts'
import { createUsageLimits } from './sessions-limits.ts'
import { bgCount, knownAccounts, ref, restartCuts, type Live, type Queued } from './sessions-live.ts'
import { createOutput } from './sessions-output.ts'
import { createMessageQueue } from './sessions-queue.ts'
import { createStarts } from './sessions-starts.ts'
import { createSessionTitles, ordinaryTitleMessage } from './sessions-titles.ts'
import type { Ctx, Deps, Via } from './sessions.ts'
import { recordUsage, settleAccount } from './usage.ts'

const BUSY_EDIT =
  'another ticket_edit of this ticket waits for the user or for its call; edit it again once that one is done'

// Mutable for tests. keep: output kept per run (tail); prompt: of that, what the next send gives the agent.
export const shellLimits = { timeoutMs: 10 * 60_000, keep: 64 << 10, prompt: 16 << 10, killMs: 5_000 }
// An agent with no turn, approval, background task or shell run this long is stopped; the next send resumes it.
// Mutable for tests; read at start.
export const idleLimits = { idleMs: 10 * 60_000, sweepMs: 60_000 }

const KEEP_TASKS = 20

// The live chats (lives): their adapters and events, turns, asks, background tasks, shell runs and titles.
export function createTurns(cx: Deps, mods: () => Ctx) {
  const { db, home, event, settings, scripts, usage, mcp, must, redact, broadcast, blobs } = cx
  const lives = new Map<SessionId, Live>()
  const { agentTitle, cancelTitle, firstTitle, hasOrdinaryMessage, retitle, stopTitles } = createSessionTitles(cx, mods)
  const images = createImages(home)
  const attachments = createFiles(home)
  // the factory's (onItem): a builder chat's open factory_ask, and whether its item waits for the human
  let itemOf: (id: SessionId) => Pick<Session, 'asking' | 'owes'> = () => ({})
  const withTasks = (s: Session): Session => {
    const l = lives.get(s.id),
      ts = l?.tasks,
      bg = bgCount(l),
      open = [...(l?.asks.values() ?? [])].map((a) => a.ev).reverse()
    // Again with today's secrets, as session.events gives them.
    const approval = open.find((e) => e.type === 'approval_request'),
      question = open.find((e) => e.type === 'question'),
      planSeq = open.find((e) => e.type === 'approval_request' && planOf(e) !== undefined)?.seq
    const { feedOff: _, ...row } = s,
      feedOff = mods().feedOff(s)
    // An aside's answer, here alone (a row from the db has none): today's secrets on the whole text, then the cut, as a
    // secret cut in two would no longer match.
    const r = s.aside ? db.asideReply(s.id) : undefined,
      reply = r && { seq: r.seq, text: settings.redactStored(r.text, l?.secrets).slice(0, ASIDE_REPLY) }
    return {
      ...row,
      ...(feedOff && { feedOff }),
      ...(ts?.size && { tasks: [...ts.values()].map((x) => x.task) }),
      ...(bg && { bg }),
      ...(restartCuts(l) && { restartCuts: true as const }),
      ...(l?.stale && l.adapter && (midTurn(s.status) || bg) && { newSettings: true as const }),
      ...(l?.suggestion && { suggestion: l.suggestion }),
      ...(l?.mcp?.length && { mcp: l.mcp }),
      ...(l?.adapter
        && midTurn(s.status)
        && mods().turnStatOf(s.id)?.turn === l.turn && { turnStat: mods().turnStatOf(s.id) }),
      ...msgQueue.view(s, l?.secrets),
      ...(l?.autoStop && s.permission === 'auto' && { autoStop: l.autoStop }),
      ...itemOf(s.id),
      ...(limits.has(s.id) && { limit: limits.of(s) }),
      ...(approval && { approval: settings.redactStored(approval, l?.secrets) }),
      ...(question && { question: settings.redactStored(question, l?.secrets) }),
      ...(planSeq !== undefined && { planSeq }),
      ...(reply && { reply }),
      ...(s.child && mods().waitedOn(s.id) && { child: { ...s.child, wait: true as const } }),
    }
  }

  const live = (id: SessionId) => {
    let l = lives.get(id)
    if (!l) {
      const answers = db.answers(id) // redacted before an agent starts: a revived ask may repeat one
      lives.set(
        id,
        (l = { turn: db.turns(id), startTaken: false, asks: new Map(), ...(answers && { answers, secrets: answers }) }),
      )
    }
    return l
  }

  const removingSessions = flights<{}>()
  // A message's images and files, decoded and checked; the blobs they came in are removed either way.
  const attachmentsOf = (
    p: Pick<Params<'session.send'>, 'images' | 'files'>,
  ): [ReturnType<typeof checkImages>, ReturnType<typeof checkFiles>] => {
    if (!p.images?.length && !p.files?.length) return [[], []]
    const rd = blobs.reader([...(p.images ?? []), ...(p.files ?? [])].flatMap((x) => x.token ?? []))
    try {
      return [checkImages(p.images, rd.take), checkFiles(p.files, rd.take)]
    } finally {
      rd.done()
    }
  }

  // Every adapter-touching path goes through this: a removal stops the adapter and must stay last.
  const liveSession = (id: SessionId) => {
    const s = must(id)
    if (removingSessions.has(id)) throw new Error(`session ${id} is being removed`)
    if (s.archivedAt) throw new Error(`chat ${s.title} is archived; restore it first`)
    return s
  }
  const {
    api: outputApi,
    liveOut,
    outEnd,
    liveText,
    textsEnd,
    bgCall,
    callsEnd,
  } = createOutput(cx, mods, lives, liveSession)

  // append and notify stay synchronous together: session.events reads the backlog and subscribes
  // in one tick, so a subscriber can neither miss nor double-see an event.
  // Each event is redacted once, then its sizes are enforced on the redacted text (adapters cut nothing): tool output,
  // thinking and errors to TEXT_CAP by capHead, which redacts only the head it keeps (the rest of the event apart from
  // them); an approval's input to ASK_CAP (fitAsk). An event that moves Session.replySeq or .activeAt sends the row
  // to every client: only the chat's subscribers get the event.
  const append = (id: SessionId, e: AgentEvent) => {
    const secrets = lives.get(id)?.secrets,
      cap = (x: string) => capHead(x, settings.secretLines(secrets), TEXT_CAP)
    const ask = (r: Extract<AgentEvent, { type: 'approval_request' }>) => {
      const { hidden: _, ...rest } = r // hostd's count, not the agent's
      return { ...rest, ...fitAsk(r.input) }
    }
    const ev = db.appendEvent(
      id,
      e.type === 'tool_result'
        ? { ...redact({ ...e, output: '' }, secrets), output: cap(e.output) }
        : e.type === 'thinking'
          ? { ...redact({ ...e, text: '' }, secrets), text: cap(e.text) }
          : e.type === 'error' || e.type === 'usage_limit'
            ? { ...redact({ ...e, message: '' }, secrets), message: cap(e.message) }
            : e.type === 'notice'
              ? { ...redact({ ...e, text: '' }, secrets), text: cap(e.text) }
              : e.type === 'approval_request'
                ? ask(redact(e, secrets))
                : redact(e, secrets),
    )
    event(ev)
    if (REPLY.has(ev.type) || ACTIVITY.has(ev.type)) broadcast('session', must(id), true)
    return ev
  }
  const limits = createUsageLimits({
    db,
    settings,
    liveSession,
    append,
    images,
    attachments,
    // a limit cleared on an idle chat (dismissed, resumed by hand) lets the queue go: no setStatus comes
    notify: (id) => {
      broadcast('session', must(id))
      if (!limits.has(id)) drainSoon(id)
    },
    before: (id) => lives.get(id)?.ending,
    prepare: (s) => (mods().liveWs(s.workspace.id), notReleased(s)),
    relayOf: (id, relay) => mods().replayRelay(id, relay),
    send: (p, via) => api.send(p, via),
  })
  // A chat's status as a send sees it: a plan or dead asks wait on the human's reply, which ends them.
  const sendStatus = (s: Session): SessionStatus => {
    const l = lives.get(s.id)
    return l && (deadOf(l).length || proposalOf(l)) ? 'idle' : s.status
  }
  const msgQueue = createMessageQueue({
    db,
    redact,
    done: cx.done,
    liveSession,
    append,
    images,
    attachments,
    notify: (id) => broadcast('session', must(id)),
    sendStatus,
    limited: (id) => limits.has(id),
    steers: () => settings.steer(),
    down: () => cx.down,
    send: (p, via) => api.send(p, via),
  })
  // Session.todos from the log as it stands, for events written outside handle (rewind, fork, move, import): the last
  // list not rewound away, none after a clear. true: there is one.
  const syncTodos = (id: SessionId) => {
    const e = liveEvents(db.events(id, 0)).findLast((e) => e.type === 'todos' || e.type === 'cleared')
    db.setTodos(id, e?.type === 'todos' ? e.items : null)
    return e?.type === 'todos'
  }
  const setStatus = (id: SessionId, status: SessionStatus) => {
    db.setStatus(id, status)
    broadcast('session', must(id))
    if (settled(status) && !limits.has(id)) mods().boardSettled(id)
    if (status !== 'working') mods().childNews(id)
    if (status === 'error') msgQueue.pause(id)
    // The queue's trigger: every way to idle passes here (a turn's end, a deny, a dismissed plan, a stop); else a limit's end.
    if (status === 'idle') drainSoon(id)
  }
  function drainSoon(id: SessionId) {
    queueMicrotask(() => {
      try {
        msgQueue.drain(id)
      } catch (e) {
        console.warn(`duckdock hostd: queue: ${(e as Error)?.message ?? e}`)
      }
    })
  }
  // A turn cut short (a stop, hostd's restart) leaves its chat idle, saying why; quiet: no broadcast (startup, no client yet).
  const cutShort = (s: Session, why: string, quiet = false) => {
    if (!midTurn(s.status)) return
    append(s.id, { type: 'error', message: why })
    ;(quiet ? db.setStatus : setStatus)(s.id, 'idle')
  }
  const {
    api: askApi,
    turnStatus,
    openAsks,
    deadOf,
    proposalOf,
    dismissProposal,
    deadReply,
    resume,
    reviewerOf,
    reviewAsk,
    askClosed,
    closedEarly,
    reviewAgain,
  } = createAsks(cx, mods, {
    lives,
    live,
    append,
    setStatus,
    track,
    endTurn,
    setPlan,
    handle,
    cutShort,
    liveSession,
    removingSessions,
    stopShells: (id) => stopShells(id),
    msgQueue,
    turns: { send: (p, via) => api.send(p, via), interrupt: (p) => api.interrupt(p) },
  })
  // What its agent's own TUI resumes, where and by what
  const nativeAt = (s: Session) => {
    const exe = settings.exe(s.agent)
    return { agentSessionId: s.agentSessionId, dir: s.workspace.dir, ...(exe && { exe }) }
  }
  const notReleased = (s: Session) => {
    if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
  }
  const notMidTurn = (s: Session) => {
    if (midTurn(s.status)) throw new Error(`session ${s.id} is working; finish or interrupt the turn first`)
  }

  async function safeCheckpoint(id: SessionId, name: string) {
    try {
      return await checkpoint(must(id).workspace.dir, name, join(home, 'tmp'))
    } catch (e) {
      append(id, { type: 'error', message: `checkpoint ${name} failed: ${(e as Error).message}` })
      return null
    }
  }

  // Live.queued: an ask goes behind the queue, its record kept by its run; it comes up, the record goes
  const queue = (l: Live, ask: string): Queued => {
    const q = { id: ask }
    ;(l.queued ??= []).push(q)
    return q
  }
  const unqueue = (l: Live, q: Queued) => void (l.queued = l.queued?.filter((x) => x !== q))
  function onEvent(id: SessionId, e: AdapterEvent) {
    const l = lives.get(id)
    if (!l) return
    l.last = Date.now()
    const ask = e.type === 'approval_request' || e.type === 'question'
    const q = ask && l.ending ? queue(l, e.id) : undefined
    const run = () => (q && unqueue(l, q), db.has(id) ? handle(id, l, e, q) : undefined)
    // A ticket_edit's question waits for its ticket's read (trackers.ts before), the events after it queued behind. It
    // offers no "always": every edit is asked, so each call is its open question's (trackers.ts).
    if (e.type === 'approval_request' && mcp?.before && bareToolName(e.tool) === 'ticket_edit') {
      const read = mcp.before.bind(mcp),
        { always: _, ...edit } = e,
        rec = q ?? queue(l, e.id)
      ;(l.edits ??= new Set()).add(e.id)
      return track(
        l,
        id,
        (l.ending ?? Promise.resolve())
          // one the agent closed meanwhile needs no read: no hold, its call (if allowed) runs as an unasked one
          .then(() => (rec.closed ? null : read(id, e.input, e.id).catch(() => null)))
          .then((before) => {
            unqueue(l, rec)
            if (!db.has(id)) return
            // closed meanwhile: logged without the read, which may show the ticket after its edit
            if (rec.closed) return handle(id, l, edit, rec)
            if (before !== 'busy') return handle(id, l, before ? { ...edit, before } : edit)
            // another edit of that ticket is open here: its call must be the one that comes, so this one is refused unasked
            void l.adapter?.then((a) => a.approve(e.id, 'deny', BUSY_EDIT))
            append(id, { type: 'error', message: `ticket_edit refused: ${BUSY_EDIT}` })
          }),
      )
    }
    // an open ask the agent closed closes at once: queued, a human's answer meanwhile would log a decision not taken
    const atOnce = e.type === 'ask_closed' && (l.asks.has(e.id) || !!l.reviewing?.has(e.id))
    // a close of a queued ask goes on the first of its id not closed yet; one of no ask here (answered, dropped) is
    // nobody's
    const rec = e.type === 'ask_closed' && !atOnce ? l.queued?.find((x) => x.id === e.id && !x.closed) : undefined
    if (rec && e.type === 'ask_closed') {
      rec.closed = { allowed: !!e.allowed }
      // a ticket_edit the agent's side allowed: its call may come while its read runs (trackers.ts decided); its record
      // still logs the allow when it comes up, a stop between or not
      if (e.allowed && l.edits?.has(e.id)) mcp?.decided?.(id, e.id, true)
    }
    if (e.type === 'error' && e.hold && db.has(id)) msgQueue.pause(id) // at once, though a turn's end is on its way
    if (l.ending && !atOnce) track(l, id, l.ending.then(run))
    else {
      const r = run()
      if (r) track(l, id, r)
    }
  }
  // A failure is logged, never kept: the next send must not inherit it.
  // The chat then shows error rather than working forever.
  function track(l: Live, id: SessionId, p: Promise<void>) {
    const q: Promise<void> = p
      .catch((e) => {
        console.warn(`duckdock hostd: ${(e as Error)?.message ?? e}`)
        try {
          if (db.has(id)) setStatus(id, 'error')
        } catch {} // the db closed meanwhile
      })
      .then(() => {
        if (l.ending === q) l.ending = undefined
      })
    l.ending = q
  }

  // q: a queued ask's record (Live.queued), the agent's close of it with it
  function handle(id: SessionId, l: Live, e: AdapterEvent, q?: Queued): Promise<void> | void {
    if (l.instance) syncAgentId(id, l, l.instance)
    if (e.type === 'turn_started') {
      const { status } = must(id)
      if (!midTurn(status)) startTurn(id)
      return
    }
    if (e.type === 'turn_complete') return endTurn(id, e)
    if (e.type === 'ask_closed') return askClosed(id, l, e.id, !!e.allowed)
    if (e.type === 'usage_limit') return hitLimit(id, l, e)

    // A warning once a chat: each agent start says its config's again.
    if (e.type === 'notice' && e.kind === 'warning') {
      const text = capHead(e.text, settings.secretLines(l.secrets), TEXT_CAP)
      if (db.events(id, 0).some((x) => x.type === 'notice' && x.kind === 'warning' && x.text === text)) return
    }
    if (e.type === 'usage') return usage(must(id).agent, e)
    if (e.type === 'context') {
      const { type: _, ...c } = e
      db.setContext(id, c)
      return broadcast('session', must(id))
    }
    if (e.type === 'task') {
      const ts = (l.tasks ??= new Map())
      const task = redact(e.task, l.secrets)
      if (task.command) task.command = capRedacted(task.command, (x) => x, TASK_CMD, 'head')
      const was = ts.get(e.task.id),
        out = e.outputFile ?? was?.out
      const rev = (was?.task.outputRev ?? 0) + Number(!!was && out !== was.out)
      if (rev) task.outputRev = rev
      ts.set(e.task.id, { task, out })
      if (task.status !== 'running') mods().bgEnded(id)
      const ended = [...ts.values()].filter((x) => x.task.status !== 'running')
      for (const x of ended.slice(0, Math.max(0, ended.length - KEEP_TASKS))) ts.delete(x.task.id)
      return broadcast('session', must(id))
    }
    if (e.type === 'background') {
      if (l.bgLive === e.live) return
      l.bgLive = e.live
      if (!e.live) mods().bgEnded(id)
      return broadcast('session', must(id)) // Session.bg
    }
    if (e.type === 'title') return agentTitle(id, e.title, l.secrets)
    if (e.type === 'mcp') {
      // the name as the agent knows it (Restart and Sign in send it back); its error redacted and cut
      const now = mcpTrouble(e.servers).map((x) =>
        x.error ? { ...x, error: capRedacted(x.error, (v) => redact(v, l.secrets), 500, 'head') } : x,
      )
      if (JSON.stringify(now) === JSON.stringify(l.mcp ?? [])) return
      l.mcp = now.length ? now : undefined
      return broadcast('session', must(id))
    }
    if (e.type === 'suggestion') {
      l.suggestion = redact(e, l.secrets).text
      return broadcast('session', must(id))
    }
    if (e.type === 'plan') return setPlan(id, e.on)
    if (e.type === 'exit') {
      const limit = usageLimit(e.message)
      if (limit && midTurn(must(id).status)) {
        hitLimit(id, l, limit)
        void stopAdapter(id, 'exited')
        return endTurn(id)
      }
      append(id, { type: 'error', message: e.message })
      setStatus(id, 'error')
      void stopAdapter(id, 'exited') // next send resumes a fresh process
      return
    }
    if (e.type === 'approval_request') {
      // Its patterns and paths are what allowing grants, never cut (fitAsk): one too large to show whole is refused.
      const n = Buffer.byteLength(JSON.stringify({ ...e, ...fitAsk(redact(e, l.secrets).input) })) + 100 // 100: session, seq, ts
      if (n > eventBytes()) {
        void l.adapter?.then((a) => a.approve(e.id, 'deny'))
        return void append(id, {
          type: 'error',
          message: `${e.tool} asked for approval with a scope too large to show (${(n / (1 << 20)).toFixed(1)} MB): denied`,
        })
      }
      if (q?.closed) return closedEarly(id, l, e, q.closed.allowed)
      const ours = canAutoAnswerApproval(e)
      const v = ours
        ? decide(
            Object.values(settings.effective(must(id).workspace.projectId).permissions?.rules ?? {}),
            e.tool,
            e.input,
          )
        : undefined
      if (v && v.decision !== 'ask') {
        const rule = ruleText(v.rule),
          d = v.decision
        append(id, e)
        append(id, {
          type: 'approval_resolved',
          id: e.id,
          decision: d,
          by: 'rule',
          rule,
          ...(v.rule.why && { message: v.rule.why }),
        })
        const why = `denied by the human's rule "${rule}"${v.rule.why ? `: ${v.rule.why}` : ''}`
        return void l.adapter?.then((a) => a.approve(e.id, d, d === 'deny' ? why : undefined))
      }
      // An auto chat's reviewer answers what no rule matched (approval-review.ts): a rule's ask is the human's. The ask
      // stays out of the log till it does, then its allow or deny goes there with the call, its ask (or none in time)
      // on to the human.
      const gate = ours && !e.review && !v ? reviewerOf(id, l) : undefined
      if (gate) return void reviewAsk(id, l, e, gate).catch(() => {}) // hostd stopping: the db gone
    }
    if (e.type === 'question') {
      // One no client could answer (an all-hidden form, no options and no typed answer) is declined, not shown.
      if (!e.questions.length || e.questions.some((q) => !q.options.length && !q.custom)) {
        void l.adapter?.then((a) => a.answer?.(e.id, null))
        return void append(id, {
          type: 'error',
          message: 'the agent asked a question with nothing to answer: declined',
        })
      }
      const n = Buffer.byteLength(JSON.stringify(redact(e, l.secrets))) + 100
      if (n > eventBytes()) {
        void l.adapter?.then((a) => a.answer?.(e.id, null))
        return void append(id, {
          type: 'error',
          message: `the agent asked a question too large to show (${(n / (1 << 20)).toFixed(1)} MB): declined`,
        })
      }
      if (q?.closed) return closedEarly(id, l, e, q.closed.allowed)
    }
    if (e.type === 'output') return liveOut(id, e.id, e.chunk, l.secrets)
    if (e.type === 'delta') {
      if (settings.stream()) return liveText(id, l, e)
      // off: its block ends and stays ended, so a later on never shows it from its middle
      return void (textsEnd(l, { id: e.id }), (l.textsDone ??= new Set()).add(e.id))
    }
    if (e.type === 'assistant_text' || e.type === 'thinking')
      textsEnd(l, { kind: e.type === 'assistant_text' ? 'text' : 'thinking', parent: e.parent })
    if (e.type === 'tool_result') textsEnd(l, { parent: e.id }) // a sub-agent's end
    if (e.type === 'tool_call') textsEnd(l, { id: e.id }) // a call whose input streamed as text (claude's plan file)
    // it starts over: its next delta starts the block again, whole, and clients drop what they have
    if (e.type === 'notice' && e.kind === 'retry')
      for (const [k, x] of l.texts ?? []) (clearTimeout(x.timer), l.texts!.delete(k))
    if (e.type === 'pending') return broadcast('pending', { session: id, id: e.id, name: e.name })
    if (e.type === 'artifact' && !settings.artifactsOn()) return // the Labs' artifacts off: no Claude Doc on the list
    if (e.type === 'tool_result' && !bgCall(l, e.id)) outEnd(l, e.id) // a background task's call streams on
    const cuts = restartCuts(l)
    if (e.type === 'tool_result') (l.calls?.delete(e.id), l.subs?.delete(e.id))
    if (e.type === 'tool_call') (l.calls ??= new Set()).add(e.id)
    if (e.type === 'tool_call' && (e.kind === 'edit' || e.kind === 'shell')) (l.editCalls ??= new Set()).add(e.id)
    if (e.type === 'tool_result' && l.editCalls?.delete(e.id)) mods().turnEdited(id, l.turn)
    const ev = append(id, e)
    if (restartCuts(l) !== cuts) broadcast('session', must(id)) // a call began or ended beside a wait on the human
    if (e.type === 'todos' || e.type === 'cleared') {
      // Session.todos: the latest list, none after a clear
      db.setTodos(id, e.type === 'todos' ? redact(e, l.secrets).items : null)
      return broadcast('session', must(id))
    }
    if (ev.type === 'approval_request' || ev.type === 'question') {
      l.asks.set(ev.id, { qs: e.type === 'question' ? e.questions : null, ev })
      setStatus(id, turnStatus(l))
    }
  }

  function hitLimit(id: SessionId, live: Live, e: Extract<AdapterEvent, { type: 'usage_limit' }>) {
    if (live.limitHit || !midTurn(must(id).status)) return
    live.limitHit = true
    limits.hit(id, e, live.retrySeq)
  }

  async function endTurn(id: SessionId, completed?: Extract<AdapterEvent, { type: 'turn_complete' }>) {
    const { costUsd, model, usage: use, proposal, native } = completed ?? {}
    const l = live(id)
    const accP = l.account,
      started = l.started // this turn's: a restart during the awaits below sets the next one's
    l.asks.clear()
    l.interrupted = undefined
    l.reviewing?.clear() // a review under way: its answer goes nowhere, the turn's asks went with it
    callsEnd(l)
    l.editCalls = undefined
    l.subs = undefined // its calls ended with it: a subagent still running is its task
    mods().turnEnded(id)
    const { agent } = must(id)
    // Written first, before any await: a chat removed during the end checkpoint must keep its usage.
    // Every turn gets a row, so its session and message count; one without usage has no tokens.
    const s = db.get(id)!
    const rows = use?.length ? use : [{ model: model ?? 'unknown', tokens: zeroTokens(), costUsd }]
    const ws = s.workspace,
      p = db.project(ws.projectId),
      turn = l.turn,
      agentSession = s.agentSessionId ?? id
    // The row is written with the turn's end; an account still resolving (claude's status runs a process) is PENDING_ACCOUNT
    // there until it is known (a hostd stopped first: its next start resolves it).
    const unknown: Account = { id: 'unknown', agent, kind: 'other' }
    const known = accP && knownAccounts.get(accP)
    try {
      recordUsage(db.raw, {
        agent,
        agentSession,
        turn,
        ts: Date.now(),
        started,
        sessionId: id,
        project: p
          ? { id: p.id, name: p.name, path: p.path }
          : { id: null, name: basename(ws.repoPath), path: ws.repoPath },
        workspaceName: ws.name,
        title: s.title,
        cwd: ws.dir,
        branch: ws.branch,
        account: known || (accP ? { id: PENDING_ACCOUNT, agent, kind: 'other' } : unknown),
        assumed: false,
        source: 'live',
        usage: rows,
      })
    } catch (e) {
      console.warn(`duckdock hostd: usage not recorded: ${(e as Error)?.message ?? e}`) // the turn ends regardless
    }
    const end = await safeCheckpoint(id, ref(id, l.turn, 'end'))
    let diffstat
    if (end && l.startTaken) {
      diffstat = await mods()
        .turnDiff(ws, id, l.turn)
        .then(
          (d) => d.stat,
          () => undefined,
        )
    }
    if (!db.get(id)) return
    if (proposal) {
      const request = {
        type: 'approval_request',
        id: proposal.id,
        tool: CODEX_PLAN,
        input: { plan: proposal.text },
      } as const
      const shown = redact(request, l.secrets)
      if (
        must(id).plan
        && !fitAsk(shown.input).hidden
        && Buffer.byteLength(JSON.stringify(shown)) + 100 <= eventBytes()
      ) {
        const ev = append(id, request)
        if (ev.type === 'approval_request') l.asks.set(ev.id, { ev, qs: null })
      } else append(id, { type: 'assistant_text', text: proposal.text })
    }
    if (!l.limitHit && limits.has(id)) limits.clear(id, false)
    // A turn that ends on an error (its last reply) failed: the queue waits for the human. One the agent got past
    // (more text after it) did not. ponytail: read from the log, not a flag of each adapter's.
    const began = db.lastEvent(id, 'turn_start')?.seq ?? 0
    if (db.events(id, began).findLast((e) => REPLY.has(e.type))?.type === 'error') msgQueue.pause(id)
    append(id, {
      type: 'turn_end',
      turn,
      costUsd,
      diffstat,
      model,
      ...(use?.length && { usage: use }),
      ...(known && { account: known.id }),
      ...(native && { native }),
    })
    l.retrySeq = undefined
    setStatus(id, l.asks.size ? 'needs-approval' : 'idle')
    mods().queueDiff(must(id).workspace.id)
    if (accP && !known) {
      void accP
        .catch(() => unknown)
        .then((a) => {
          try {
            settleAccount(db.raw, a, { agentSession, turn })
          } catch (e) {
            console.warn(`duckdock hostd: usage account not set: ${(e as Error)?.message ?? e}`) // stays pending: the next start
          }
        })
    }
  }

  // Session.plan: as the agent leaves it, or an approved dead plan (deadApprove).
  function setPlan(id: SessionId, on: boolean) {
    const opts = db.sessionOpts(id)
    if (!!opts.plan === on) return
    if (on) opts.plan = true
    else delete opts.plan
    db.setSessionOpts(id, opts)
    broadcast('session', must(id))
  }

  function startTurn(id: SessionId) {
    const l = live(id)
    l.turn = db.turns(id) + 1
    l.limitHit = false
    l.suggestion = undefined // the broadcast of the turn's status carries its clear
    l.startTaken = false
    l.started = Date.now()
    l.calls = l.subs = undefined // a cut turn's calls ended with it
    append(id, { type: 'turn_start', turn: l.turn })
    setStatus(id, 'working')
  }

  // A spawn failure (missing secret) surfaces where the agent starts.
  const secretsOf = (a: AgentKind, project: ProjectId, o: object) => {
    try {
      return settings.spawn(a, project, o).secrets
    } catch {
      return {}
    }
  }

  const {
    api: agentApi,
    configuring,
    adapterFor,
    stopAdapter,
    resetAgent,
    syncAgentId,
    nativeFork,
    nameAgent,
    retrust,
    secretsNow,
    trustMoved,
    dropHook,
    RESTARTS,
  } = createAgent(cx, mods, {
    lives,
    live,
    append,
    onEvent,
    hitLimit,
    endTurn,
    setStatus,
    safeCheckpoint,
    callsEnd,
    liveSession,
    secretsOf,
  })
  const { api: handlesApi, heldIn, handleIn, rehome, fromHub, syncHandle } = createHandles(cx, mods)
  const { api: startsApi, newId } = createStarts(cx, mods, {
    lives,
    live,
    append,
    liveSession,
    syncTodos,
    adapterFor,
    attachmentsOf,
    firstTitle,
    heldIn,
    handleIn,
    fromHub,
    syncHandle,
    turns: {
      send: (p, via) => api.send(p, via),
      remove: (p) => api.remove(p),
      restore: (p) => api.restore(p),
      pending: (id) => api.pending(id),
    },
  })

  // session.shell, see protocol.ts.
  function runShell(p: Params<'session.shell'>): Result<'session.shell'> {
    const s = liveSession(p.session)
    notReleased(s)
    const w = mods().liveWs(s.workspace.id)
    const cwd = mods().dirOf(w)
    // The client reads the output, so no secret goes in: the project env less entries using one (as setup gets).
    // The agent's secrets are still redacted, in case one reached the output another way.
    const { env } = settings.scriptEnv(w.projectId, false)
    const secrets = secretsOf(s.agent, w.projectId, db.sessionOpts(s.id))
    const shell = settings.shell(w.projectId)
    const l = live(s.id)
    const id = randomBytes(4).toString('hex')
    const command = redact(p.command, secrets)
    append(s.id, { type: 'shell', id, command })
    const child = spawn(shell, ['-lc', p.command], {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    })
    const { keep } = shellLimits
    // Redacted as it streams (redact.ts), so only redacted text is ever cut.
    let out = '',
      cut = false,
      failed = ''
    const take = redactStream(
      () => settings.secretLines(secrets),
      (d) => {
        out += d
        if (out.length > 2 * keep) ((out = capRedacted(out, (x) => x, keep, 'tail', '')), (cut = true))
      },
    )
    for (const st of [child.stdout!, child.stderr!])
      st.setEncoding('utf8')
        .on('data', take)
        .on('data', (d: string) => liveOut(s.id, id, d, secrets))
    child.on('error', (e) => (failed = e.message))
    const kill = (sig: NodeJS.Signals) => killGroup(child.pid!, sig)
    const stop = () => {
      kill('SIGTERM')
      setTimeout(() => kill('SIGKILL'), shellLimits.killMs).unref()
    }
    const timer = setTimeout(
      () => (take(`\n[stopped after ${shellLimits.timeoutMs / 60_000} min]\n`), stop()),
      shellLimits.timeoutMs,
    )
    ;(l.shells ??= new Map()).set(id, stop)
    // Recorded as a script's group is: the next start kills it if this hostd dies first (scripts.ts reap).
    const release = child.pid ? scripts.track(child.pid) : () => {}
    const closed = new Promise<number | null>((res) => child.on('close', (code) => res(code)))
    void (child.pid ? exitOf({ pid: child.pid, exited: closed }, true) : closed).then((code) => {
      clearTimeout(timer)
      outEnd(l, id)
      l.shells?.delete(id)
      take(failed && `${failed}\n`, true)
      if (out.length > keep) ((out = capRedacted(out, (x) => x, keep, 'tail', '')), (cut = true))
      if (cx.down) return // a stopping hostd: the next start ends it (and reaps the group, if it outlived the stop)
      release()
      if (!db.has(s.id)) return
      const exitCode = failed ? null : code
      append(s.id, { type: 'shell_end', id, output: out, exitCode, ...(cut && { cut }) })
      ;(l.ran ??= []).push({ command, output: out, exitCode })
    })
    return { id }
  }
  // The shell runs for a send's text, as Claude Code's bash mode gives them.
  const bashText = (ran: NonNullable<Live['ran']>) =>
    ran
      .map((r) => {
        const o = r.output.length > shellLimits.prompt ? `…${r.output.slice(-shellLimits.prompt)}` : r.output
        return `<bash-input>${r.command}</bash-input>\n<bash-stdout>${o}</bash-stdout>${r.exitCode === 0 ? '' : `\n<bash-exit-code>${r.exitCode ?? 'killed'}</bash-exit-code>`}`
      })
      .join('\n')

  // The idle stop, started by createSessions once the startup cleanup ran.
  const sweep = (life: Lifetime) =>
    life.every(
      idleLimits.sweepMs,
      () => {
        const now = Date.now()
        for (const [id, l] of lives) {
          if (!l.instance || l.ending || l.asks.size || l.shells?.size || now - (l.last ?? now) < idleLimits.idleMs)
            continue
          if (bgCount(l)) continue
          const s = db.get(id)
          if (!s || !settled(s.status)) continue
          // A restart retrust deferred for background tasks: this stop is it.
          const deferred = l.retrustSaid && trustMoved(s, l)
          l.retrustSaid = false
          void stopAdapter(id, 'idle').then(() => deferred && append(id, { type: 'error', message: RESTARTS }))
        }
      },
      { unref: true },
    )

  const stopShells = (id: SessionId) => lives.get(id)?.shells?.forEach((stop) => stop())
  // session.rewind's and session.fork's seq: one of the chat's events, at most max, not rewound away.
  const eventAt = (s: Session, seq: unknown, max: number) => {
    const n = seq as number
    if (!Number.isSafeInteger(n) || n < 1 || n > max)
      throw new Error(`seq must be an event of session ${s.id}${max < s.lastSeq ? ' before its last' : ''}`)
    if (!liveEvents(db.events(s.id, 0)).some((e) => e.seq === n))
      throw new Error(`event ${n} of session ${s.id} was rewound away`)
  }

  const subchatsOf = (id: SessionId) => db.list().filter((c) => c.parent === id)
  const liveSecrets = (id: SessionId) => lives.get(id)?.secrets
  const bgOf = (id: SessionId) => bgCount(lives.get(id))
  // A chat's stored files: its images and its attachments (a gone worktree dir: nothing to drop). One owner for remove
  // and the prune.
  const dropFiles = (s: Session) => {
    images.drop(s.id)
    attachments.drop(s.workspace.dir, s.id)
  }
  // The agent's own subagents that run now (sessions-peers.ts subagentWhy): the starts the check allowed with no result
  // yet (subs), and its agent tasks that run (claude's background Agent and Workflow, codex's sub-agents), each once:
  // a task of an allowed call is that call. A tool call the check has not seen is not counted (claude stores each call of
  // a message before its hooks run). but: the call being checked again.
  const nativeRunning = (id: SessionId, but?: string) => {
    const l = lives.get(id),
      tasks = [...(l?.tasks?.values() ?? [])].filter((x) => x.task.kind === 'agent' && x.task.status === 'running')
    const calls = new Set(l?.subs)
    calls.delete(but ?? '')
    for (const x of tasks) if (x.task.tool) calls.delete(x.task.tool)
    return tasks.length + calls.size
  }
  // Holds an allowed start as running, in the check's own tick: a parallel check counts it.
  const holdSub = (id: SessionId, call: string) => {
    const l = lives.get(id)
    if (l) (l.subs ??= new Set()).add(call)
  }
  const shellsOf = (id: SessionId) => lives.get(id)?.shells?.size ?? 0
  // stopAll's share: every shell and agent stopped, then the event handling under way waited for.
  async function stopTurns() {
    stopTitles()
    for (const id of lives.keys()) stopShells(id)
    await Promise.all([...lives.keys()].map((id) => stopAdapter(id, 'hostd')))
    // An event's handling under way (a turn's end awaits its checkpoint) still writes the DB, and may queue a diff.
    // oxlint-disable-next-line typescript/await-thenable -- `ending` is optional; Promise.all takes undefined
    await Promise.all([...lives.values()].map((l) => l.ending))
  }

  const api = {
    secrets: (id: SessionId) => lives.get(id)?.secrets ?? {}, // the chat's resolved ones, as its events are redacted with
    list: () => db.list().map(withTasks),
    // The live chat's account, as its adapter's start resolves it; none before its first start.
    account: (id: SessionId) => lives.get(id)?.account,
    onItem: (f: typeof itemOf) => void (itemOf = f),
    touch: (id: SessionId) => void (db.has(id) && broadcast('session', must(id))), // its row again: its asking changed
    // Chats a hostd replace would cut short: a turn under way, or background work.
    busy: () => db.list().map(withTasks).filter(atWork).length,

    // session.rewind, see protocol.ts.
    async rewind(p: Params<'session.rewind'>) {
      await lives.get(p.session)?.ending
      const s = liveSession(p.session)
      notReleased(s)
      notMidTurn(s)
      mods().notDelivering(s)
      eventAt(s, p.seq, s.lastSeq - 1)
      msgQueue.clear(s.id, false) // written after the point it rewinds to
      const stopped = stopAdapter(s.id, 'rewound') // drops the adapter before its first await: a send from here on starts afresh
      resetAgent(s.id)
      limits.clear(s.id, false)
      append(s.id, { type: 'rewound', to: p.seq })
      syncTodos(s.id)
      await stopped
      return api.changed(s.id)
    },
    // via: hostd's own (Via); a relay's send the agent never took rejects. still is asked after the awaits below.
    // queue: queued while msgQueue.holds, at once and again at the commit below (a turn may have begun meanwhile).
    async send(
      p: Params<'session.send'>,
      { relay, still, origin, handed, told, exitPlan, limit, queue, calm, fromQueue, receipt }: Via = {},
    ) {
      await configuring.get(p.session)?.catch(() => {}) // an agent switch under way: this goes to the agent it leaves
      await lives.get(p.session)?.ending // lives.get: no entry for an id liveSession has not checked
      const checked = () => {
        const s = liveSession(p.session)
        mods().liveWs(s.workspace.id)
        notReleased(s)
        if (p.text.length > MAX_SEND)
          throw new Error(`message too long (${p.text.length} characters, at most ${MAX_SEND})`)
        const [pics, docs] = attachmentsOf(p)
        // A slash command is sent alone: context in its text would become its arguments (a template may run them).
        // After told it is plain text: told must reach the agent now.
        const cmd = (!told || !!limit?.replay) && p.text.startsWith('/')
        if (cmd && (pics.length || docs.length)) throw new Error('a slash command takes no images or files')
        return { s, pics, docs, cmd }
      }
      if (queue && msgQueue.holds(p.session)) {
        const { s, pics, docs } = checked()
        return msgQueue.enqueue(s, p, pics, docs, calm)
      }
      // Sent while dead asks wait: they are declined; after what was answered, if any, it resumes the cut turn, else
      // their turn ends and this starts the next.
      const d = lives.get(p.session)
      if (d && deadOf(d).length) {
        liveSession(p.session)
        const t = await deadReply(p.session, d)
        if (t) return resume(p, { relay, still, origin, told: t, fromQueue })
      }
      const { s, pics, docs, cmd } = checked()
      const l = live(s.id)
      // The first send after a workspace.switch tells the agent its files changed under it.
      const sw = db.lastEvent(s.id, 'branch_switch')
      const lastTurn = l.ctxSince ?? db.lastEvent(s.id, 'turn_start')?.seq ?? 0
      const note =
        sw && sw.seq > lastTurn
          ? `[duckdock: the workspace was switched from branch ${sw.from ?? '(detached HEAD)'} to ${sw.to}; files changed]`
          : ''
      // The first send after a move, rewind or fork: the agent starts without the chat's context, so it gets the transcript.
      const fresh = (['moved', 'rewound', 'forked'] as const)
        .map((k) => db.lastEvent(s.id, k))
        .filter((e) => e && e.seq > lastTurn)
      // A fork's transcript is its source agent's, which a configure may have changed since.
      const forked = db.lastEvent(s.id, 'forked')
      const by = forked && forked.seq > lastTurn ? forked : undefined
      // A relay sent again (sessions-peers.ts redrive) after a cut send stored it: the context it went with, again.
      const again = relay ? db.events(s.id, 0).findLast((e) => e.type === 'user' && e.relay === relay.id) : undefined
      // Shell runs ended since the last send; ones ending while this awaits wait for the next.
      const ran = (l.ran ??= []),
        took = ran.length,
        bash = bashText(ran)
      // A running agent's secrets are those in its env; else the ones it will start with, resolved before the message
      // is stored (one that can't be fails the send here, as adapterFor would).
      await retrust(s) // trust changed since the agent started (revoked, or the file edited)
      if (!l.adapter)
        l.secrets = secretsNow(l, settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id)).secrets)
      // Stored events were redacted with the secrets of their time; redact again with today's, the source agent's too.
      const secrets = by
        ? { ...secretsOf(by.agent, s.workspace.projectId, db.sessionOpts(s.id)), ...l.secrets }
        : l.secrets
      // The agent gets the context as it is stored: a redelivery sends that text again.
      const reused = limit?.replay?.context ?? (again?.type === 'user' ? again.context : undefined)
      // A fork's agent that stayed its source's goes on in a fork of that agent's own session: no transcript. Decided
      // once: a user event since the fork (a command's, before a restart) keeps its outcome, and forks none again.
      const since = () => by && db.events(s.id, by.seq).findLast((e) => e.type === 'user')
      const tried =
        !since()
        && reused === undefined
        && by?.agent === s.agent
        && fresh.every((e) => e!.type === 'forked')
        && ((await (l.forking ??= nativeFork(s))) ?? null) === (db.get(s.id)?.agentSessionId ?? false) // still the chat's
      const prior = since() // after the await: a send at once may have stored the outcome
      const forkNow = tried && !prior
      const native = forkNow || (prior?.type === 'user' && !!prior.native)
      const context =
        reused
        ?? (fresh.length && !native
          ? redact(
              handoffText({
                agent: by?.agent ?? s.agent,
                model: by ? by.model : s.model,
                events: settings.redactStored(db.events(s.id, 0), secrets),
                status: await git(mods().dirOf(s.workspace), ['status', '--short']).catch(() => null),
                notes: [bash, told].filter(Boolean).join('\n\n'),
                follows: cmd ? 'command' : p.text ? 'text' : undefined,
                earlier: fresh.some((e) => e!.type !== 'moved'),
              }),
              secrets,
            )
          : native
              && forkedEarlier(
                by!.at,
                db.has(by!.from)
                  ? Math.max(
                      db.lastEvent(by!.from, 'turn_start')?.seq ?? 0,
                      db.lastEvent(by!.from, 'turn_end')?.seq ?? 0,
                    )
                  : undefined,
              )
            ? [FORKED_EARLIER, note, bash, told].filter(Boolean).join('\n\n') // the files are newer than its session
            : undefined)
      // The snapshots of the tags of the human's own text, for its new send only, stored with it: a redelivery (a limit's
      // replay) sends the stored context, none if it had none. A command, a relay and a wake get none. A plan's hand-off:
      // the tags of the human's comment after the plan only.
      const own = handed ? (handed.planComment ?? '') : p.text
      const tagged = own && !limit?.replay && !cmd && !origin && !relay ? await mods().refsText(s, own) : ''
      const ctx = [context ?? [note, bash, told].filter(Boolean).join('\n\n'), tagged].filter(Boolean).join('\n\n')
      const kept = tagged ? ctx : context
      const steers = AGENT_TRAITS[s.agent].steersCommand
      if (liveSession(s.id).agent !== s.agent) throw new Error(`chat ${s.title} changed its agent; send again`)
      // The commit: from here to startTurn nothing awaits, so the queue's decision holds.
      if (still && !still()) return {}
      if (queue && msgQueue.holds(s.id)) return msgQueue.enqueue(s, p, pics, docs)
      if (fromQueue?.steer && !canSteerQueued({ agent: s.agent, status: sendStatus(must(s.id)) }))
        throw new HostError('busy', `${s.agent} takes a message after its turn`)
      limits.beforeSend(must(s.id), { limit, origin, relay, told })
      dismissProposal(s.id, l) // after still: a dropped send leaves the plan open
      // Images are kept as sent (not redacted); the text is, by append. A queued row's are stored already.
      const row = fromQueue?.row
      const { refs, images: imgs } = row
        ? { refs: row.images ?? [], images: images.load(s.id, row.images ?? []) }
        : images.store(s.id, pics)
      const stored = row
        ? { refs: row.files ?? [], paths: attachments.materialize(mods().dirOf(s.workspace), s.id, row.files ?? []) }
        : attachments.store(mods().dirOf(s.workspace), s.id, docs)
      // Its rid done with its user event: a retry gets {} and sends nothing, the agent's receipt or not (at least once
      // is hostd's own resend, sessions-peers.ts redrive). Only told, no text: no user event.
      const said: AgentEvent = {
        type: 'user',
        text: p.text,
        // what went to the agent before text; a command's waits for the next send but where the agent steers it in
        ...(kept && (!cmd || steers) && { context: kept }),
        ...(forkNow && { native: s.agent }),
        ...(refs.length && { images: refs }),
        ...(stored.refs.length && { files: stored.refs }),
        ...(relay && { relay: relay.id }),
        ...(origin && { origin }),
        ...handed,
      }
      let ev: SessionEvent | undefined
      db.raw.transaction(() => {
        if (row) db.dequeue(s.id, row.id) // still saw it: no await since
        if (!limit?.replay && (p.text || !told)) ev = append(s.id, said)
        if (p.rid) cx.done(p.rid, {})
      })()
      fromQueue?.handed()
      if (human(said)) mods().holdNews(s.id, false)
      if (!told && human(said)) reviewAgain(s.id, l) // the human's own words start the reviewer again
      if (human(said) && must(s.id).title === s.workspace.name && !db.renamed(s.id)) {
        if (AGENT_TRAITS[s.agent].autoTitle) {
          if (ev && !cmd && ordinaryTitleMessage(said) && !hasOrdinaryMessage(s.id, ev.seq))
            firstTitle(s.id, p.text, l.secrets)
        } else {
          const title = titleOf(redact(p.text, l.secrets))
          if (title) retitle(s.id, title)
        }
      }
      const mid = midTurn(must(s.id).status)
      if (!mid) startTurn(s.id) // read again: dismissProposal set it after s was read
      if (!mid) l.retrySeq = limit?.replay?.seq ?? (ev?.type === 'user' && ev.text === p.text ? ev.seq : undefined)
      const a = await adapterFor(native ? must(s.id) : s) // must: with the fork's agent session id
      l.ctxSince = undefined
      // a command's run holds the context for the next send; a reused context has none of these runs: they go with the next
      if (!(cmd && ctx && !steers) && !reused) l.ran = l.ran!.slice(took)
      // got: the agent took the text (Adapter.send); a failure is the adapter's to report, a relay's to wait on.
      const got =
        !cmd || !ctx
          ? a.send(
              [ctx, p.text, filesText(stored.paths)].filter(Boolean).join('\n\n'),
              imgs.length ? imgs : undefined,
              exitPlan,
            )
          : // codex steers it into the command's turn. opencode runs a command fire-and-forget (a steer could overtake
            // it and open the turn itself) and claude would queue it as a turn of its own, with no user message: the
            // context waits for the next plain send. ponytail: held in memory; a hostd restart drops it.
            !steers
            ? ((l.ctxSince = lastTurn), a.send(p.text))
            : Promise.all([a.send(p.text), a.send(ctx)])
      if (relay) (await got, relay.sent())
      else if (limit || fromQueue || receipt) await got // a queued one's failure pauses its queue (sessions-queue.ts deliver)
      else void Promise.resolve(got).catch(() => {})
      return {}
    },

    ...askApi,
    ...agentApi,
    ...handlesApi,
    ...startsApi,
    ...outputApi,
    ...limits.api,
    ...msgQueue.api,
    async compact(p: Params<'session.compact'>) {
      await lives.get(p.session)?.ending
      let s = liveSession(p.session)
      if (limits.has(s.id)) throw new HostError('busy', 'chat is waiting after a usage limit')
      if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
      if (!s.context) throw new Error(`session ${s.id} has no context to compact yet`)
      const a = await adapterFor(s)
      if (!a.compact) throw new Error(`${s.agent} cannot compact a session`)
      s = liveSession(p.session) // re-read after the start: a send may have begun a turn meanwhile
      if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
      append(s.id, { type: 'user', text: '/compact' })
      startTurn(s.id)
      a.compact()
      return {}
    },

    // Asks a running agent; starts one only for an idle chat, and quietly. One without commands (AGENT_TRAITS): nothing spawned.
    async commands(p: Params<'session.commands'>) {
      await configuring.get(p.session)?.catch(() => {}) // as send: never start the agent a configure leaves
      const s = liveSession(p.session)
      const running = lives.get(s.id)?.adapter
      if (!AGENT_TRAITS[s.agent].commands || (!running && (s.status !== 'idle' || lives.get(s.id)?.quietFailed)))
        return { commands: [] }
      const a = await (running ?? adapterFor(s, true)).catch(() => ((live(s.id).quietFailed = true), null))
      return { commands: (await a?.commands?.()) ?? [] }
    },

    shell: runShell,

    async interrupt(p: Params<'session.interrupt'>) {
      must(p.session)
      stopShells(p.session)
      const l = lives.get(p.session)
      msgQueue.pause(p.session) // first: the idle it brings drains nothing
      mods().holdNews(p.session, true)
      if (l) dismissProposal(p.session, l)
      if (l && deadOf(l).length) await deadReply(p.session, l) // declined: their turn ends
      // the live ones: those the adapter's interrupt drops (its ask_closed) are the human's declines; one it keeps (a
      // background sub-agent's) waits on
      if (l) l.interrupted = new Set([...l.asks.keys(), ...(l.reviewing?.keys() ?? [])])
      await (await l?.adapter)?.interrupt()
      return {}
    },

    // check: refuses a model/effort pair (resolved: undefined is the agent's default). A running adapter
    // takes it before it is persisted, so a refusal there changes nothing.
    // A new title, a new handle (its old one kept as an alias, still tagged), or both.
    async rename(p: Params<'session.rename'>) {
      let s = liveSession(p.session)
      if (p.handle !== undefined && p.handle !== s.handle) {
        const { aliases } = renamed(s, heldIn(s.workspace.projectId, s.id), p.handle) // refused here first
        await fromHub(s.workspace.projectId, { chat: s.id, ws: s.workspace.name, key: p.handle, aliases, fixed: true })
        s = liveSession(p.session) // as it is after the hub's answer
        const r = renamed(s, heldIn(s.workspace.projectId, s.id), p.handle)
        db.setHandle(s.id, r.handle, r.aliases)
      }
      if (p.title !== undefined) {
        const l = live(s.id)
        cancelTitle(s.id)
        retitle(s.id, cleanName(redact(p.title, l.secrets), 'title')) // redacted first: cleanName joins whitespace
        db.setRenamed(s.id, true)
        nameAgent(s.id)
      } else broadcast('session', must(s.id))
      return must(s.id)
    },

    // For Remote Control (remote.ts): what goes to claude.ai redacted with today's secrets and the chat's own, an error
    // line in the chat, and its row sent out again.
    redactFor: <T>(id: SessionId, v: T) => settings.redactStored(v, lives.get(id)?.secrets),
    note: (id: SessionId, message: string) => void (db.has(id) && append(id, { type: 'error', message })),
    post: (id: SessionId, e: AgentEvent) => void (db.has(id) && append(id, e)), // hostd's own event in a chat (a review card)
    changed(id: SessionId) {
      const s = must(id)
      broadcast('session', s)
      return withTasks(s)
    },

    image: (p: Params<'session.image'>) => images.read(must(p.session).id, p.id),
    file(p: Params<'session.file'>) {
      const f = attachments.read(must(p.session).id, p.id)
      return { name: f.name, token: blobs.hold(f.buf) }
    },

    // Its snippets again with today's secrets, as events.
    search(p: Params<'session.search'>) {
      const r = db.search(p)
      return {
        ...r,
        hits: r.hits.map((h) => ({
          ...h,
          snippet: snippetOf(settings.redactStored(h.snippet, lives.get(h.session)?.secrets), p.q),
        })),
      }
    },

    // Synchronous on purpose, see append. limit/before: see protocol.ts; bytes: what the reply may carry.
    events(p: Params<'session.events'>, bytes?: number) {
      must(p.session)
      // Again with today's secrets: an event stored before one existed must not reach a client either.
      return settings.redactStored(
        db.events(p.session, p.since, p.limit, p.before, bytes),
        lives.get(p.session)?.secrets,
      )
    },

    async release(p: Params<'session.release'>) {
      await stopAdapter(must(p.session).id, 'released')
      setStatus(p.session, 'released')
      return nativeAt(must(p.session))
    },
    // Its agent's own TUI, for term.attach to start: a released chat's alone.
    native(id: SessionId) {
      const s = liveSession(id)
      mods().liveWs(s.workspace.id)
      if (s.status !== 'released') throw new Error(`session ${id} is not released`)
      const { agentSessionId, dir, exe } = nativeAt(s)
      if (!agentSessionId) throw new Error(`session ${id} has no agent session`)
      return { dir, cmd: nativeCmd(s.agent, agentSessionId, exe) }
    },

    async reclaim(p: Params<'session.reclaim'>) {
      const s = liveSession(p.session)
      const stopped = stopAdapter(s.id, 'released')
      setStatus(s.id, 'idle') // before the await: native() starts no agent from here on
      await stopped
      await adapterFor(s)
      return {}
    },

    // A chat's subchats go with it, archive and restore too.
    remove(p: Params<'session.remove'>) {
      return removingSessions.run(p.session, async () => {
        const s = must(p.session)
        for (const c of subchatsOf(s.id)) await api.remove({ session: c.id })
        cancelTitle(s.id)
        stopShells(s.id)
        msgQueue.clear(s.id, false)
        await stopAdapter(s.id, 'released') // the chat goes, and its line with it
        await removeCheckpoints(s.workspace.repoPath, s.id).catch(() => {}) // outside git: nothing to drop
        await stopAdapter(s.id, 'released') // belt: liveSession should have kept any new one from starting
        db.remove(s.id)
        mods().childNews(s.id) // a wait for it ends
        if (!s.parent && !s.archivedAt) mods().boardChat(s, 'gone') // an archived one said its gone already
        lives.delete(s.id)
        dropFiles(s)
        dropHook(s.id)
        broadcast('removed', { session: s.id })
        return {}
      })
    },
    // Flagged first, so liveSession refuses a send from here on; then its agent and shells stop, a turn cut short.
    // Its row, log, agent session and attachments stay: restore goes on with them.
    async archive(p: Params<'session.archive'>) {
      const s = must(p.session)
      if (removingSessions.has(s.id)) throw new Error(`session ${s.id} is being removed`)
      if (s.archivedAt) throw new Error(`chat ${s.title} is archived already`)
      limits.clear(s.id, false)
      msgQueue.clear(s.id, false)
      cancelTitle(s.id)
      db.setChatArchived(s.id, Date.now())
      mods().childNews(s.id) // a wait for it ends
      if (!s.parent) mods().boardChat(s, 'gone')
      stopShells(s.id)
      await stopAdapter(s.id, 'archived')
      cutShort(must(s.id), 'stopped: chat archived')
      for (const c of subchatsOf(s.id)) if (!c.archivedAt) await api.archive({ session: c.id })
      return api.changed(s.id)
    },
    // Its next send resumes the agent session it had.
    restore(p: Params<'session.restore'>) {
      const s = must(p.session)
      if (!s.archivedAt) throw new Error(`chat ${s.title} is not archived`)
      if (s.workspace.archivedAt) throw new Error(`workspace ${s.workspace.name} is archived; restore it first`)
      db.setChatArchived(s.id, null)
      rehome(s.id)
      // those archived with it, or after: one the human archived before stays
      for (const c of subchatsOf(s.id)) if (c.archivedAt && c.archivedAt >= s.archivedAt) api.restore({ session: c.id })
      return api.changed(s.id)
    },
    // A project's trust was set: its idle chats' agents stop, to start again with it on their next send (a working
    // one, or one with background tasks, at a later send; see retrust).
    trustChanged(project: ProjectId) {
      for (const s of db.list()) if (s.workspace.projectId === project) void retrust(s)
    },
    // This hostd's latest turn start of a chat (the usage scan's, for a turn running now).
    turnStarted: (id: SessionId) => lives.get(id)?.started,
    // The running agents' processes, each its chat (host.procs).
    agentPids: () => new Map([...lives].flatMap(([id, l]) => (l.adapter && l.pid ? [[l.pid, id] as const] : []))),
  }
  // The turn a chat's live agent runs now (Session.turnStat's check); none between turns or without an agent.
  const runningTurn = (id: SessionId) => {
    const l = lives.get(id)
    return l?.adapter && db.has(id) && midTurn(must(id).status) ? l.turn : undefined
  }
  return {
    runningTurn,
    rehome,
    handleIn,
    syncHandle,
    withTasks,
    liveSession,
    append,
    syncTodos,
    cutShort,
    openAsks,
    notReleased,
    notMidTurn,
    stopAdapter,
    resetAgent,
    stopShells,
    newId,
    secretsOf,
    adapterFor,
    eventAt,
    liveSecrets,
    bgOf,
    dropFiles,
    nativeRunning,
    holdSub,
    shellsOf,
    sweep,
    sweepLimits: limits.sweepLimits,
    initQueues: msgQueue.init,
    clearQueue: msgQueue.clear,
    pauseQueue: msgQueue.pause,
    stopTurns,
    api,
  }
}
