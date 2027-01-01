// The live chats (lives): their adapters and events, turns, asks, background tasks, shell runs and titles.
import { basename } from 'node:path'

import { zeroTokens } from '../../adapters/turn-usage.ts'
import { usageLimit } from '../../adapters/usage-limit.ts'
import { canSteerQueued, compactCheck, compactText, traitsOf } from '../../agents.ts'
import { flights } from '../../lib/cache.ts'
import type { Lifetime } from '../../lib/lifetime.ts'
import { capHead, capRedacted } from '../../lib/redact.ts'
import { decide, denial, ruleText } from '../../lib/rules.ts'
import { Duration } from '../../lib/time.ts'
import { git } from '../../node/git.ts'
import { checkImages, createImages } from '../../node/images.ts'
import { eventBytes } from '../../node/limits.ts'
import { mark } from '../../node/watchdog.ts'
import {
  canAutoAnswerApproval,
  HostError,
  planOf,
  sendStatusOf,
  CODEX_PLAN,
  settled,
  goesOn,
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
  type DeniedCall,
  type AgentId,
  type Params,
  type Session,
  type TurnUsage,
  PENDING_ACCOUNT,
  type SessionEvent,
  type SessionStatus,
  bareToolName,
  mcpTrouble,
  type SessionId,
  type ProjectId,
  titleOf,
  snippetOf,
  liveEvents,
  agentSwitch,
  branchLine,
} from '../../protocol.ts'
import { FORKED_EARLIER, forkedEarlier, handoffText, unfenced, writers } from '../../protocol/handoff.ts'
import { MAX_SEND } from '../../schema/params/params.ts'
import type { PermissionRule } from '../../schema/settings.ts'
import { BOT_RID, isRunRid } from '../automation/chats.ts'
import { chargeOf, unpriced } from '../factory/policy/policy.ts'
import { gitReads } from '../git-line.ts'
import { agentFolders, refusedFile } from '../sandbox-files.ts'
import { termVerdict } from '../term-rules.ts'
import { ownCopy } from '../tool-path.ts'
import { recordUsage, settleAccount } from '../usage/usage.ts'
import { createAgent } from './agent.ts'
import { human } from './approval-review.ts'
import { createAsks } from './asks.ts'
import { checkFiles, createFiles, filesText } from './attachments.ts'
import { createHandles } from './handles.ts'
import { createLifecycle } from './lifecycle.ts'
import { createUsageLimits } from './limits.ts'
import { bgCount, knownAccounts, ref, restartCuts, type Live, type Queued } from './live.ts'
import { createOutput } from './output.ts'
import { createMessageQueue } from './queue.ts'
import type { Ctx, Deps, Via } from './sessions.ts'
import { createShells } from './shell.ts'
import { createStarts } from './starts.ts'
import { createSessionTitles, ordinaryTitleMessage } from './titles.ts'
import { createKeepWarm } from './warm.ts'

const BUSY_EDIT =
  'another ticket_edit of this ticket waits for the user or for its call; edit it again once that one is done'

// An agent with no turn, approval, background task or shell run this long is stopped; the next send resumes it.
// warmLeadMs: how long before its prompt cache lapses a keep-warm request goes (Session.keepWarm); the sweep runs
// more often than that. Mutable for tests; read at start.
export const idleLimits = { idleMs: 10 * Duration.Minute, sweepMs: 30_000, warmLeadMs: 1 * Duration.Minute }

const KEEP_TASKS = 20

// What an agent runs in its chat's container.
const IN_BOX = new Set(['box_run', 'term_open', 'term_send'])
// The rules on these hostd holds as it runs them, in every permission mode (server/term.ts, server/git-run.ts).
const HOSTD_RULES = new Set(['term_send', 'git_run'])
export function createTurns(cx: Deps, mods: () => Ctx) {
  const { db, home, event, settings, usage, mcp, must, redact, broadcast, tick, blobs } = cx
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
      alarm = db.alarm(s.id),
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
      ...(alarm && { alarm: { at: alarm.at, ...(alarm.prs && { prs: alarm.prs }) } }),
      ...(restartCuts(l) && { restartCuts: true as const }),
      ...(l?.stale && l.adapter && (midTurn(s.status) || bg) && { newSettings: true as const }),
      ...(mods().poolWait(s.id) && { poolWait: mods().poolWait(s.id) }),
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
    stopTasks,
  } = createOutput(cx, mods, lives, liveSession)

  // append and notify stay synchronous together: session.events reads the backlog and subscribes
  // in one tick, so a subscriber can neither miss nor double-see an event.
  // Each event is redacted once, then its sizes are enforced on the redacted text (adapters cut nothing): tool output,
  // thinking and errors to TEXT_CAP by capHead, which redacts only the head it keeps (the rest of the event apart from
  // them); an approval's input to ASK_CAP (fitAsk). An event that moves Session.replySeq or .activeAt sends the row
  // to every client at its tick's end (tick): only the chat's subscribers get the event.
  const append = (id: SessionId, e: AgentEvent) => {
    mark(`event ${e.type} ${id}`)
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
    if (REPLY.has(ev.type) || ACTIVITY.has(ev.type)) tick(id)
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
  const sendStatus = (s: Session) => sendStatusOf(s.status, lives.get(s.id)?.asks.values() ?? [])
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
    interrupt: async (session) => {
      await api.interrupt({ session })
      await lives.get(session)?.ending
    },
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
  } = createAsks(cx, {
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
  const notReleased = (s: Session) => {
    if (s.status === 'released') throw new Error(`session ${s.id} is released; reclaim it first`)
  }
  const notMidTurn = (s: Session) => {
    if (midTurn(s.status)) throw new Error(`session ${s.id} is working; finish or interrupt the turn first`)
  }

  async function safeCheckpoint(id: SessionId, name: string) {
    try {
      return await mods().checkpointAll(must(id).workspace, name)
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
    // A ticket_edit's question waits for its ticket's read (trackers/trackers.ts before), the events after it queued behind. It
    // offers no "always": every edit is asked, so each call is its open question's (trackers/trackers.ts).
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
    if (e.type === 'ask_away') return void (db.has(id) && handle(id, l, e)) // at once, as a close below
    // an open ask the agent closed closes at once: queued, a human's answer meanwhile would log a decision not taken
    const atOnce = e.type === 'ask_closed' && (l.asks.has(e.id) || !!l.reviewing?.has(e.id))
    // a close of a queued ask goes on the first of its id not closed yet; one of no ask here (answered, dropped) is
    // nobody's
    const rec = e.type === 'ask_closed' && !atOnce ? l.queued?.find((x) => x.id === e.id && !x.closed) : undefined
    if (rec && e.type === 'ask_closed') {
      rec.closed = { allowed: !!e.allowed }
      // a ticket_edit the agent's side allowed: its call may come while its read runs (trackers/trackers.ts decided); its record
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

  const ruled = (
    id: SessionId,
    e: AdapterEvent & { type: 'approval_request' },
    r: PermissionRule,
    d: 'allow' | 'deny',
  ) => {
    append(id, e)
    append(id, {
      type: 'approval_resolved',
      id: e.id,
      decision: d,
      by: 'rule',
      rule: ruleText(r),
      ...(r.why && { message: r.why }),
    })
  }
  // Why a sandbox chat's own file tool may not make this call. Its result shows the text in the chat.
  function noFile(s: Session, tool: string, input: unknown): string | undefined {
    if (!mods().boxFor(s)?.sandbox) return
    const env = { ...process.env, ...lives.get(s.id)?.opts?.env }
    const why = refusedFile(s.workspace.dir, tool, input, agentFolders(s.agent, env, s.agentSessionId))
    return why && `Not done: ${why}. A chat in a sandbox has no access there with file tools.`
  }
  // AdapterStart.denied: why a deny rule refuses a call that the agent did not ask about; the chat shows it as an ask's.
  // In every permission mode: a chat set to ask in the middle of a turn may ask only from the next one (codex).
  function denied(id: SessionId, { id: call, tool, input }: DeniedCall): string | undefined {
    const s = db.get(id)
    if (!s || HOSTD_RULES.has(bareToolName(tool) ?? '')) return
    const no = noFile(s, tool, input)
    if (no) return no
    let rules: readonly PermissionRule[]
    try {
      rules = settings.commandRules(s.workspace.projectId)
    } catch (e) {
      return `Not run: the human's deny rules cannot be read. ${(e as Error).message}`
    }
    const v = decide(rules, tool, input)
    if (v?.decision !== 'deny') return
    ruled(id, { type: 'approval_request', id: call, tool, input }, v.rule, 'deny')
    return denial(v.rule)
  }

  // q: a queued ask's record (Live.queued), the agent's close of it with it
  function handle(id: SessionId, l: Live, e: AdapterEvent, q?: Queued): Promise<void> | void {
    if (l.instance) syncAgentId(id, l, l.instance)
    if (e.type === 'turn_started') {
      const { status } = must(id)
      if (!midTurn(status)) startTurn(id, true)
      return
    }
    if (e.type === 'turn_complete') {
      if (e.stopped) (msgQueue.pause(id), mods().holdNews(id, true)) // as session.interrupt
      return endTurn(id, e)
    }
    if (e.type === 'said') return said(id, l, e)
    if (e.type === 'model') {
      const opts = db.sessionOpts(id)
      modelSwitched(must(id), opts.model, e.model)
      db.setSessionOpts(id, { ...opts, model: e.model })
      return broadcast('session', must(id))
    }
    if (e.type === 'remote_lost') return cx.remote?.lost(id, e.message, e.final)
    if (e.type === 'ask_away') return askAway(id, l, e.id)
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
      if (task.tool) l.files?.delete(task.tool) // its call moved to the background: the task's output now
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
      db.setSuggestion(id, redact(e, l.secrets).text)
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
      const no = noFile(must(id), e.tool, e.input)
      if (no) return void l.adapter?.then((a) => a.approve(e.id, 'deny', no))
      const ours = canAutoAnswerApproval(e)
      const own = bareToolName(e.tool),
        rules = ours ? settings.commandRules(must(id).workspace.projectId) : []
      const v = own === 'term_send' ? termVerdict(rules, e.input) : decide(rules, e.tool, e.input)
      if (HOSTD_RULES.has(own ?? '') && v && v.decision !== 'allow')
        return void l.adapter?.then((a) => a.approve(e.id, 'allow'))
      if (v && v.decision !== 'ask') {
        const d = v.decision
        ruled(id, e, v.rule, d)
        return void l.adapter?.then((a) => a.approve(e.id, d, d === 'deny' ? denial(v.rule) : undefined))
      }
      // Nothing to ask the human in a sandbox: what take writes is refused in a chat that asks (sessions/box.ts), and
      // git_run only reads.
      if (
        ours
        && !v
        && (IN_BOX.has(own ?? '') || (own === 'git_run' && gitReads(e.input)))
        && mods().boxFor(must(id))?.sandbox
      )
        return void l.adapter?.then((a) => a.approve(e.id, 'allow'))
      // An auto chat's reviewer answers what no rule matched (sessions/approval-review.ts): a rule's ask is the human's. The ask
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
    if (e.type === 'output_file') return void (l.files ??= new Map()).set(e.id, e.path)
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
    const own = e.type === 'error' && e.outdated && !l.opts?.binary && ownCopy(e.outdated.agent, l.opts?.env?.PATH)
    const ev = append(id, own && e.type === 'error' ? { ...e, outdated: { ...e.outdated!, own } } : e)
    if (e.type === 'error' && e.outdated) l.outdated = true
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

  // What the human's own words bring, sent from here or said on claude.ai: chats' news again, the reviewer, a first title.
  function humanSaid(id: SessionId, l: Live, e: AgentEvent & { type: 'user' }, seq?: number, told?: string) {
    mods().holdNews(id, false)
    if (!told) reviewAgain(id, l)
    const s = must(id)
    if (s.title !== s.workspace.name || db.renamed(id)) return
    if (traitsOf(s.agent).autoTitle) {
      if (seq !== undefined && ordinaryTitleMessage(e) && !hasOrdinaryMessage(id, seq))
        firstTitle(id, unfenced(e.text), l.secrets)
    } else {
      const title = titleOf(redact(e.text, l.secrets))
      if (title) retitle(id, title)
    }
  }
  // A message the human wrote on claude.ai (Remote Control): the agent has it already, so it goes in the log and opens
  // its turn, never through the queue.
  function said(id: SessionId, l: Live, e: Extract<AdapterEvent, { type: 'said' }>): Promise<void> | void {
    // asks a hostd restart left dead: declined, as a send does, and their turn ends first
    if (deadOf(l).length)
      return deadReply(id, l).then((t) => {
        if (!db.has(id)) return
        // one answered here before: the cut turn goes on with it
        if (t) (setStatus(id, 'working'), void l.instance?.send(t)?.catch(() => {}))
        return said(id, l, e)
      })
    let refs: ReturnType<typeof images.store>['refs'] = []
    try {
      refs = images.store(id, attachmentsOf(e)[0]).refs
    } catch (err) {
      append(id, { type: 'error', message: `Remote Control: from claude.ai, ${(err as Error).message}: not kept here` })
    }
    if (limits.has(id)) limits.clear(id, false)
    const user = { type: 'user' as const, text: e.text, ...(refs.length && { images: refs }) }
    const { seq } = append(id, user)
    humanSaid(id, l, user, seq)
    if (midTurn(must(id).status)) return
    startTurn(id)
    l.retrySeq = seq
  }
  // The chat's events since its last turn began that its agent has not seen: a move, a rewind, a fork, its own start in
  // the chat (a model_switch of the model alone is none).
  const missed = (id: SessionId, since: number) => {
    let sw = db.lastEvent(id, 'model_switch')
    while (sw && sw.seq > since && !agentSwitch(sw)) sw = db.lastEvent(id, 'model_switch', sw.seq)
    return [sw, ...(['moved', 'rewound', 'forked'] as const).map((k) => db.lastEvent(id, k))].filter(
      (x) => x !== null && x.seq > since,
    )
  }

  function hitLimit(id: SessionId, live: Live, e: Extract<AdapterEvent, { type: 'usage_limit' }>) {
    if (live.limitHit || !midTurn(must(id).status)) return
    live.limitHit = true
    limits.hit(id, e, live.retrySeq)
  }

  // A live usage row of the chat's agent session at turn (a turn's, a keep-warm request's).
  function record(
    s: Session,
    agentSession: string,
    turn: number,
    started: number | undefined,
    account: Account,
    usage: TurnUsage[],
  ) {
    const ws = s.workspace,
      p = db.project(ws.projectId)
    try {
      recordUsage(db.raw, {
        agent: s.agent,
        agentSession,
        turn,
        ts: Date.now(),
        started,
        sessionId: s.id,
        project: p
          ? { id: p.id, name: p.name, path: p.path }
          : { id: null, name: basename(ws.repoPath), path: ws.repoPath },
        workspaceName: ws.name,
        title: s.title,
        cwd: ws.dir,
        branch: ws.branch,
        account,
        assumed: false,
        source: 'live',
        usage,
      })
    } catch (e) {
      console.warn(`duckdock hostd: usage not recorded: ${(e as Error)?.message ?? e}`) // the turn ends regardless
    }
  }

  // A turn that ends on an error (its last reply) failed. One the agent got past (more text after it) did not.
  // ponytail: read from the log, not a flag of each adapter's. before: its turn_end's seq, once it has one.
  const turnFailed = (id: SessionId, before?: number) => {
    const began = db.lastEvent(id, 'turn_start', before)?.seq ?? 0
    return db.events(id, began, undefined, before).findLast((e) => REPLY.has(e.type))?.type === 'error'
  }
  // No model worked for it: its provider refused it. A limit counts nothing then (chargeOf).
  const turnRefused = (id: SessionId) =>
    (!!live(id).limitHit || turnFailed(id))
    && !db
      .events(id, db.lastEvent(id, 'turn_start')?.seq ?? 0)
      .some((e) => e.type === 'assistant_text' || e.type === 'tool_call')
  async function endTurn(id: SessionId, completed?: Extract<AdapterEvent, { type: 'turn_complete' }>) {
    const { costUsd, model, usage: use, proposal, native } = completed ?? {}
    const l = live(id)
    const accP = l.account,
      started = l.started // this turn's: a restart during the awaits below sets the next one's
    dropAsks(id, l)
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
      turn = l.turn,
      agentSession = s.agentSessionId ?? id
    // The row is written with the turn's end; an account still resolving (claude's status runs a process) is PENDING_ACCOUNT
    // there until it is known (a hostd stopped first: its next start resolves it).
    const unknown: Account = { id: 'unknown', agent, kind: 'other' }
    const known = accP && knownAccounts.get(accP)
    record(
      s,
      agentSession,
      turn,
      started,
      known || (accP ? { id: PENDING_ACCOUNT, agent, kind: 'other' } : unknown),
      rows,
    )
    const payer = s.helper ?? (s.parent && db.sessionOpts(s.parent).helper)
    const refused = costUsd === undefined && !use?.length && turnRefused(id),
      cost = { costUsd: refused ? 0 : costUsd, usage: use }
    if (payer) cx.helpers.paid(payer, chargeOf(cost), unpriced(cost))
    // Keep warm: a completed turn's cache lasts an hour if any of it was written so, else five minutes; none after a
    // turn cut short (a stop, an exit, a usage limit)
    l.warm =
      completed && !l.limitHit
        ? {
            ttl: use?.some((u) => (u.cache1h ?? 0) > 0) ? Duration.Hour : 5 * Duration.Minute,
            at: Date.now(),
            pings: 0,
          }
        : undefined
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
    if (turnFailed(id)) msgQueue.pause(id) // the queue waits for the human
    append(id, {
      type: 'turn_end',
      turn,
      costUsd: refused ? 0 : costUsd,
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
    // awaited: a queued message waits for this end, so the next agent starts after this one stopped (Codex's shared
    // server keeps a thread's old tools while it is subscribed)
    await dropShell(id).catch(() => {}) // hostd stopping: the db gone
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

  // own: the agent began it with no message (a background task's end): the last suggestion still stands.
  function startTurn(id: SessionId, own = false) {
    const l = live(id)
    l.turn = db.turns(id) + 1
    l.limitHit = false
    if (!own) db.setSuggestion(id, null) // the broadcast of the turn's status carries its clear
    l.startTaken = false
    l.started = Date.now()
    l.calls = l.subs = undefined // a cut turn's calls ended with it
    append(id, { type: 'turn_start', turn: l.turn })
    setStatus(id, 'working')
  }

  // A spawn failure (missing secret) surfaces where the agent starts.
  const secretsOf = (a: AgentId, project: ProjectId, o: object) => {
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
    warmChat,
    nameAgent,
    retrust,
    dropShell,
    secretsNow,
    trustMoved,
    dropHook,
    nativeMcp,
    nativeOf,
    modelSwitched,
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
    dropAsks,
    dropLimit: (id) => limits.clear(id),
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

  const { runShell, bashText, stopShells, shellsOf } = createShells(cx, mods, {
    lives,
    live,
    append,
    liveSession,
    notReleased,
    secretsOf,
    liveOut,
    outEnd,
  })

  const keepWarm = createKeepWarm({ db, redact, warmChat, record, limits: idleLimits })

  // The idle stop, started by createSessions once the startup cleanup ran.
  const sweep = (life: Lifetime) => {
    const stopped = new AbortController() // hostd's stop: a keep-warm request under way ends
    life.add(() => stopped.abort())
    return life.every(
      idleLimits.sweepMs,
      () => {
        const now = Date.now()
        for (const [id, l] of lives) {
          keepWarm(id, l, now, stopped.signal)
          if (!l.instance || l.ending || l.asks.size || l.shells?.size || now - (l.last ?? now) < idleLimits.idleMs)
            continue
          if (bgCount(l)) continue
          const s = db.get(id)
          if (!s || !settled(s.status) || s.remote) continue // claude.ai reaches the chat through its running agent
          // A restart retrust deferred for background tasks: this stop is it.
          const deferred = l.retrustSaid && trustMoved(s, l)
          l.retrustSaid = false
          void stopAdapter(id, 'idle').then(() => deferred && append(id, { type: 'error', message: RESTARTS }))
        }
      },
      { unref: true, name: 'timer idle chats' },
    )
  }

  // session.rewind's and session.fork's seq: one of the chat's events, at most max, not rewound away.
  const eventAt = (s: Session, seq: number, max: number) => {
    if (!Number.isSafeInteger(seq) || seq < 1 || seq > max)
      throw new Error(`seq must be an event of session ${s.id}${max < s.lastSeq ? ' before its last' : ''}`)
    if (!liveEvents(db.events(s.id, 0)).some((e) => e.seq === seq))
      throw new Error(`event ${seq} of session ${s.id} was rewound away`)
  }

  const liveSecrets = (id: SessionId) => lives.get(id)?.secrets
  const bgOf = (id: SessionId) => bgCount(lives.get(id))
  const onGoing = (id: SessionId) => goesOn({ bg: bgOf(id), alarm: db.alarm(id) })
  // A chat's stored files: its images and its attachments (a gone worktree dir: nothing to drop). One owner for remove
  // and the prune.
  const dropFiles = (s: Session) => {
    images.drop(s.id)
    attachments.drop(s.workspace.dir, s.id)
  }
  // The agent's own subagents that run now (sessions/peers.ts subagentWhy): the starts the check allowed with no result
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
  // stopAll's share: every shell and agent stopped, then the event handling under way waited for.
  async function stopTurns() {
    stopTitles()
    for (const id of lives.keys()) stopShells(id)
    await Promise.all([...lives.keys()].map((id) => stopAdapter(id, 'hostd')))
    // An event's handling under way (a turn's end awaits its checkpoint) still writes the DB, and may queue a diff.
    // oxlint-disable-next-line typescript/await-thenable -- `ending` is optional; Promise.all takes undefined
    await Promise.all([...lives.values()].map((l) => l.ending))
  }

  const { api: lifecycleApi } = createLifecycle(cx, mods, {
    lives,
    removingSessions,
    live,
    append,
    liveSession,
    notReleased,
    notMidTurn,
    eventAt,
    syncTodos,
    setStatus,
    cutShort,
    dropFiles,
    msgQueue,
    limits,
    adapterFor,
    stopAdapter,
    resetAgent,
    nameAgent,
    dropHook,
    nativeMcp,
    nativeOf,
    stopShells,
    cancelTitle,
    retitle,
    heldIn,
    fromHub,
    rehome,
    changed: (id) => api.changed(id),
  })
  const api = {
    secrets: (id: SessionId) => lives.get(id)?.secrets ?? {}, // the chat's resolved ones, as its events are redacted with
    list: () => db.list().map(withTasks),
    row: (id: SessionId) => withTasks(must(id)),
    // The live chat's account, as its adapter's start resolves it; none before its first start.
    account: (id: SessionId) => lives.get(id)?.account,
    onItem: (f: typeof itemOf) => void (itemOf = f),
    touch: (id: SessionId) => void (db.has(id) && broadcast('session', must(id))), // its row again: its asking changed
    // A reviewer chat's round begun (pass null) or judged (Session.check). Begun, its prompt's send shows the row: shown
    // here, a chat that failed before would still say error, and the line would take that for a new failure.
    setCheck(id: SessionId, check: NonNullable<Session['check']>) {
      db.setSessionOpts(id, { ...db.sessionOpts(id), check })
      if (check.pass !== null) broadcast('session', must(id))
    },
    // Chats a hostd replace would cut short: a turn under way, or background work.
    // withTasks' status, bg and restartCuts, read without its row: host.info polls it.
    busy: () =>
      db.statuses().filter((s) => {
        const l = lives.get(s.id)
        return atWork({ status: s.status, bg: bgCount(l), restartCuts: restartCuts(l) || undefined })
      }).length,

    // via: hostd's own (Via); a relay's send the agent never took rejects. still is asked after the awaits below.
    // queue: queued while msgQueue.holds, at once and again at the commit below (a turn may have begun meanwhile).
    async send(
      p: Params<'session.send'>,
      {
        relay,
        still,
        taken,
        origin,
        handed,
        told,
        exitPlan,
        limit,
        queue,
        calm,
        unasked,
        fromQueue,
        receipt,
        alarm,
      }: Via = {},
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
        return msgQueue.enqueue(s, p, pics, docs, calm, unasked)
      }
      // Sent while dead asks wait: they are declined; after what was answered, if any, it resumes the cut turn, else
      // their turn ends and this starts the next.
      const d = lives.get(p.session)
      if (d && deadOf(d).length) {
        liveSession(p.session)
        const t = await deadReply(p.session, d)
        if (t) return resume(p, { relay, still, taken, origin, told: t, fromQueue })
      }
      const { s, pics, docs, cmd } = checked()
      const l = live(s.id)
      const lastTurn = l.ctxSince ?? db.lastEvent(s.id, 'turn_start')?.seq ?? 0
      // The first send after a workspace.switch tells the agent its files changed under it; after hostd's branch
      // rename, the branch's new name. Read after the awaits: a rename may land during them.
      const note = () => {
        const sw = db.lastEvent(s.id, 'branch_switch')
        return !sw || sw.seq <= lastTurn ? '' : branchLine(sw, 'duckdock: ')
      }
      // The first send after a move, rewind, fork or change of agent: the agent starts without the chat's context, so it gets the transcript.
      const fresh = missed(s.id, lastTurn),
        switched = fresh.some((e) => e!.type === 'model_switch')
      const log = fresh.length ? db.events(s.id, 0) : [] // what the transcript is made of
      // A fork's transcript is its source agent's, which a configure may have changed since.
      const forked = db.lastEvent(s.id, 'forked')
      const by = forked && forked.seq > lastTurn ? forked : undefined
      // A relay sent again (sessions/peers.ts redrive) after a cut send stored it: the context it went with, again.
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
      // Stored events were redacted with the secrets of their time; redact again with today's, the earlier agents' too.
      const earlier = new Set([...writers(log, s).values()].map((x) => x.agent))
      const secrets = Object.assign(
        {},
        ...[...earlier].map((a) => secretsOf(a, s.workspace.projectId, db.sessionOpts(s.id))),
        l.secrets,
      ) as Record<string, string>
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
      const native = forkNow || (!switched && prior?.type === 'user' && !!prior.native)
      const context =
        reused
        ?? (fresh.length && !native
          ? redact(
              handoffText({
                agent: s.agent,
                model: s.model,
                events: settings.redactStored(log, secrets),
                status: await git(mods().dirOf(s.workspace), ['status', '--short']).catch(() => null),
                notes: [bash, told].filter(Boolean).join('\n\n'),
                follows: cmd ? 'command' : p.text ? 'text' : undefined,
                earlier: fresh.some((e) => e!.type === 'rewound' || e!.type === 'forked'),
                history: (text) => {
                  try {
                    return attachments.history(mods().dirOf(s.workspace), s.id, redact(text, secrets))
                  } catch (e) {
                    // a symlink planted there, a full disk: the transcript alone goes
                    console.warn(`duckdock hostd: history of ${s.id}: ${(e as Error).message}`)
                    return undefined
                  }
                },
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
            ? [FORKED_EARLIER, note(), bash, told].filter(Boolean).join('\n\n') // the files are newer than its session
            : undefined)
      // The snapshots of the tags of the human's own text, for its new send only, stored with it: a redelivery (a limit's
      // replay) sends the stored context, none if it had none. A command, a relay and a wake get none. A plan's hand-off:
      // the tags of the human's comment after the plan only.
      const own = handed ? (handed.planComment ?? '') : p.text
      const plain = !limit?.replay && !cmd && !origin && !relay && !alarm
      const tagged = [own && plain && (await mods().refsText(s, own)), plain && mods().botsText(s)]
        .filter(Boolean)
        .join('\n\n')
      const ctx = [context ?? [note(), bash, told].filter(Boolean).join('\n\n'), tagged].filter(Boolean).join('\n\n')
      const kept = tagged ? ctx : context
      const steers = traitsOf(s.agent).steersCommand
      if (liveSession(s.id).agent !== s.agent) throw new Error(`chat ${s.title} changed its agent; send again`)
      // The commit: from here to startTurn nothing awaits, so the queue's decision holds.
      if (still && !still()) return {}
      // hostd stops its agents one time: one started after that would outlive it. A wake or a queued row goes at the next start.
      if (cx.down) throw new Error('hostd is stopping; send again')
      if (queue && msgQueue.holds(s.id)) return msgQueue.enqueue(s, p, pics, docs, calm, unasked)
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
      // is hostd's own resend, sessions/peers.ts redrive). Only told, no text: no user event.
      const isOwn = s.talk || (s.helper && db.sessionOpts(s.id).automation) // a bot's: not a chat that the human opened in its name
      const said: AgentEvent & { type: 'user' } = {
        type: 'user',
        text: p.text,
        // what went to the agent before text; a command's waits for the next send but where the agent steers it in
        ...(kept && (!cmd || steers) && { context: kept }),
        ...(forkNow && { native: s.agent }),
        ...(refs.length && { images: refs }),
        ...(stored.refs.length && { files: stored.refs }),
        ...(relay && { relay: relay.id }),
        ...(origin && { origin }),
        ...(isRunRid(row ? row.rid : p.rid) && { automation: true as const, ...(isOwn && { own: true as const }) }),
        ...(alarm && { automation: true as const, own: true as const, alarm }),
        ...((row ? row.rid : p.rid)?.startsWith(BOT_RID) && { bot: true as const }),
        ...handed,
      }
      let ev: SessionEvent | undefined
      db.raw.transaction(() => {
        if (row) db.dequeue(s.id, row.id) // still saw it: no await since
        if (!limit?.replay && (p.text || !told)) ev = append(s.id, said)
        if (p.rid) cx.done(p.rid, {})
        taken?.()
      })()
      fromQueue?.handed()
      if (human(said)) humanSaid(s.id, l, said, cmd ? undefined : ev?.seq, told)
      else if (said.own) mods().holdNews(s.id, false) // it works on by itself: what its tasks did is told too
      const mid = midTurn(must(s.id).status)
      if (!mid) startTurn(s.id) // read again: dismissProposal set it after s was read
      if (!mid) l.retrySeq = limit?.replay?.seq ?? (ev?.type === 'user' && ev.text === p.text ? ev.seq : undefined)
      const a = await adapterFor(native ? must(s.id) : s).catch((e) => {
        l.ctxSince = lastTurn // no agent got the context (one not signed in, say): the next send carries it
        throw e
      }) // must: with the fork's agent session id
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
      else if (limit || fromQueue || receipt) await got // a queued one's failure pauses its queue (sessions/queue.ts deliver)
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
      while (configuring.has(p.session)) await configuring.get(p.session)!.catch(() => {}) // as send
      let s = liveSession(p.session)
      const l = live(s.id)
      const run = async () => {
        if (limits.has(s.id)) throw new HostError('busy', 'chat is waiting after a usage limit')
        compactCheck(s.agent, p)
        if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
        if (!s.context) throw new Error(`session ${s.id} has no context to compact yet`)
        const a = await adapterFor(s)
        if (!a.compact) throw new Error(`${s.agent} cannot compact a session`)
        s = liveSession(p.session) // re-read after the start: a send may have begun a turn meanwhile
        if (!settled(s.status)) throw new Error(`session ${s.id} is ${s.status}; compact it when idle`)
        append(s.id, { type: 'user', text: compactText(p.note) })
        startTurn(s.id)
        a.compact(p.note)
        return {}
      }
      const ran = (l.compacting = run())
      try {
        return await ran
      } finally {
        if (l.compacting === ran) l.compacting = undefined
      }
    },

    // Asks a running agent; starts one only for an idle chat, and quietly. One without commands (AGENT_TRAITS): nothing spawned.
    async commands(p: Params<'session.commands'>) {
      await configuring.get(p.session)?.catch(() => {}) // as send: never start the agent a configure leaves
      const s = liveSession(p.session)
      const running = lives.get(s.id)?.adapter
      if (!traitsOf(s.agent).commands || (!running && (s.status !== 'idle' || lives.get(s.id)?.quietFailed)))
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
      await stopTasks(p.session)
      return {}
    },

    // For Remote Control (hostd/remote-control.ts): the chat's agent for its link, up and on the settings of now as for a send (a failed
    // start: hostd/remote-control.ts says it); whether it lacks the chat's history till a send from here; a text redacted with today's
    // secrets and the chat's own; an error line in the chat, and its row sent out again.
    async linkAgent(id: SessionId) {
      await configuring.get(id)?.catch(() => {})
      await lives.get(id)?.ending
      const s = liveSession(id)
      notReleased(s)
      await retrust(s)
      if (cx.down) throw new Error('hostd is stopping')
      return adapterFor(s, true)
    },
    // For an automation's chat, once its turn ended: whether that failed, and whether the human left the chat alone (no
    // message after the first, sent or queued, and no interrupt).
    turnFailed,
    untouched(id: SessionId) {
      let said = db.lastEvent(id, 'user')
      while (said?.automation) said = db.lastEvent(id, 'user', said.seq) // news that the automation sent after the first
      return !lives.get(id)?.interrupted && !db.queued(id).length && !(said && db.lastEvent(id, 'user', said.seq))
    },
    // Whether a message that no human sends now may go to the chat: a direct one would dismiss a plan that waits for
    // them, decline their asks that a restart left, or give up the wait for the agent's limit.
    free: (id: SessionId) => !limits.has(id) && (settled(must(id).status) || msgQueue.holds(id)),
    unread: (id: SessionId) => missed(id, db.lastEvent(id, 'turn_start')?.seq ?? 0).length > 0,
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

    ...lifecycleApi,
    // Its next turn starts an agent with today's instructions: an idle one alone, not one with work of its own.
    async refresh(id: SessionId) {
      const l = lives.get(id)
      if (l?.adapter && !midTurn(must(id).status) && !bgCount(l)) await stopAdapter(id, 'idle')
    },
    // A project's trust was set: its idle chats' agents stop, to start again with it on their next send (a working
    // one, or one with background tasks, at a later send; see retrust).
    trustChanged(project: ProjectId) {
      for (const s of db.inProject(project)) void retrust(s)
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
    onGoing,
    dropFiles,
    imageOf: (id: SessionId, image: string) => images.read(id, image),
    nativeRunning,
    denied,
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
