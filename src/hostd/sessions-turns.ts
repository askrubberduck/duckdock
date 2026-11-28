import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

import { zeroTokens } from '../adapters/turn-usage.ts'
import { usageLimit } from '../adapters/usage-limit.ts'
import { AGENT_TRAITS } from '../agents.ts'
import { HANDLE_HELD_MS, handleFor, heldHandles, renamed } from '../ducks.ts'
import type { Lifetime } from '../lifetime.ts'
import { MAX_SEND } from '../params-schema.ts'
import {
  cleanName,
  handOffOk,
  HostError,
  isKind,
  agentOffText,
  implementPlan,
  planOf,
  CODEX_PLAN,
  settled,
  midTurn,
  atWork,
  fitAsk,
  LIVE_CAP,
  OUTPUT_LINES,
  OUTPUT_TAIL,
  TASK_CMD,
  TEXT_CAP,
  ACTIVITY,
  ASIDE_REPLY,
  REPLY,
  type Account,
  type Adapter,
  type AdapterEvent,
  type LiveKind,
  type AgentEvent,
  type AgentKind,
  type BgTask,
  type Params,
  type Question,
  type Result,
  type Session,
  PENDING_ACCOUNT,
  type SessionEvent,
  type SessionStatus,
  type StopReason,
  ROLE_DENIED_TOOLS,
  bareToolName,
  mcpTrouble,
  type McpTrouble,
  REVIEW_MS,
  REVIEW_STOP,
  stopOf,
  reviewVerdict,
  type GateConfig,
  type SessionId,
  type WorkspaceId,
  planOn,
  type ProjectId,
} from '../protocol.ts'
import { decide, ruleText } from '../rules.ts'
import { resolveAccount } from './accounts.ts'
import { human, review, reviewState } from './approval-review.ts'
import { snippetOf } from './chat-search.ts'
import { defaultNamed, newSessionId, titleOf } from './db.ts'
import { askerOf, gateEnv } from './decide.ts'
import { checkFiles, createFiles, filesText } from './files.ts'
import { checkpoint, git, removeCheckpoints } from './git.ts'
import { FORKED_EARLIER, forkedEarlier, handoffText, handoffTitle, liveEvents, nativeCut } from './handoff.ts'
import type { HandleAsk } from './hub-member.ts'
import { checkImages, createImages } from './images.ts'
import { eventBytes } from './limits.ts'
import { exitOf, killGroup } from './proc.ts'
import { capHead, capRedacted, maskAnswers, redactStream, safeAt } from './redact.ts'
import { createUsageLimits } from './sessions-limits.ts'
import { createMessageQueue } from './sessions-queue.ts'
import { once } from './sessions-workspaces.ts'
import type { Ctx, Deps, Via } from './sessions.ts'
import { checkSessionOpts } from './settings.ts'
import { recordUsage, settleAccount } from './usage.ts'

const BUSY_EDIT =
  'another ticket_edit of this ticket waits for the user or for its call; edit it again once that one is done'

type Ask = Extract<SessionEvent, { type: 'approval_request' | 'question' }>
type Resolved = Extract<AgentEvent, { type: 'approval_resolved' | 'answered' }>
// A queued ask (Live.queued) and the agent's close of it, if one came before it came up
type Queued = { id: string; closed?: { allowed: boolean } }
interface Live {
  adapter?: Promise<Adapter>
  pid?: number // the agent's own process (AdapterStart.agentPid, spawned)
  instance?: Adapter
  agentId?: string | null // instance's agentSessionId as syncAgentId last saw it; a stop or a resetAgent clears it
  starts?: number // the current adapter's start, of all chats' (adapterStarts): resumeFailed's fence
  gen?: object // identifies the current adapter; events from stopped ones are dropped
  turn: number
  startTaken: boolean
  // pending approval_request (qs null) and question ids of the current adapter, oldest first; ev: as stored (Session.approval, .question).
  // dead: one the turn a restart cut short left open (openAsks), no adapter holding its call (deadReply answers it).
  asks: Map<string, { qs: Question[] | null; ev: Ask; dead?: true }>
  held?: string[] // the dead asks answered so far: their text, sent once the last one is
  edits?: Set<string> // those of them that are ticket_edit's: never granted "always"
  // Events still being handled, in order: a turn's end (its checkpoint and diff) and whatever came after it.
  // Cleared once done; a send waits for it, so its turn starts after the last one ended.
  ending?: Promise<void>
  last?: number // when the adapter last started, heard or was asked something, for the idle stop
  secrets?: Record<string, string> // resolved secret values the adapter was started with, by name, and answers
  answers?: Record<string, string> // secret answers given in this chat: kept in secrets across adapter restarts
  trusted?: boolean // the project's trust the adapter was started with (its own settings, hooks and plugins loaded)
  envKey?: string // the settings its env came from, as envKeyOf hashed them at its start
  inFeed?: boolean // the chat was in the feed at its start: its feed tools and rules (feedMoved)
  stale?: boolean // Session.newSettings: they moved since its start; a turn or background tasks hold its restart
  account?: Promise<Account> // whose account the adapter runs on, resolved from its env at start
  limitHit?: boolean
  limitFailed?: boolean
  retrySeq?: number
  started?: number // the current turn's start
  retrustSaid?: boolean // the transcript says its restart for a trust change waits for background tasks
  restart?: boolean // configure set options the running adapter can't take live: it restarts before the next turn
  forking?: Promise<string | undefined> // nativeFork's one attempt, its agent session id: sends at once share it
  ctxSince?: number // context held back from an opencode command turn: the turn_start seq the next send checks from
  quietFailed?: boolean // a quiet start failed: the command list does not retry until a send starts the agent
  tasks?: Map<string, { task: BgTask; out?: string }> // Session.tasks, with the output file the agent named
  suggestion?: string // Session.suggestion: the agent's guess at the next message, till the next turn starts
  mcp?: McpTrouble[] // Session.mcp: its agent's troubled MCP servers, while the agent runs
  bgLive?: number // background tasks the agent process says it runs (AdapterEvent background), task events or not
  shells?: Map<string, () => void> // running session.shell runs: what stops each
  ran?: { command: string; output: string; exitCode: number | null }[] // ended since the last send, for its text
  outs?: Map<string, Out> // running shells' and tool calls' live output (liveOut), by their id
  texts?: Map<string, LiveBlock> // blocks the agent is still writing (liveText), by their id
  textsDone?: Set<string> // the turn's blocks ended: a late delta of one starts none
  calls?: Set<string> // the turn's tool calls without a result yet, by their id (Session.restartCuts)
  editCalls?: Set<string> // the turn's edit and shell calls without a result yet: each result reads Session.turnStat again
  titling?: object // the pending auto-title call; a rename clears it, so its answer is dropped
  naming?: Promise<void> // the agent-side renames, one at a time (nameAgent)
  // the asks the reviewer reads now, by id (its verdict answers that very ask, never a later one under its id): a turn's
  // end drops them
  reviewing?: Map<string, Extract<AdapterEvent, { type: 'approval_request' }>>
  // the asks emitted behind the queue (Live.ending, a ticket_edit's read) and not come up yet, in order: each its own
  // record, which its queued run holds, so the agent's close of it is applied when it comes up whatever happens between
  queued?: Queued[]
  interrupted?: Set<string> // the asks open at the human's interrupt: the agent's close of one is the human's decline
  reviews?: boolean[] // an auto chat's reviewer answers since the human last reset it, newest last; true: a deny
  autoStop?: 'row' | 'window' // Session.autoStop
}
// Mutable for tests. A codex chat's first message of more than `words` words gets a short title from claude's Haiku
// within timeoutMs; until then, and when that fails, the chat keeps its first line. claude and opencode name their
// sessions themselves (AdapterEvent title); codex's app-server leaves that to its TUI.
export const titling = {
  timeoutMs: 20_000,
  words: 5,
  title: async (o: Parameters<typeof import('../adapters/claude.ts').shortTitle>[0]) =>
    (await import('../adapters/claude.ts')).shortTitle(o),
}
interface Out {
  buf: string
  cut?: boolean // buf lost its start
  take: (d: string) => void
  timer?: ReturnType<typeof setTimeout>
}
// A running command's output notifications (Notifications.output) go at most this often.
const OUTPUT_MS = 250
// A block the agent is still writing goes at most every LIVE_MS (Notifications.live): what it gained, and whole (its
// last LIVE_CAP characters) at its first and then every LIVE_FULL_MS.
const LIVE_MS = 100,
  LIVE_FULL_MS = 2000
// end: the characters the block has had, redacted; sent: those gone out, at fullAt last whole. send: what goes now.
type LiveBlock = Out & { kind: LiveKind; parent?: string; end: number; sent: number; fullAt: number; send: () => void }
const FORK_MS = 30_000 // a native fork that hangs (an app-server that never answers) takes the transcript
// What Notifications.output carries of a command's output: its last lines, a line redrawn by \r as it shows last.
export function outputTail(text: string) {
  const s = text
    .replace(/\r*\n$/, '')
    .split('\n')
    .slice(-OUTPUT_LINES)
    .map((l) => l.replace(/\r+$/, '').replace(/^.*\r/s, ''))
    .join('\n')
  const at = s.length - OUTPUT_TAIL
  return at > 0 ? s.slice(at + +/[\uDC00-\uDFFF]/.test(s[at]!)) : s
}
// Mutable for tests. keep: output kept per run (tail); prompt: of that, what the next send gives the agent.
export const shellLimits = { timeoutMs: 10 * 60_000, keep: 64 << 10, prompt: 16 << 10, killMs: 5_000 }
// An agent with no turn, approval, background task or shell run this long is stopped; the next send resumes it.
// Mutable for tests; read at start.
export const idleLimits = { idleMs: 10 * 60_000, sweepMs: 60_000 }

// Accounts already resolved, by their promise: a turn's end tells its account only once known, never waits for it.
const knownAccounts = new WeakMap<Promise<Account>, Account>()
const KEEP_TASKS = 20
const TASK_TAIL = 16 << 10,
  AGENT_TAIL = 1 << 20
// A branch slug from a title: its ascii words, at most 5 and 40 characters; "" when it has no ascii letter.
const slugOf = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 5)
    .join('-')
    .slice(0, 40)
    .replace(/-+$/, '')
    .replace(/^[^a-z]*$/, '')

// A turn's checkpoint refs.
export const ref = (id: string, turn: number, at: 'start' | 'end') => `${id}-${turn}-${at}`

// The live chats (lives): their adapters and events, turns, asks, background tasks, shell runs and titles.
export function createTurns(cx: Deps, mods: () => Ctx) {
  const { db, home, factory, event, settings, scripts, usage, mcp, must, redact, broadcast, blobs } = cx
  const lives = new Map<SessionId, Live>()
  const images = createImages(home)
  const attachments = createFiles(home)
  // the factory's (onItem): a builder chat's open factory_ask, and whether its item waits for the human
  let itemOf: (id: SessionId) => Pick<Session, 'asking' | 'owes'> = () => ({})
  // The background work an agent has: what dies with it. Its own count, where it gives one, covers kinds without
  // task events.
  const bgCount = (l?: Live) =>
    Math.max([...(l?.tasks?.values() ?? [])].filter((x) => x.task.status === 'running').length, l?.bgLive ?? 0)
  // A wait on the human a restart would not keep (openAsks): a secret question, or a call of the turn's still running
  // besides the asked ones. An agent whose ask ids are not its call ids counts its asked call too: busy, as before.
  const restartCuts = (l?: Live) =>
    !!l?.asks.size
    && ([...l.asks.values()].some((a) => a.qs?.some((q) => q.secret))
      || [...(l.calls ?? [])].some((c) => !l.asks.has(c)))
  const withTasks = (s: Session): Session => {
    const l = lives.get(s.id),
      ts = l?.tasks,
      bg = bgCount(l),
      open = [...(l?.asks.values() ?? [])].map((a) => a.ev).reverse()
    // Again with today's secrets, as session.events gives them.
    const approval = open.find((e) => e.type === 'approval_request'),
      question = open.find((e) => e.type === 'question')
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
      ...(reply && { reply }),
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

  const removingSessions = new Map<SessionId, Promise<{}>>()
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
  // A running shell's or tool call's (run) output, redacted as it streams, to the chat's subscribers as its tail at most
  // every OUTPUT_MS; its end drops it (outEnd), a send still pending too.
  function liveOut(id: SessionId, run: string, chunk: string, secrets?: Record<string, string>) {
    const l = lives.get(id)
    if (!l) return
    const outs = (l.outs ??= new Map())
    let o = outs.get(run)
    if (!o) {
      const x: Out = { buf: '', take: () => {} }
      x.take = redactStream(
        () => settings.secretLines({ ...secrets, ...l.secrets }),
        (d) => {
          // l.secrets: as it grows (a secret answer)
          const b = x.buf + d
          x.cut ||= b.length > 2 * OUTPUT_TAIL
          x.buf = b.slice(-2 * OUTPUT_TAIL)
          x.timer ??= setTimeout(() => {
            x.timer = undefined
            if (lives.get(id) === l && outs.get(run) === x)
              broadcast('output', { session: id, id: run, tail: outputTail(x.buf) })
          }, OUTPUT_MS)
        },
        256,
      ) // a long line without a newline yet (a progress bar) shows too
      outs.set(run, (o = x))
    }
    o.take(chunk)
  }
  const outEnd = (l: Live | undefined, run: string) => {
    clearTimeout(l?.outs?.get(run)?.timer)
    l?.outs?.delete(run)
  }
  // A block the agent is still writing (AdapterEvent delta), redacted as it streams, to the chat's subscribers as what
  // it gained at most every LIVE_MS, whole every LIVE_FULL_MS. Its completed text or thinking (of its parent: the main
  // thread's or a sub-agent's) drops it (textsEnd), and so do its sub-agent's result and the turn's end.
  function liveText(id: SessionId, l: Live, e: Extract<AdapterEvent, { type: 'delta' }>) {
    const texts = (l.texts ??= new Map())
    let o = texts.get(e.id)
    if (!o && l.textsDone?.has(e.id)) return
    if (!o) {
      const x: LiveBlock = {
        kind: e.kind,
        parent: e.parent,
        buf: '',
        take: () => {},
        send: () => {},
        end: 0,
        sent: 0,
        fullAt: 0,
      }
      const p = x.parent && { parent: x.parent }
      x.send = () => {
        x.timer = undefined
        if (lives.get(id) !== l || texts.get(e.id) !== x) return
        const now = Date.now()
        // whole when a client may lack it, or its gain is no longer kept; again with today's secrets on the way out:
        // one set mid-block hides in what went out before it
        if (now - x.fullAt >= LIVE_FULL_MS || x.end - x.sent > x.buf.length) {
          const chunk = capRedacted(x.buf, (s) => settings.redactStored(s, l.secrets), LIVE_CAP, 'tail', '')
          broadcast('live', { session: id, id: e.id, kind: x.kind, at: x.end - chunk.length, chunk, full: true, ...p })
          x.fullAt = now
        } else {
          const chunk = x.buf.slice(x.buf.length - (x.end - x.sent))
          broadcast('live', { session: id, id: e.id, kind: x.kind, at: x.sent, chunk, ...p })
        }
        x.sent = x.end
      }
      x.take = redactStream(
        () => settings.secretLines(l.secrets),
        (d) => {
          x.buf = (x.buf + d).slice(-2 * LIVE_CAP)
          x.end += d.length
          x.timer ??= setTimeout(x.send, LIVE_MS)
        },
        1, // the line still being written goes too
      )
      texts.set(e.id, (o = x))
    }
    o.take(e.chunk)
  }
  // all, or those of a kind and a parent (undefined: the main thread's)
  const textsEnd = (l: Live, end?: { kind?: LiveKind; parent?: string; id?: string }) => {
    for (const [k, x] of l.texts ?? [])
      if (!end || (end.id ? k === end.id : (!end.kind || x.kind === end.kind) && x.parent === end.parent))
        (clearTimeout(x.timer), l.texts!.delete(k), (l.textsDone ??= new Set()).add(k))
  }
  // The agent's calls end with its turn or its process (one interrupted gets no result); shells run on, and so does a
  // call a running background task carries on (BgTask.tool: a codex terminal), its output session.taskOutput's.
  const bgCall = (l: Live, run: string) =>
    [...(l.tasks?.values() ?? [])].some((x) => x.task.status === 'running' && x.task.tool === run)
  const callsEnd = (l: Live) => {
    for (const run of l.outs?.keys() ?? []) if (!l.shells?.has(run) && !bgCall(l, run)) outEnd(l, run)
    textsEnd(l)
    l.textsDone = undefined
  }
  const setStatus = (id: SessionId, status: SessionStatus) => {
    db.setStatus(id, status)
    broadcast('session', must(id))
    if (settled(status) && !limits.has(id)) mods().boardSettled(id)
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
  // A turn still waiting on an approval or question of the chat's, else just running.
  const turnStatus = (l: Live): SessionStatus => (l.asks.size ? 'needs-approval' : 'working')
  // A turn cut short (a stop, hostd's restart) leaves its chat idle, saying why; quiet: no broadcast (startup, no client yet).
  const cutShort = (s: Session, why: string, quiet = false) => {
    if (!midTurn(s.status)) return
    append(s.id, { type: 'error', message: why })
    ;(quiet ? db.setStatus : setStatus)(s.id, 'idle')
  }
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
    const told = allow ? [implementPlan(plan), message].filter(Boolean).join('\n\n') : message
    if (!told) {
      setStatus(p.session, 'idle')
      return {}
    }
    // The follow-up opens its own turn and holds board wakes until it settles.
    db.setStatus(p.session, 'idle')
    if (allow) setPlan(p.session, false) // before the send: an agent it starts starts out of plan mode
    try {
      return await api.send({ session: p.session, text: '' }, { told, ...(allow && { exitPlan: true }) })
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
    api.send(p, via).catch((e: Error) => {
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
      text,
    )
    if (t) await resume({ session: p.session, text: '' }, { told: t })
    return {}
  }
  // A plan's hand-off (session.create from) only while the source's plan waits: a retry, or one whose approve was lost,
  // runs no plan twice.
  const planWaits = (id: SessionId) => {
    const s = liveSession(id)
    if (
      ![...(lives.get(id)?.asks.values() ?? [])].some(
        (a) => a.ev.type === 'approval_request' && planOf(a.ev) !== undefined,
      )
    )
      throw new HostError('stale', `chat ${s.title} has no plan waiting to hand off`)
    return s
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

  let adapterStarts = 0
  // agent_session_id cleared, and the id the live chat kept with it: its adapter's next event stores its id again.
  function resetAgent(id: SessionId) {
    db.resetAgent(id)
    const l = lives.get(id)
    if (l) l.agentId = undefined
  }
  // Every event calls it: the row is read only when the adapter's id is not the one this adapter last had here.
  function syncAgentId(id: SessionId, l: Live, a: Adapter) {
    if (a.agentSessionId === l.agentId) return
    const s = db.get(id)
    if (s && a.agentSessionId && a.agentSessionId !== s.agentSessionId) {
      db.setAgentSessionId(id, a.agentSessionId)
      broadcast('session', must(id))
      nameAgent(id) // a chat renamed before its agent had a session
    }
    l.agentId = a.agentSessionId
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

  // The host's reviewer model for an auto chat's asks; none while it is stopped there (Session.autoStop).
  const reviewerOf = (id: SessionId, l: Live) =>
    must(id).permission === 'auto' && !l.autoStop
      ? settings.get({}).host.permissions?.review?.model || undefined
      : undefined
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
    if (l.edits?.delete(ev.id)) mcp?.decided?.(id, ev.id, allow)
    append(
      id,
      ev.type === 'question'
        ? { type: 'answered', id: ev.id, answers: null, ...(by && { by }) }
        : { type: 'approval_resolved', id: ev.id, decision: allow ? 'allow' : 'deny', ...(by && { by }) },
    )
  }
  // The human's own message or allow starts the reviewer again where it stopped.
  const reviewAgain = (id: SessionId, l: Live | undefined) => {
    if (!l?.reviews) return
    const stopped = !!l.autoStop
    l.reviews = l.autoStop = undefined
    if (stopped) broadcast('session', must(id))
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
    if (e.type === 'error' && limits.has(id)) l.limitFailed = true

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
      const ended = [...ts.values()].filter((x) => x.task.status !== 'running')
      for (const x of ended.slice(0, Math.max(0, ended.length - KEEP_TASKS))) ts.delete(x.task.id)
      return broadcast('session', must(id))
    }
    if (e.type === 'background') {
      if (l.bgLive === e.live) return
      l.bgLive = e.live
      return broadcast('session', must(id)) // Session.bg
    }
    if (e.type === 'title') return agentTitle(id, l, e.title)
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
      // The project's permission rules answer it before the human (a plan and a ticket_edit are always the human's):
      // the call and the rule's answer stay in the log; ask goes on to the human.
      const ours = planOf(e) === undefined && bareToolName(e.tool) !== 'ticket_edit'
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
    if (e.type === 'tool_result' && !bgCall(l, e.id)) outEnd(l, e.id) // a background task's call streams on
    const cuts = restartCuts(l)
    if (e.type === 'tool_result') l.calls?.delete(e.id)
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

  // The agent could not take its stored session back. Only a session the agent says is gone is forgotten, so the next
  // send starts a new one; one it still has (a broken binary, a bad hook, OOM), or one it cannot be asked about, is an
  // ordinary failure and the id stays. Asked with the host layers' env, not a project's. An agent whose sessions
  // cannot be read (importer.session null) is not asked: its own resume failure (resume: true) says the session is gone.
  // starts: the failed adapter's start (Live.starts); one started since makes the failure moot, its id is the row's now.
  async function resumeFailed(
    id: SessionId,
    agent: AgentKind,
    agentSessionId: string,
    message: string,
    starts: number,
  ) {
    const kept = await import('../adapters/import.ts')
      .then(async (m) =>
        (await m.importers[agent]()).session
          ? m.agentSession(agent, agentSessionId, settings.listEnv(agent), false)
          : null,
      )
      .catch(() => true)
    if (!db.has(id) || lives.get(id)?.starts !== starts) return
    if (kept) {
      append(id, { type: 'error', message })
      return setStatus(id, 'error')
    }
    resetAgent(id)
    append(id, {
      type: 'error',
      message: `cannot resume agent session ${agentSessionId}: ${message}; the next message starts a new one, without this chat's earlier context`,
    })
    setStatus(id, 'error')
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
    if (!l.limitHit && limits.has(id)) limits.finish(id, l.limitFailed)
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
    l.limitHit = l.limitFailed = false
    l.suggestion = undefined // the broadcast of the turn's status carries its clear
    l.startTaken = false
    l.started = Date.now()
    l.calls = undefined // a cut turn's calls ended with it
    append(id, { type: 'turn_start', turn: l.turn })
    setStatus(id, 'working')
  }

  // quiet: a failed start is recorded only if a turn began meanwhile (session.commands starts one unasked).
  function adapterFor(was: Session, quiet = false): Promise<Adapter> {
    const s = must(was.id) // the row as it is now: a configure may have changed its agent or permission since
    mods().liveWs(liveSession(s.id).workspace.id)
    const l = live(s.id)
    l.last = Date.now()
    if (l.adapter) return l.adapter
    const gen = (l.gen = {}),
      starts = (l.starts = ++adapterStarts)
    const resumed = s.agentSessionId
    // async: a settings failure (missing secret, broken project file) takes the start-failed path.
    const p = (async () => {
      const { secrets, ...start } = settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id))
      l.secrets = secretsNow(l, secrets) // before the factory runs: its errors are redacted too
      l.trusted = start.trusted
      l.envKey = envKeyOf(start)
      const inFeed = (l.inFeed = !mods().feedOff(s))
      // The env the agent process gets (the adapters spread hostd's own under it).
      const acc = (l.account = resolveAccount(s.agent, { ...process.env, ...start.env } as Record<string, string>))
      acc.then(
        (a) => knownAccounts.set(acc, a),
        () => {},
      )
      const agentPid = (pid: number) => void (l.gen === gen && (l.pid ??= pid)) // the first: a later child is not the agent
      const o = db.sessionOpts(s.id)
      const server = mcp?.spec(s.id, start.trusted, inFeed)
      const servers = server && mcp?.servers?.(s.id, server)
      return factory(s.agent)({
        ...(server && { mcp: server }),
        ...(servers && { servers }),
        ...((o.role || o.reviewOf || o.readOnly) && { disallowedTools: ROLE_DENIED_TOOLS }), // a factory role, a reviewer, a read-only subchat
        ...((o.reviewOf || o.readOnly) && { readOnly: true }),
        ...(settings.get({}).host.permissions?.codexServer && { shared: true }),
        cwd: s.workspace.dir,
        permission: s.permission === 'auto' ? 'ask' : s.permission, // hostd answers an auto chat's asks first
        resume: resumed ?? undefined,
        ...(resumed && { costUsd: db.cost(s.id) }),
        ...start,
        instructions: [start.instructions, server && mods().boardRules(s.id)].filter(Boolean).join('\n\n'),
        // an adapter's long-lived child is its agent (codex app-server, opencode serve, agy acp)
        spawned: (pid) => (agentPid(pid), scripts.track(pid)),
        agentPid,
        emit: (e) => {
          if (l.gen !== gen) return
          // An agent that resumes lazily (claude) exits saying so.
          if (e.type === 'exit' && e.resume && resumed && !usageLimit(e.message))
            return void (stopAdapter(s.id, 'exited'), resumeFailed(s.id, s.agent, resumed, e.message, starts))
          onEvent(s.id, e)
        },
        beforeTool: async () => {
          await l.ending // a turn begun behind the last one's end: its turn_start first, so this is its checkpoint
          if (l.gen !== gen || l.startTaken) return
          l.startTaken = true
          await safeCheckpoint(s.id, ref(s.id, l.turn, 'start'))
        },
      })
    })().then(
      (a) => {
        l.instance = a
        l.quietFailed = false
        syncAgentId(s.id, l, a)
        return a
      },
      async (e) => {
        l.adapter = l.gen = undefined
        mcp?.drop(s.id)
        const message = redact((e as Error).message, l.secrets)
        // Reported before the rejection: a caller (the factory's outage) reads the chat's error as it catches it.
        const limit = usageLimit(`agent start failed: ${message}`, { retry: true })
        if (limit && midTurn(must(s.id).status)) {
          hitLimit(s.id, l, limit)
          await endTurn(s.id)
        } else if (resumed && (e as { resume?: unknown }).resume === true)
          await resumeFailed(s.id, s.agent, resumed, `agent start failed: ${message}`, starts)
        else if (!quiet || must(s.id).status !== 'idle') {
          append(s.id, { type: 'error', message: `agent start failed: ${message}` })
          setStatus(s.id, 'error')
        }
        throw new Error(message)
      },
    )
    return (l.adapter = p)
  }

  const RESTARTS = 'project trust changed: the agent restarts with it'
  // What an agent's env comes from, hashed (it holds secret values): its env and binary, every settings layer's and
  // the secrets' part in them.
  const envKeyOf = (x: { env: Record<string, string>; binary?: string }) =>
    createHash('sha256')
      .update(JSON.stringify([x.env, x.binary ?? null]))
      .digest('hex')
  // The settings this agent's env comes from moved since its start. A start that fails now (a broken secrets.json)
  // moves nothing: the agent keeps running on what it has.
  const envMoved = (s: Session, l: Live) => {
    if (!l.envKey) return false
    try {
      return envKeyOf(settings.spawn(s.agent, s.workspace.projectId, db.sessionOpts(s.id))) !== l.envKey
    } catch {
      return false
    }
  }
  // The chat went out of the feed or came back since this agent's start: its tools and rules are as they were.
  const feedMoved = (s: Session, l: Live) => l.inFeed !== undefined && l.inFeed === !!mods().feedOff(s)
  // The project's trust moved since this agent's start. Settings that do not read now (kind settings) move nothing, as
  // envMoved: the agent keeps running with its trust.
  const trustMoved = (s: Session, l: Live) => {
    try {
      return l.trusted !== settings.trusted(s.workspace.projectId)
    } catch {
      return false
    }
  }
  // A settings write (settings.ts writes): a held agent whose env's settings moved shows it; an idle one restarts at its
  // next send (retrust).
  settings.writes.after = () => {
    for (const [id, l] of lives) {
      const s = l.adapter && db.get(id)
      if (s) setStale(id, l, (midTurn(s.status) || !!bgCount(l)) && (envMoved(s, l) || feedMoved(s, l)))
    }
  }
  // A chat's secrets as its agent starts: those it starts with and its secret answers, and each value an earlier start
  // had that these lack (a rotated one): the transcript and the human may still show it. Kept as NAME:n, a name no
  // stored secret has.
  const secretsNow = (l: Live, fresh: Record<string, string>) => {
    const now = { ...fresh, ...l.answers },
      vals = new Set(Object.values(now))
    const was = Object.entries(l.secrets ?? {}).filter(([, v]) => !vals.has(v))
    // the earlier ones keep their NAME:n, so a transcript's label stays; a value just left behind takes the next n
    for (const [n, v] of was) if (n.includes(':')) ((now[n] = v), vals.add(v))
    for (const [n, v] of was) {
      if (n.includes(':') || vals.has(v)) continue
      let i = 0
      while (Object.hasOwn(now, `${n}:${i}`)) i++
      now[`${n}:${i}`] = v
      vals.add(v)
    }
    return now
  }
  // Session.newSettings, broadcast when it flips.
  const setStale = (id: SessionId, l: Live, on: boolean) => {
    if (!!l.stale === on) return
    l.stale = on
    if (db.has(id)) broadcast('session', must(id))
  }
  // The project's trust or the settings the agent's env comes from moved since this idle chat's agent started, or
  // configure set options it can't take live (l.restart): it stops, to start with them as now, unless background tasks
  // run (they would die with it, a dev server say); then it waits for them, said once. A turn or background tasks
  // holding a settings restart: the chat shows it (Session.newSettings) till it runs.
  async function retrust(s: Session) {
    const l = lives.get(s.id)
    if (!l?.adapter) return
    const trust = trustMoved(s, l),
      env = !trust && (envMoved(s, l) || feedMoved(s, l))
    if (midTurn(s.status)) return setStale(s.id, l, env)
    if (!trust && !env && !l.restart) return void ((l.retrustSaid = false), setStale(s.id, l, false)) // changed back
    if (bgCount(l)) {
      if (!l.retrustSaid)
        append(s.id, {
          type: 'error',
          message: trust
            ? 'project trust changed: the agent keeps the old trust until its background tasks end'
            : env
              ? "settings changed: they apply once the agent's background tasks end"
              : "agent options changed: they apply once the agent's background tasks end",
        })
      l.retrustSaid = true
      setStale(s.id, l, env)
      return
    }
    l.retrustSaid = false
    await stopAdapter(s.id, 'trust')
    append(s.id, {
      type: 'error',
      message: trust
        ? RESTARTS
        : env
          ? 'settings changed: the agent restarts with them'
          : 'agent options changed: the agent restarts with them',
    })
  }

  // reason: said in the chat when background work ends with the agent.
  async function stopAdapter(id: SessionId, reason: StopReason) {
    const l = lives.get(id)
    l?.asks.clear() // dead ones too, no adapter holding them
    // its reviews went with it: a later adapter's ask under the same id is its own (a queued ask's record stays with
    // its run, so a close the agent made of it is logged when it comes up)
    l?.reviewing?.clear()
    const p = l?.adapter
    if (!l || !p) return
    const n = bgCount(l)
    const had = !!l.mcp
    l.adapter = l.instance = l.gen = l.bgLive = l.restart = l.agentId = l.envKey = l.inFeed = l.pid = l.mcp = undefined
    l.stale = false
    callsEnd(l)
    mcp?.drop(id)
    // Its background tasks die with the agent process.
    const running = [...(l.tasks?.values() ?? [])].filter((x) => x.task.status === 'running')
    for (const x of running) x.task = { ...x.task, status: 'stopped', endedAt: Date.now() }
    if (n && db.has(id)) append(id, { type: 'agent_stopped', reason, tasks: n })
    if ((n || had) && db.has(id)) broadcast('session', must(id)) // its tasks stopped, Session.bg and .mcp gone
    await (await p.catch(() => null))?.stop()
  }

  // The fork's agent session at its cut (handoff.ts nativeCut, AdapterFactory.fork), the chat's to resume; the agent
  // its create started stops; returns its id. Undefined: no such cut, no fork, or it failed: the chat takes the
  // transcript instead.
  async function nativeFork(s: Session) {
    const fork = factory(s.agent).fork
    const at = fork && nativeCut(db.events(s.id, 0))
    if (!at) return undefined
    const was = db.get(s.id)?.agentSessionId
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const opts = db.sessionOpts(s.id)
      const { binary, env } = settings.spawn(s.agent, s.workspace.projectId, opts)
      const { resume } = await Promise.race([
        fork(at, { cwd: s.workspace.dir, binary, env, signal: stop.signal, ...(opts.aside && { aside: true }) }),
        new Promise<never>(
          (_, no) => (timer = setTimeout(() => (stop.abort(), no(new Error('fork timed out'))), FORK_MS)),
        ),
      ])
      // a configure or another start meanwhile: that agent stays, the transcript goes
      if (liveSession(s.id).agent !== s.agent || db.get(s.id)?.agentSessionId !== was) return undefined
      await stopAdapter(s.id, 'switched')
      db.setAgentSessionId(s.id, resume)
      broadcast('session', must(s.id))
      return resume
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  function newId() {
    let id: SessionId
    do id = newSessionId()
    while (db.has(id) || lives.has(id) || db.list().some((s) => s.handle === id || s.aliases?.includes(id)))
    live(id) // reserve while create awaits git
    return id
  }

  // A spawn failure (missing secret) surfaces where the agent starts.
  const secretsOf = (a: AgentKind, project: ProjectId, o: object) => {
    try {
      return settings.spawn(a, project, o).secrets
    } catch {
      return {}
    }
  }
  // A defaultNamed workspace without a label takes its first titled chat's title.
  function retitle(id: SessionId, title: string) {
    db.setTitle(id, title)
    const w = must(id).workspace
    if (w.label || !defaultNamed(w)) return broadcast('session', must(id))
    db.setLabel(w.id, title)
    mods().wsChanged(w.id)
  }

  // Asks for a short title for the chat titled was from text (redacted); applied only while the chat still has was
  // and no rename came meanwhile. A workspace label taken from was follows, and so does its branch (renameBranch).
  // Failures are only logged.
  function autoTitle(id: SessionId, text: string, was: string) {
    const l = live(id)
    const token = (l.titling = {})
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), titling.timeoutMs)
    let secrets: Record<string, string> = {}
    void (async () => {
      const o = settings.listEnv('claude') // host layers only: no repo-controlled config
      secrets = o.secrets
      const t = await titling.title({ text, env: o.env, binary: o.binary, cwd: home, signal: ac.signal })
      const [line, second] = redact(t, secrets)
        .split('\n')
        .filter((x) => x.trim())
      const title = (line ?? '')
        .replace(/\s+/g, ' ')
        .replace(/^[\s"'`*«»“”„]+|[\s"'`*«»“”„.!?:;,…]+$/g, '')
        .slice(0, 60)
      const slug = second?.replace(/^[\s"'`*]+|[\s"'`*.]+$/g, '')
      const s = db.get(id)
      if (!title || l.titling !== token || s?.title !== was) return
      db.setTitle(id, title)
      if (s.workspace.label !== was) return broadcast('session', must(id))
      db.setLabel(s.workspace.id, title)
      mods().wsChanged(s.workspace.id)
      if (slug && slug.length <= 40 && /^[a-z0-9]+(-[a-z0-9]+){1,4}$/.test(slug))
        await mods().renameBranch(s.workspace.id, slug)
    })()
      .catch((e) =>
        console.warn(
          `duckdock hostd: auto title for ${id}: ${capRedacted(String((e as Error)?.message ?? e), (x) => redact(x, secrets), 2000, 'head')}`,
        ),
      )
      .finally(() => (clearTimeout(timer), l.titling === token && (l.titling = undefined)))
  }
  // The agent's own name for the chat: it retitles the chat and, as autoTitle's does, the workspace label taken from the
  // old title and a fresh duck worktree's placeholder branch (its slug from the title). Ignored while a rename in
  // duckdock has not reached the agent (nameAgent); its echo is the chat's title already.
  function agentTitle(id: SessionId, l: Live, t: string) {
    const s = must(id)
    const title = titleOf(redact(t, l.secrets))
    // a factory chat keeps hostd's title, which names its item and role
    if (db.renamed(id) || s.kind !== 'chat' || !title || title === titleOf(s.title)) return // titleOf: the echo of a rename's longer name
    l.titling = undefined
    db.setTitle(id, title)
    if (s.workspace.label !== s.title) return broadcast('session', must(id))
    db.setLabel(s.workspace.id, title)
    mods().wsChanged(s.workspace.id)
    const slug = slugOf(title)
    if (slug)
      mods()
        .renameBranch(s.workspace.id, slug)
        .catch((e) =>
          console.warn(
            `duckdock hostd: branch rename for ${id}: ${redact(String((e as Error)?.message ?? e), l.secrets)}`,
          ),
        )
  }
  // A rename in duckdock names the agent's session too: through the running agent (one without rename is left alone),
  // else as import reads it. Without an agent session yet, the first one takes it (syncAgentId). Best-effort: a failure
  // is only logged, and the agent's names keep waiting (agentTitle) until a later rename gets through.
  function nameAgent(id: SessionId) {
    const l = live(id)
    l.naming = (l.naming ?? Promise.resolve()).then(async () => {
      const s = db.get(id)
      if (!s?.agentSessionId || !db.renamed(id)) return
      const o = settings.listEnv(s.agent) // host layers only, as import
      try {
        const a = l.instance
        if (a?.agentSessionId === s.agentSessionId) {
          if (!a.rename) return
          await a.rename(s.title)
        } else await (await import('../adapters/import.ts')).renameAgentSession(s.agent, s.agentSessionId, s.title, o)
        if (db.get(id)?.title === s.title) db.setRenamed(id, false)
      } catch (e) {
        console.warn(
          `duckdock hostd: agent rename for ${id}: ${capRedacted(String((e as Error)?.message ?? e), (x) => redact(x, { ...o.secrets, ...l.secrets }), 2000, 'head')}`,
        )
      }
    })
  }

  async function insert(
    id: SessionId,
    agent: AgentKind,
    permission: Session['permission'],
    workspace: WorkspaceId,
    title: string,
    agentSessionId: string | null,
    opts?: object,
  ) {
    let w = db.workspace(workspace)!
    const got = await fromHub(w.projectId, { chat: id, ws: w.name, key: handleIn(w.projectId, w.name), aliases: [] })
    w = mods().liveWs(workspace) // still there after the hub's answer
    // the hub's, unless this host took it meanwhile (a concurrent start, a post's name): then a local one, sent after
    const handle = got && !heldIn(w.projectId).has(got) ? got : handleIn(w.projectId, w.name)
    db.insert(
      { id, agent, agentSessionId, status: 'idle', permission, title, createdAt: Date.now(), handle },
      workspace,
      opts,
    )
    if (got && got !== handle) void syncHandle(id)
    const s = must(id)
    broadcast('session', s)
    if (!s.parent) mods().boardChat(s, 'hatch')
    return s
  }
  const chatsIn = (project: ProjectId) => db.list().filter((x) => x.workspace.projectId === project)
  // What a project's chats but one hold (ducks.ts heldHandles): their handles and aliases, their ids (a handle never
  // shadows an id), and the names the board's posts of the last week carry (a removed chat's too).
  const heldIn = (project: ProjectId, but?: SessionId) => {
    const now = Date.now(),
      cs = chatsIn(project).filter((x) => x.id !== but),
      held = heldHandles(cs, now)
    for (const c of cs) held.add(c.id)
    for (const h of mods().boardHandles(project, now - HANDLE_HELD_MS, but)) held.add(h)
    return held
  }
  // A handle for a chat coming to a project: want (a moved chat's) if free, else its workspace's breed or the next.
  const handleIn = (project: ProjectId, ws: string, want?: string) => {
    const held = heldIn(project)
    return want && !held.has(want) ? want : handleFor(ws, held)
  }
  // A chat back from its archive whose handle another took meanwhile: a new one, less the aliases others hold now.
  function rehome(id: SessionId) {
    const s = must(id)
    const held = heldIn(s.workspace.projectId, id)
    if (s.handle && held.has(s.handle)) {
      db.setHandle(
        id,
        handleFor(s.workspace.name, held),
        (s.aliases ?? []).filter((a) => !held.has(a)),
      )
      broadcast('session', must(id))
    }
    void syncHandle(id) // live again on the hub too
  }
  // The handles of a project's origin, one set across its hosts (DD-237): the hub's answer to a chat's ask (server.ts
  // handlesVia). null: no origin, no hub, or none answering (the local one stands till the next join). A rename's
  // (fixed) refusal is thrown.
  let viaHub: (q: HandleAsk) => Promise<string> | null = () => null
  async function fromHub(project: ProjectId, q: Omit<HandleAsk, 'origin'>) {
    const origin = mods().boardOrigin(project),
      r = origin && viaHub({ ...q, origin })
    if (!r) return null
    return r.catch((e: unknown) => {
      if (q.fixed && isKind(e, 'refused')) throw e
      return null
    })
  }
  // A chat's handle and aliases to its origin's hub (a join, a restore, a move): one the hub gives another is renamed
  // here, its old one kept as an alias (the hub learns it at the next sync).
  async function syncHandle(id: SessionId) {
    const s = db.get(id)
    if (!s?.handle) return
    const gone = s.archivedAt ?? s.workspace.archivedAt
    const got = await fromHub(s.workspace.projectId, {
      chat: id,
      ws: s.workspace.name,
      key: s.handle,
      aliases: s.aliases ?? [],
      ...(gone !== undefined && { gone }),
    })
    const now = db.get(id)
    if (!got || !now || got === now.handle || heldIn(now.workspace.projectId, id).has(got)) return
    const r = renamed(now, new Set(), got)
    db.setHandle(id, r.handle, r.aliases)
    broadcast('session', must(id))
  }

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

  const configuring = new Map<string, Promise<Session>>() // session.configure calls in flight, by chat
  async function configureNow(
    p: Params<'session.configure'>,
    check: (
      agent: AgentKind,
      project: ProjectId,
      model?: string,
      effort?: string,
      fast?: boolean,
      options?: Record<string, string>,
    ) => void | Promise<void>,
  ) {
    const s = liveSession(p.session)
    if (p.aside === false) {
      // Keep: only the aside's flag, its agent untouched
      if (Object.keys(p).some((k) => k !== 'session' && k !== 'aside')) throw new Error('aside changes alone')
      const opts = db.sessionOpts(s.id)
      delete opts.aside
      db.setSessionOpts(s.id, opts)
      broadcast('session', must(s.id))
      return must(s.id)
    }
    if (p.permission && !p.agent) throw new Error('permission changes only with agent')
    if (p.agent && !s.agentOpen)
      throw new HostError('refused', "a chat's agent changes only before its first message after a fork")
    // A new agent: its own picks from p alone, plan as session.create sets it.
    const to = p.agent && p.agent !== s.agent ? p.agent : undefined
    const agent = to ?? s.agent
    if (to && !settings.agentOn(to)) throw new HostError('refused', agentOffText(to))
    const fresh = (opts: ReturnType<typeof db.sessionOpts>) => {
      if (!to) return
      for (const k of ['model', 'effort', 'fast', 'options', 'plan'] as const) delete opts[k]
      if (AGENT_TRAITS[to].plan && planOn(settings.effective(s.workspace.projectId).plan)) opts.plan = true
    }
    // p's changes, applied to the opts as read now and again, at the end, to the opts as they are then (the agent may
    // have ended plan mode meanwhile)
    const change = (opts: ReturnType<typeof db.sessionOpts>) => {
      fresh(opts)
      for (const k of ['model', 'effort'] as const) {
        const v = p[k]
        if (v === null) delete opts[k]
        else if (v !== undefined) opts[k] = v
      }
      if (p.fast === null || p.fast === false) delete opts.fast
      else if (p.fast) opts.fast = true
      if (p.plan === null || p.plan === false) delete opts.plan
      else if (p.plan) {
        if (!AGENT_TRAITS[agent].plan) throw new Error(`${agent} has no plan mode`)
        opts.plan = true
      }
      if (p.readOnly === false) {
        delete opts.readOnly
        if (!p.plan) delete opts.plan // the plan mode read-only put on (antigravity's)
      } else if (p.readOnly) {
        if (!s.parent) throw new Error('only a subchat is made read-only')
        opts.readOnly = true
      }
      if (p.options !== undefined) {
        const o: Record<string, string> = { ...opts.options }
        for (const [k, v] of Object.entries(p.options)) {
          if (v === null) delete o[k]
          else o[k] = v
        }
        if (Object.keys(o).length) opts.options = o
        else delete opts.options
      }
    }
    const opts = db.sessionOpts(s.id)
    change(opts)
    if (AGENT_TRAITS[agent].providers && opts.model !== undefined && !/^[^/]+\/.+$/.test(opts.model))
      throw new Error(`${agent} model must be provider/model, got ${opts.model}`)
    const v = settings.spawn(agent, s.workspace.projectId, opts)
    await check(agent, s.workspace.projectId, v.model, v.effort, v.fast, v.options)
    // after an await: still before the chat's first message, and no other agent took it meanwhile
    const open = () => {
      const n = liveSession(s.id)
      if (!n.agentOpen || n.agent !== s.agent)
        throw new HostError('refused', "a chat's agent changes only before its first message after a fork")
      return n
    }
    if (p.agent && !to && p.permission) {
      open()
      await stopAdapter(s.id, 'idle') // one session.commands started runs with the old permission
      const n = open()
      db.setAgent(s.id, n.agent, p.permission, n.title) // the agent as it is: its permission alone
    }
    if (to) {
      open()
      await stopAdapter(s.id, 'idle') // one session.commands started: it is the old agent's
      open() // synchronously from here to setAgent: a send waits for this configure (configuring)
      resetAgent(s.id)
      const l = lives.get(s.id)
      if (l) l.secrets = secretsNow(l, secretsOf(to, s.workspace.projectId, db.sessionOpts(s.id))) // the old ones kept
      db.setAgent(
        s.id,
        to,
        p.permission ?? settings.defaultPermission(to, s.workspace.projectId) ?? 'bypass',
        handoffTitle(s, to),
      )
      const opts = db.sessionOpts(s.id)
      change(opts)
      db.setSessionOpts(s.id, opts)
      broadcast('session', must(s.id))
      return must(s.id)
    }
    // after the awaited check: the opts as they are now (plan may have ended), with p's changes
    let now = db.sessionOpts(s.id)
    change(now)
    const { model, effort, fast, options, plan } = settings.spawn(s.agent, s.workspace.projectId, now)
    const l = lives.get(s.id),
      started = l?.adapter
    const a = await started?.catch(() => null)
    const r = await a
      ?.configure?.({ model, effort, ...(fast && { fast }), ...(options && { options }), ...(plan && { plan }) })
      .catch((e: Error) => {
        throw new Error(redact(e.message, l?.secrets))
      })
    const after = lives.get(s.id)
    // An adapter started meanwhile took the opts stored before this: it restarts with these before the next turn. Its
    // read-only switch is the agent's start: it restarts too.
    const flipped = p.readOnly !== undefined && !!p.readOnly !== !!s.readOnly
    if (after?.adapter && (r === 'restart' || after.adapter !== started || flipped)) after.restart = true
    change((now = db.sessionOpts(s.id)))
    db.setSessionOpts(s.id, now)
    broadcast('session', must(s.id))
    return must(s.id)
  }

  const subchatsOf = (id: SessionId) => db.list().filter((c) => c.parent === id)
  const liveSecrets = (id: SessionId) => lives.get(id)?.secrets
  const bgOf = (id: SessionId) => bgCount(lives.get(id))
  const shellsOf = (id: SessionId) => lives.get(id)?.shells?.size ?? 0
  // stopAll's share: every shell and agent stopped, then the event handling under way waited for.
  async function stopTurns() {
    for (const id of lives.keys()) stopShells(id)
    await Promise.all([...lives.keys()].map((id) => stopAdapter(id, 'hostd')))
    // An event's handling under way (a turn's end awaits its checkpoint) still writes the DB, and may queue a diff.
    // oxlint-disable-next-line typescript/await-thenable -- `ending` is optional; Promise.all takes undefined
    await Promise.all([...lives.values()].map((l) => l.ending))
  }

  const api = {
    // The chat's pending asks, oldest first: a question's id and questions, or an approval's id and null (the factory's).
    // Redacted as its event was: a question may repeat an earlier secret answer.
    secrets: (id: SessionId) => lives.get(id)?.secrets ?? {}, // the chat's resolved ones, as its events are redacted with
    asks: (id: SessionId) => {
      const l = lives.get(id)
      return [...(l?.asks ?? [])].map(([k, { qs }]): [string, Question[] | null] => [k, qs && redact(qs, l!.secrets)])
    },
    list: () => db.list().map(withTasks),
    // The live chat's account, as its adapter's start resolves it; none before its first start.
    account: (id: SessionId) => lives.get(id)?.account,
    onItem: (f: typeof itemOf) => void (itemOf = f),
    touch: (id: SessionId) => void (db.has(id) && broadcast('session', must(id))), // its row again: its asking changed
    // Chats a hostd replace would cut short: a turn under way, or background work.
    busy: () => db.list().map(withTasks).filter(atWork).length,

    // check: as configure's. link: a plan's hand-off's and fork's; factory: the line's, kept in the chat's own row (its
    // tracker writes are refused, trackers.ts), so it goes with the chat and its id reused later is a new chat.
    async create(
      p: Params<'session.create'>,
      check: (
        agent: AgentKind,
        project: ProjectId,
        model?: string,
        effort?: string,
        fast?: boolean,
        options?: Record<string, string>,
      ) => void | Promise<void> = () => {},
      link?: {
        handoffFrom?: SessionId
        title?: string
        factory?: boolean
        reviewer?: boolean
        role?: string
        product?: boolean
        startedBy?: SessionId
        reviewOf?: SessionId
        itemReviewOf?: SessionId
        parent?: SessionId
        readOnly?: boolean
        aside?: boolean
      },
    ) {
      if (!settings.agentOn(p.agent)) throw new HostError('refused', agentOffText(p.agent))
      const w = mods().liveWs(p.workspace)
      const src = p.from && planWaits(p.from) // checked before the chat is made
      const { plan, ...opts } = checkSessionOpts(p)
      if (plan && !AGENT_TRAITS[p.agent].plan) throw new Error(`${p.agent} has no plan mode`)
      if (AGENT_TRAITS[p.agent].plan && (plan ?? planOn(settings.effective(w.projectId).plan)))
        Object.assign(opts, { plan: true })
      const { model, effort, fast, options } = settings.spawn(p.agent, w.projectId, opts) // fail now, naming a missing secret, rather than on first send
      await check(p.agent, w.projectId, model, effort, fast, options)
      mods().liveWs(p.workspace) // still there after a check that listed the agent's models
      if (p.from) planWaits(p.from) // the source too
      const [pics, docs] = attachmentsOf(p)
      if ((pics.length || docs.length) && p.prompt?.startsWith('/'))
        throw new Error('a slash command takes no images or files') // as send would, after the chat was made
      const id = newId()
      const permission = p.permission ?? settings.defaultPermission(p.agent, w.projectId) ?? 'bypass'
      await insert(id, p.agent, permission, w.id, link?.title ?? w.name, null, {
        ...opts,
        ...(link?.handoffFrom && { handoffFrom: link.handoffFrom }),
        ...(link?.factory && { factory: true }),
        ...(link?.reviewer && { reviewer: true }),
        ...(link?.role && { role: link.role }),
        ...(link?.product && { product: true }),
        ...(link?.startedBy && { startedBy: link.startedBy }),
        ...(link?.reviewOf && { reviewOf: link.reviewOf }),
        ...(link?.itemReviewOf && { itemReviewOf: link.itemReviewOf }),
        ...(link?.parent && { parent: link.parent }),
        ...(link?.readOnly && { readOnly: true }),
        ...(link?.aside && { aside: true }),
      }) // send titles it
      // A fork's or handoff's chat comes titled, so send's retitle skips it: it labels the workspace as retitle would,
      // unless its source was untitled (still named as its workspace).
      const from = link?.handoffFrom ? db.get(link.handoffFrom) : undefined
      if (link?.title && from && from.title !== from.workspace.name && !w.label && defaultNamed(w))
        (db.setLabel(w.id, link.title), mods().wsChanged(w.id))
      if (src) append(src.id, { type: 'handoff', to: id, agent: p.agent })
      // the bytes read above, inline: a blob is read once
      const images = pics.map((x) => ({
        mime: x.mime,
        data: x.buf.toString('base64'),
        ...(x.name && { name: x.name }),
        ...(x.n && { n: x.n }),
      }))
      const files = docs.map((x) => ({ name: x.name, data: x.buf.toString('base64'), ...(x.n && { n: x.n }) }))
      if (p.prompt || images.length || files.length)
        await api.send(
          {
            session: id,
            text: p.prompt ?? '',
            ...(images.length && { images }),
            ...(files.length && { files }),
          },
          src ? { planFrom: src.id } : {},
        )
      return must(id)
    },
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
    async import(p: Params<'session.import'>) {
      // An archived chat's transcript (workspace.history lists it): that chat comes back, its events with it.
      const archived = db
        .list()
        .find((s) => s.archivedAt && s.agent === p.agent && s.agentSessionId === p.agentSessionId)
      if (archived) return api.restore({ session: archived.id })
      const { agentSession } = await import('../adapters/import.ts')
      const o = settings.listEnv(p.agent) // the host layers: there is no project yet
      const found = await agentSession(p.agent, p.agentSessionId, o).catch((e: Error) => {
        throw new Error(redact(e.message, o.secrets))
      })
      if (!found) throw new Error(`${p.agent} session ${p.agentSessionId} not found`)
      const history = found.events
      const into = p.workspace === undefined ? null : mods().liveWs(p.workspace)
      const proj = into ? mods().mustProject(into.projectId) : await mods().addProject(found.cwd)
      const folder = () => db.workspaces(proj.id).find((x) => x.mode === 'folder')
      // A concurrent import may create the folder workspace first: use theirs.
      const created =
        into
        ?? folder()
        ?? (await mods()
          .createWorkspace({ project: proj.id, mode: 'folder' })
          .catch((e) => {
            const w = folder()
            if (!w || mods().projectRemoving(proj.id)) throw e
            return w
          }))
      const w = mods().liveWs(created.id)
      const id = newId()
      const s = await insert(
        id,
        p.agent,
        p.permission ?? settings.defaultPermission(p.agent, proj.id) ?? 'bypass',
        w.id,
        `${p.agent} ${p.agentSessionId.slice(0, 8)}`,
        p.agentSessionId,
      )
      // Stored as the agent's live output is (append redacts and caps), with the secrets it will start with; a
      // failing lookup fails adapterFor below, as for any chat, and the stored secrets still apply.
      try {
        live(id).secrets = settings.spawn(p.agent, proj.id, {}).secrets
      } catch {}
      if (history instanceof Error)
        append(id, {
          type: 'error',
          message: `could not read the ${p.agent} session's history: ${redact(history.message, o.secrets)}`,
        })
      else for (const e of history) append(id, e)
      if (syncTodos(id)) broadcast('session', must(id))
      // The agent's own name for it; else titled as a send would title it, from its first message.
      const named = found.title && titleOf(redact(found.title, live(id).secrets))
      const first =
        history instanceof Error ? undefined : history.find((e) => e.type === 'user' && !e.text.startsWith('/'))
      const text = first?.type === 'user' ? redact(first.text, live(id).secrets) : ''
      const was = named || titleOf(text)
      if (was) {
        db.setTitle(id, was)
        broadcast('session', must(id)) // insert told the clients its placeholder
        if (!named && AGENT_TRAITS[p.agent].autoTitle && text.trim().split(/\s+/).length > titling.words)
          autoTitle(id, text, was)
      }
      await adapterFor(s)
      return must(id)
    },
    // via: hostd's own (Via); a relay's send the agent never took rejects. still is asked after the awaits below.
    // queue: queued while msgQueue.holds, at once and again at the commit below (a turn may have begun meanwhile).
    async send(
      p: Params<'session.send'>,
      { relay, still, origin, planFrom, told, exitPlan, limit, queue, fromQueue, receipt }: Via = {},
    ) {
      await configuring.get(p.session)?.catch(() => {}) // an agent switch under way: this goes to the agent it leaves
      await lives.get(p.session)?.ending // lives.get: no entry for an id liveSession has not checked
      const checked = () => {
        const s = liveSession(p.session)
        mods().liveWs(s.workspace.id)
        notReleased(s)
        if (p.text.length > MAX_SEND)
          throw new Error(`message too long (${p.text.length} characters, at most ${MAX_SEND})`)
        // A plan's mirror is the first message of the chat that continues planFrom: a copy's (its forked event's
        // from), else a hand-off's (handoffFrom).
        if (planFrom) {
          const fk = db.lastEvent(s.id, 'forked'),
            said = db.lastEvent(s.id, 'user')
          if ((fk ? fk.from : s.handoffFrom) !== planFrom || (said && said.seq > (fk?.seq ?? 0)))
            throw new HostError('refused', `a plan from chat ${planFrom} is not the first message of chat ${s.title}`)
        }
        const [pics, docs] = attachmentsOf(p)
        // A slash command is sent alone: context in its text would become its arguments (a template may run them).
        // After told it is plain text: told must reach the agent now.
        const cmd = (!told || !!limit?.replay) && p.text.startsWith('/')
        if (cmd && (pics.length || docs.length)) throw new Error('a slash command takes no images or files')
        return { s, pics, docs, cmd }
      }
      if (queue && msgQueue.holds(p.session)) {
        const { s, pics, docs } = checked()
        return msgQueue.enqueue(s, p, pics, docs)
      }
      // Sent while dead asks wait: they are declined; after what was answered, if any, it resumes the cut turn, else
      // their turn ends and this starts the next.
      const d = lives.get(p.session)
      if (d && deadOf(d).length) {
        liveSession(p.session)
        const t = await deadReply(p.session, d)
        if (t) return resume(p, { relay, still, origin, planFrom, told: t, fromQueue })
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
      const ctx = context ?? [note, bash, told].filter(Boolean).join('\n\n')
      const steers = AGENT_TRAITS[s.agent].steersCommand
      if (liveSession(s.id).agent !== s.agent) throw new Error(`chat ${s.title} changed its agent; send again`)
      // The commit: from here to startTurn nothing awaits, so the queue's decision holds.
      if (still && !still()) return {}
      if (queue && msgQueue.holds(s.id)) return msgQueue.enqueue(s, p, pics, docs)
      if (fromQueue?.steer && midTurn(sendStatus(must(s.id))) && !AGENT_TRAITS[s.agent].steersMidTurn)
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
        ...(context && (!cmd || steers) && { context }),
        ...(forkNow && { native: s.agent }),
        ...(refs.length && { images: refs }),
        ...(stored.refs.length && { files: stored.refs }),
        ...(relay && { relay: relay.id }),
        ...(origin && { origin }),
        ...(planFrom && { planFrom }),
      }
      let ev: SessionEvent | undefined
      db.raw.transaction(() => {
        if (row) db.dequeue(s.id, row.id) // still saw it: no await since
        if (!limit?.replay && (p.text || !told)) ev = append(s.id, said)
        if (p.rid) cx.done(p.rid, {})
      })()
      fromQueue?.handed()
      if (!told && human(said)) reviewAgain(s.id, l) // the human's own words start the reviewer again
      const title = !relay && !origin && s.title === s.workspace.name && titleOf(redact(p.text, l.secrets))
      if (title) retitle(s.id, title)
      if (title && !cmd && AGENT_TRAITS[s.agent].autoTitle && p.text.trim().split(/\s+/).length > titling.words)
        autoTitle(s.id, redact(p.text, l.secrets), title)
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
      if (l) dismissProposal(p.session, l)
      if (l && deadOf(l).length) await deadReply(p.session, l) // declined: their turn ends
      // the live ones: those the adapter's interrupt drops (its ask_closed) are the human's declines; one it keeps (a
      // background sub-agent's) waits on
      if (l) l.interrupted = new Set([...l.asks.keys(), ...(l.reviewing?.keys() ?? [])])
      await (await l?.adapter)?.interrupt()
      return {}
    },

    async taskOutput(p: Params<'session.taskOutput'>) {
      must(p.session)
      const l = lives.get(p.session)
      const x = l?.tasks?.get(p.task)
      if (!x) throw new Error(`no task ${p.task} in session ${p.session}`)
      if (!x.out) {
        // no file: its call's output as it streamed (liveOut), redacted, while the task runs (a codex terminal)
        const o = x.task.tool ? l?.outs?.get(x.task.tool) : undefined
        return { text: o?.buf ?? '', truncated: !!o?.cut }
      }
      // The path is the agent's: never duckdock's own files, also not through a link or a parent swapped for one.
      const own = new Error(`task ${p.task} output is one of duckdock's own files`)
      let fd: number, real: string
      try {
        real = realpathSync(x.out)
        if (mods().ownFile(real)) throw own
        fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) // a FIFO can't block us
      } catch (e) {
        if (e === own) throw e
        return { text: '', truncated: false } // not written yet, or cleaned up
      }
      try {
        const st = fstatSync(fd)
        let again: string, st2
        try {
          again = realpathSync(x.out)
          st2 = statSync(again)
        } catch {
          return { text: '', truncated: false }
        }
        if (mods().ownFile(again) || st2.dev !== st.dev || st2.ino !== st.ino) throw own
        if (!st.isFile()) throw new Error(`task ${p.task} output is not a file`)
        // A secret's length more is read before the tail, and the tail starts where no secret runs (redact.ts): a
        // secret its start falls in is dropped whole, and the part of one begun before the read is in what is dropped.
        // An agent's is its transcript: a longer tail, shown as a chat (whole lines only, redacted once parsed). ponytail:
        // parsed again on every read; keep the chat by offset if a poll of a long transcript shows.
        const agent = x.task.kind === 'agent',
          tail = agent ? AGENT_TAIL : TASK_TAIL
        const lines = settings.secretLines(l!.secrets)
        const more = Math.max(0, Math.min(Math.max(0, ...lines.map(([, v]) => Buffer.byteLength(v))), st.size - tail))
        const buf = Buffer.alloc(Math.min(st.size, tail + more))
        let n = 0
        for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, st.size - buf.length + n));) n += r
        // A cut tail may start mid-character: drop its continuation bytes.
        let i = 0
        if (st.size > buf.length) while (i < 3 && i < n && (buf[i]! & 0xc0) === 0x80) i++
        const raw = buf.subarray(i, n).toString('utf8')
        if (agent) {
          const chat = (await import('../adapters/claude.ts')).agentChat(raw)
          return {
            text: capRedacted(chat, (s) => redact(s, l!.secrets), TASK_TAIL, 'tail'),
            truncated: st.size > tail || chat.length > TASK_TAIL,
          }
        }
        const at = safeAt(raw, lines, more > i ? buf.subarray(i, more).toString('utf8').length : 0, 'forward')
        return { text: redact(raw.slice(at), l!.secrets), truncated: st.size > TASK_TAIL }
      } finally {
        closeSync(fd)
      }
    },

    async stopTask(p: Params<'session.stopTask'>) {
      liveSession(p.session)
      const l = lives.get(p.session)
      if (l?.tasks?.get(p.task)?.task.status !== 'running')
        throw new Error(`no running task ${p.task} in session ${p.session}`)
      const a = await l.adapter
      if (!a?.stopTask) throw new Error(`session ${p.session} cannot stop a task`)
      await a.stopTask(p.task)
      return {}
    },

    async mcpRestart(p: Params<'session.mcpRestart'>) {
      liveSession(p.session)
      const a = await lives.get(p.session)?.adapter
      if (!a?.mcpRestart) throw new Error(`session ${p.session} cannot restart an MCP server`)
      await a.mcpRestart(p.server)
      return {}
    },

    async approve(p: Params<'session.approve'>) {
      liveSession(p.session)
      const l = lives.get(p.session),
        ask = l?.asks.get(p.id),
        none = new Error(`no pending approval ${p.id} in session ${p.session}`)
      // Pending requests die with their adapter (stop, exit); a hostd restart's are dead until answered (openAsks).
      if (!l || ask?.ev.type !== 'approval_request') throw none
      if (
        p.to
        && (planOf(ask.ev) === undefined
          || removingSessions.has(p.to)
          || !handOffOk(p.session, p.decision, db.get(p.to) ?? undefined, p.host))
      )
        throw new HostError('stale', `session ${p.to} is no chat this plan was handed off to`)
      if (p.stop && (p.decision !== 'deny' || p.to || planOf(ask.ev) !== undefined))
        throw new Error('stop goes with deny, on a request that is no plan')
      if (ask.ev.tool === CODEX_PLAN) return answerProposal(p, l, ask.ev)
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
      const a = await l.adapter
      a.approve(p.id, decision, steer ? undefined : p.message, p.to || p.stop ? true : undefined)
      if (p.to) (stopShells(p.session), (l.interrupted = new Set(l.asks.keys())), await a.interrupt())
      if (p.stop) await api.interrupt({ session: p.session }) // as the human's interrupt: queue, shells, the other asks
      // An agent that takes no message mid-turn gets it after the turn, from the queue.
      if (steer) {
        const s = db.get(p.session)
        const via: Via = s && !AGENT_TRAITS[s.agent].steersMidTurn ? { queue: true } : {}
        await api.send({ session: p.session, text: steer }, via)
      }
      return {}
    },

    async answer(p: Params<'session.answer'>) {
      liveSession(p.session)
      const l = lives.get(p.session),
        ask = l?.asks.get(p.id),
        adapter = l?.adapter
      if (!l || !ask?.qs || (!ask.dead && !adapter))
        throw new Error(`no pending question ${p.id} in session ${p.session}`)
      const qs = ask.qs
      const bad = (m: string) => new Error(`answers ${m}`)
      if (p.answers !== null) {
        if (!Array.isArray(p.answers) || p.answers.length !== qs.length)
          throw bad(`must be null or one array per question (${qs.length})`)
        qs.forEach((q, i) => {
          // over the questions, not the answers: a sparse array's holes are checked too
          const a = p.answers![i]
          if (!Array.isArray(a) || !a.every((x) => typeof x === 'string' && x.length > 0 && x.length <= MAX_SEND))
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
        const t = await deadReply(p.session, l, { type: 'answered', id: p.id, answers }, text)
        if (t) await resume({ session: p.session, text: '' }, { told: t })
        return {}
      }
      l.asks.delete(p.id)
      append(p.session, { type: 'answered', id: p.id, answers: p.answers && maskAnswers(qs, p.answers) })
      setStatus(p.session, turnStatus(l))
      ;(await adapter)?.answer?.(p.id, p.answers)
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
        l.titling = undefined
        retitle(s.id, cleanName(redact(p.title, l.secrets), 'title')) // redacted first: cleanName joins whitespace
        db.setRenamed(s.id, true)
        nameAgent(s.id)
      } else broadcast('session', must(s.id))
      return must(s.id)
    },

    // One at a time per chat: each reads, checks, applies and stores the opts the last one left (options merge per id).
    async configure(
      p: Params<'session.configure'>,
      check: (
        agent: AgentKind,
        project: ProjectId,
        model?: string,
        effort?: string,
        fast?: boolean,
        options?: Record<string, string>,
      ) => void | Promise<void> = () => {},
    ) {
      const run = (configuring.get(p.session) ?? Promise.resolve()).catch(() => {}).then(() => configureNow(p, check))
      configuring.set(p.session, run)
      try {
        return await run
      } finally {
        if (configuring.get(p.session) === run) configuring.delete(p.session)
      }
    },

    // For Remote Control (remote.ts): what goes to claude.ai redacted with today's secrets and the chat's own, an error
    // line in the chat, and its row sent out again.
    redactFor: <T>(id: SessionId, v: T) => settings.redactStored(v, lives.get(id)?.secrets),
    // Approvals still waiting (requests die with their adapter), as session.events gives them.
    pending(id: SessionId) {
      const l = lives.get(id),
        asks = [...(l?.asks.values() ?? [])].flatMap(({ ev }) => (ev.type === 'approval_request' ? [ev] : []))
      return settings.redactStored(asks, l?.secrets)
    },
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
      const s = must(p.session)
      const exe = settings.exe(s.agent)
      return { agentSessionId: s.agentSessionId, dir: s.workspace.dir, ...(exe && { exe }) }
    },

    async reclaim(p: Params<'session.reclaim'>) {
      const s = liveSession(p.session)
      await stopAdapter(s.id, 'released')
      setStatus(s.id, 'idle')
      await adapterFor(s)
      return {}
    },

    // A chat's subchats go with it, archive and restore too.
    remove(p: Params<'session.remove'>) {
      return once(removingSessions, p.session, async () => {
        const s = must(p.session)
        for (const c of subchatsOf(s.id)) await api.remove({ session: c.id })
        stopShells(s.id)
        msgQueue.clear(s.id, false)
        await stopAdapter(s.id, 'released') // the chat goes, and its line with it
        await removeCheckpoints(s.workspace.repoPath, s.id).catch(() => {}) // outside git: nothing to drop
        await stopAdapter(s.id, 'released') // belt: liveSession should have kept any new one from starting
        db.remove(s.id)
        if (!s.parent && !s.archivedAt) mods().boardChat(s, 'gone') // an archived one said its gone already
        lives.delete(s.id)
        images.drop(s.id)
        attachments.drop(s.workspace.dir, s.id) // a gone dir: nothing to drop
        broadcast('removed', { session: s.id })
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
      db.setChatArchived(s.id, Date.now())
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
    // A client subscribed to the chat (session.events): its open blocks go whole, past the reply, not at the next
    // LIVE_FULL_MS. Till then it drops their gains (store.ts): it joined mid-block.
    liveAgain(id: SessionId) {
      for (const x of lives.get(id)?.texts?.values() ?? []) ((x.fullAt = 0), (x.timer ??= setTimeout(x.send, LIVE_MS)))
    },
    // Where a chat's handle is asked (server.ts: the hub in process, else this host's hub, else none).
    handlesVia(f: typeof viaHub) {
      viaHub = f
    },
    // A join of this host's hub taken: each chat whose handle is still held goes to it again, a clash renamed here.
    handlesAgain() {
      const now = Date.now()
      for (const s of db.list()) if (heldHandles([s], now).size) void syncHandle(s.id)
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
