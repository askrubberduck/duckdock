import type {
  WarmStart,
  Account,
  Adapter,
  AdapterEvent,
  BgTask,
  LiveKind,
  McpTrouble,
  Question,
  SessionEvent,
} from '../../protocol.ts'
import { runningBg } from '../../protocol.ts'

// What the turn modules (sessions/turns.ts, -asks, -agent, -output, -starts) share: the Live type and its helpers,
// knownAccounts and ref.
export type Ask = Extract<SessionEvent, { type: 'approval_request' | 'question' }>
// A queued ask (Live.queued) and the agent's close of it, if one came before it came up
export type Queued = { id: string; closed?: { allowed: boolean } }
export interface Live {
  adapter?: Promise<Adapter>
  pid?: number // the agent's own process (AdapterStart.agentPid, spawned)
  instance?: Adapter
  agentId?: string | null // instance's agentSessionId as syncAgentId last saw it; a stop or a resetAgent clears it
  starts?: number // the current adapter's start, of all chats' (adapterStarts): resumeFailed's fence
  gen?: object // identifies the current adapter; events from stopped ones are dropped
  turn: number
  startTaken: boolean
  // pending approval_request (qs null) and question ids of the current adapter, oldest first; ev: as stored (Session.approval, .question).
  // away: the human answered it on claude.ai, its answer to come (AdapterEvent ask_away).
  // dead: one the turn a restart cut short left open (openAsks), no adapter holding its call (deadReply answers it).
  asks: Map<string, { qs: Question[] | null; ev: Ask; dead?: true; away?: true }>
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
  retrySeq?: number
  compacting?: Promise<unknown> // session.compact starting the agent, till its turn begins: a change of agent waits
  started?: number // the current turn's start
  retrustSaid?: boolean // the transcript says its restart for a trust change waits for background tasks
  restart?: boolean // configure set options the running adapter can't take live: it restarts before the next turn
  outdated?: true // the agent refused its model as too old: the next send starts it anew, an update may be in
  forking?: Promise<string | undefined> // nativeFork's one attempt, its agent session id: sends at once share it
  ctxSince?: number // context held back from an opencode command turn: the turn_start seq the next send checks from
  quietFailed?: boolean // a quiet start failed: the command list does not retry until a send starts the agent
  tasks?: Map<string, { task: BgTask; out?: string }> // Session.tasks, with the output file the agent named
  mcp?: McpTrouble[] // Session.mcp: its agent's troubled MCP servers, while the agent runs
  bgLive?: number // background tasks the agent process says it runs (AdapterEvent background), task events or not
  shells?: Map<string, () => void> // running session.shell runs: what stops each
  ran?: { command: string; output: string; exitCode: number | null }[] // ended since the last send, for its text
  outs?: Map<string, Out> // running shells' and tool calls' live output (liveOut), by their id
  files?: Map<string, string> // running calls' output files (AdapterEvent output_file), by their id
  texts?: Map<string, LiveBlock> // blocks the agent is still writing (liveText), by their id
  textsDone?: Set<string> // the turn's blocks ended: a late delta of one starts none
  calls?: Set<string> // the turn's tool calls without a result yet, by their id (Session.restartCuts)
  // the subagent starts hostd's check allowed (sessions/peers.ts subagentWhy), by call id, till their result or the turn's end
  subs?: Set<string>
  editCalls?: Set<string> // the turn's edit and shell calls without a result yet: each result reads Session.turnStat again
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
  opts?: Omit<WarmStart, 'resume' | 'signal'> // the agent's start as last made, for a keep-warm request (warmChat)
  // Keep warm (Session.keepWarm), from the last turn's end: ttl, its prompt cache's; at, its last request (the turn's
  // end, then each renewal's start); pings, the requests since; busy: one runs. Apart from last: no idle stop waits on it.
  warm?: { ttl: number; at: number; pings: number; busy?: true }
}
export interface Out {
  buf: string
  cut?: boolean // buf lost its start
  take: (d: string) => void
  timer?: ReturnType<typeof setTimeout>
}

// Accounts already resolved, by their promise: a turn's end tells its account only once known, never waits for it.
export const knownAccounts = new WeakMap<Promise<Account>, Account>()
// A turn's checkpoint refs.
export const ref = (id: string, turn: number, at: 'start' | 'end') => `${id}-${turn}-${at}`

// The background work an agent has: what dies with it. Its own count, where it gives one, covers kinds without
// task events.
export const bgCount = (l?: Live) =>
  runningBg(
    [...(l?.tasks?.values() ?? [])].map((x) => x.task),
    l?.bgLive,
  )
// A wait on the human a restart would not keep (openAsks): a secret question, or a call of the turn's still running
// besides the asked ones. An agent whose ask ids are not its call ids counts its asked call too: busy, as before.
export const restartCuts = (l?: Live) =>
  !!l?.asks.size
  && ([...l.asks.values()].some((a) => a.qs?.some((q) => q.secret)) || [...(l.calls ?? [])].some((c) => !l.asks.has(c)))
// end: the characters the block has had, redacted; sent: those gone out, at fullAt last whole. send: what goes now.
export type LiveBlock = Out & {
  kind: LiveKind
  parent?: string
  end: number
  sent: number
  fullAt: number
  send: () => void
}
