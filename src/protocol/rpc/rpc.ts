// JSON-RPC: the methods and their results, notifications, the agent-callable set, error kinds. Free of zod and node imports: the app bundles it.
import { Duration } from '../../lib/time.ts'
import type { FolderOpen } from '../../schema/params/folders.ts'
import type {
  ParamsOf,
  ProjectId,
  RelayChat,
  RelayPost,
  SessionId,
  TrackerArgs,
  WorkspaceId,
} from '../../schema/params/params.ts'
import type { AgentKind } from '../base.ts'
import type { Channel, Post } from '../board.ts'
import type { AgentUsage, HostLoad, HostOp } from '../host.ts'
import type { HubEpoch } from '../hub.ts'
import type { Session, SessionEvent } from '../session.ts'
import type { TrackerOp } from '../tracker.ts'
import type { LiveKind } from '../turn.ts'
import type { Project, Workspace } from '../workspace.ts'
import type { AutomationMethods } from './automation.ts'
import type { BoardMethods } from './board.ts'
import type { BoxMethods } from './box.ts'
import type { FactoryMethods } from './factory.ts'
import type { FolderMethods } from './folders.ts'
import type { HelperMethods } from './helper.ts'
import type { HostMethods } from './host.ts'
import type { HubMethods } from './hub.ts'
import type { KitMethods } from './kits.ts'
import type { NotesMethods } from './notes.ts'
import type { ScreenMethods } from './screen.ts'
import type { SessionMethods } from './session.ts'
import type { WorkspaceMethods } from './workspace.ts'

// JSON-RPC methods: name -> result. Params are PARAMS' (schema/params/params.ts), as Params<M>.
interface Methods
  extends
    HostMethods,
    WorkspaceMethods,
    SessionMethods,
    BoardMethods,
    FactoryMethods,
    HubMethods,
    KitMethods,
    FolderMethods,
    BoxMethods,
    ScreenMethods,
    AutomationMethods,
    HelperMethods,
    NotesMethods {}
export type Method = keyof Methods
// All a client hostd started itself (an agent, its shell, a script; hostd/peer.ts) may call: its chat's MCP token
// methods. Anything else speaks for the user (send, approve, deliver, enqueue, trust...), so an agent in bypass can
// neither approve its own work nor talk to another chat as the user: what these let an agent put on the line
// (factory.propose, factory.submit) waits for the user's go (or a rule's), and what it puts in a subchat
// (session.start, session.tell) stays in the human's bounds (SpawnBounds).
// A connection that calls only these methods gets no broadcasts (hostd/server/server.ts).
export const AGENT_METHODS = [
  'mcp.relay',
  'session.peers',
  'board.post',
  'board.read',
  'channel.create',
  'channel.invite',
  'channel.leave',
  'session.start',
  'session.tell',
  'session.close',
  'session.options',
  'session.read',
  'session.wait',
  'session.wake',
  'session.subagent',
  'session.denied',
  'session.review',
  'session.review_read',
  'artifact.publish',
  'artifact.threads_of',
  'artifact.reply',
  'url.ask',
  'box.run',
  'git.run',
  'heavy.start',
  'heavy.end',
  'screen.look',
  'screen.logs',
  'screen.open',
  'screen.act',
  'term.box',
  'term.agent_list',
  'term.agent_open',
  'term.agent_send',
  'term.agent_read',
  'term.agent_wait',
  'kit.agent_list',
  'kit.agent_read',
  'kit.agent_save',
  'automation.agent_draft',
  'notes.agent_save',
  'notes.agent_forget',
  'notes.agent_find',
  'helper.agent_ask',
  'helper.agent_look',
  'helper.agent_watch',
  'helper.agent_say',
  'helper.agent_answer',
  'helper.agent_build',
  'helper.agent_retry',
  'helper.agent_task',
  'mcp.agent_list',
  'mcp.agent_put',
  'factory.submit',
  'tracker.call',
  'factory.verdict',
  'factory.propose',
  'factory.result',
  'factory.ask',
  'factory.already',
  'factory.blocked',
  'factory.dispute_open',
] as const satisfies readonly Method[]
export type AgentMethod = (typeof AGENT_METHODS)[number]
const AGENT_SET: ReadonlySet<string> = new Set(AGENT_METHODS)
export const isAgentMethod = (m: string): m is AgentMethod => AGENT_SET.has(m)
// What a second run would do again (a chat, a send, a script, a pull, a factory move). Their params take rid, the
// client's uuid for one call: hostd runs a rid once and keeps it the host's retentionDays (hostd/once.ts), and a client
// that lost the answer sends it again with the same rid (client/hosts/conn.ts). A retry gets the first run's result for
// ONCE_MS, kind done after, and runs again once the row is gone; kind unknown if that run was cut before its end (a
// hostd restart). The agents' token methods (board.post,
// session.start, session.review) take it too, though the MCP server sends none: an
// agent's repeat is a new call. An agent's ticket_create and ticket_comment carry their own rid (hostd/trackers/trackers.ts).
export const ONCE: readonly Method[] = [
  'session.create',
  'session.fork',
  'session.return',
  'session.import',
  'session.send',
  'session.queue',
  'session.resumeLimit',
  'session.shell',
  'session.deliver',
  'session.compact',
  'board.post',
  'board.say',
  'channel.create',
  'session.start',
  'session.tell',
  'session.review',
  'workspace.create',
  'workspace.review',
  'script.run',
  'workspace.git',
  'factory.enqueue',
  'factory.act',
  'factory.foreman_ask',
  'factory.foreman_undo',
  'factory.chat_ask',
  'factory.release_signoff',
  'factory.release',
  'automation.run',
]
// A project's git remote unless project.setRemote names another (Project.remote).
export const DEFAULT_REMOTE = 'origin'
export const ONCE_MS = 30 * Duration.Day
// The host settings' retentionDays when unset: off, everything kept (the human, 2026-11-23). A number: a ONCE row and an
// untouched chat's events go after it (hostd/server/server.ts).
export const RETENTION_DAYS: number | 'off' = 'off'
// What a paired device (`duckdock serve --remote`, a phone) may not call; serve refuses it before hostd
// sees it (the human, 2026-11-25: the phone is a control panel, as the app). Its serve ops: REMOTE_DENIED_OPS (wire.ts).
export const REMOTE_DENIED: ReadonlySet<Method> = new Set<Method>([
  // The dock client's own roles: the hub, the MCP and tracker relays, kit sync's routes (the Mac's kitSyncClient), the
  // archive's pulls and restores (the Mac's or the hub's runner), the dock's layer and labs, the keepalive.
  'hub.set',
  'hub.join',
  'hub.leave',
  'hub.drop',
  'host.forget',
  'hub.answer',
  'board.relay',
  'hub.enqueue',
  'hub.move',
  'hub.resolve',
  'mcp.offer',
  'mcp.answer',
  'mcp.relay',
  'tracker.offer',
  'tracker.answer',
  'tracker.call',
  'tracker.sync',
  'issues.api', // the client's tickets go through it; a device's through serve's
  'kit.apply',
  'kit.drop',
  'vault.put',
  'vault.take',
  'vault.secrets',
  'vault.drop',
  'library.export',
  'library.import',
  'library.wipe',
  'library.wiped',
  // A kit brings MCP servers and an import brings its chats' variables: where a secret goes is the computer's to say
  // (serve/denied-write.ts). workspace.move, chat.move and chat.copy are serve's own.
  'kit.put',
  'kit.edit',
  'workspace.import',
  'workspace.importTask',
  'session.land',
  'kit.pending', // its fresh start erases a vault too
  'archive.write',
  'archive.restore',
  'archive.restoreTo',
  'archive.clean',
  'archive.now',
  'settings.dock',
  'settings.labs',
  'settings.group',
  'automation.sync',
  'automation.put',
  'automation.delete',
  // an order to an automation, a helper or the foreman is what it does, and so is a helper's own instruction
  'helper.put',
  'helper.remove',
  'helper.new',
  'helper.decide',
  'helper.set',
  'notes.put',
  'notes.forget',
  'notes.restore',
  // A bot speaks as the human: a device neither makes one nor sees the code that links it.
  'bot.connect',
  'bot.set',
  'bot.link',
  'bot.remove',
  'host.here', // the Mac's own; a phone tells serve --remote of its page (serve's op here)
  'pong',
  // Secret values never reach a device: the vault's value, a host's state.db (archive.read serves it). Nor does a
  // device delete a vault entry: it replaces a secret's value alone.
  'vault.get',
  'vault.delete',
  'archive.list',
  'archive.read',
  // No terminal on a device (but those of REMOTE_TERM, wire.ts, with its terminals on): a shell, nor a tool's install held for one (its queue would wait for no terminal).
  'session.shell',
  'term.attach',
  'term.open',
  'term.kill',
  'term.rename',
  'term.move',
  'term.give',
  'tool.terminal',
  'tool.terminalDone',
  // Commands on another host: the connection between the two hostds, a call to any alias of this host's, and who may run
  // commands here.
  'box.join',
  'box.use',
  'box.check',
  'box.grant',
  'box.revoke',
  'box.pool',
  'pool.explain',
  // A folder's stream, the hub that gets it from this machine, and the folders open here: between hostds, and the human's
  // own client.
  'folders.pipe',
  'folders.join',
  'folders.dial',
  'folders.hub',
  'folders.allow',
  'folders.allowed',
  'folders.file',
  'folders.aside',
  'folders.hosts',
  'screen.attach', // a page behind the host's own logins
  'screen.clear',
  'screen.profiles',
  'screen.devices',
])
export type Params<M extends Method> = ParamsOf[M]
export type Result<M extends Method> = Methods[M]

// Server -> client notifications. A client more than 16 MB behind in reading is disconnected; it
// reconnects and resyncs.
export interface Notifications {
  event: SessionEvent
  session: Session // any change to a session row (status, title, agentSessionId)
  removed: { session: SessionId }
  project: Project // added, or its trustMode / trustColor changed
  projectRemoved: { project: ProjectId }
  workspace: Workspace // created, or its setup state changed
  workspaceRemoved: { workspace: WorkspaceId }
  // Workspace setup state changes arrive as workspace notifications.
  script: { workspace: WorkspaceId; name: string; chunk: string } // output, redacted, whole lines where possible, batched ~50ms
  // A running session.shell's or tool call's (by id) output so far, to the session's subscribers: its tail (OUTPUT_LINES,
  // OUTPUT_TAIL; a line redrawn by \r as it shows last), redacted, whole lines where possible, at most every ~250 ms.
  // Not logged: the shell_end / tool_result is the record, and clients drop the tail with it.
  output: { session: SessionId; id: string; tail: string }
  // A tool call the agent is still writing (opencode streams its input; others send calls whole), to the session's
  // subscribers. Not logged: its tool_call follows; clients drop it then or at the turn's end.
  pending: { session: SessionId; id: string; name: string }
  // A block the agent is still writing (AdapterEvent delta), to the chat's subscribers, redacted, at most every ~100 ms:
  // chunk is its text from offset at on. A client appends a chunk only at its copy's end (at equals it); full, its
  // first, after a retry and then every ~2 s, is the block's whole text (its tail when long, redacted again, so at may
  // be below 0): a client replaces its copy and ends it at at plus the chunk's length. parent: a sub-agent's block (its
  // call's id). Not logged: its assistant_text or thinking (of the same parent) follows, and clients drop the block
  // then or at the turn's end.
  live: { session: SessionId; id: string; kind: LiveKind; at: number; chunk: string; full?: true; parent?: string }
  scriptExit: { workspace: WorkspaceId; name: string; code: number | null; startedAt?: number; endedAt?: number } // hostd's clock
  usage: { agent: AgentKind; usage: AgentUsage } // the cached agent.usage after a live update
  login: { id: string; ok: boolean; error?: string } // an agent.login's end, to every client
  notice: { workspace: WorkspaceId; text: string } // what hostd did not do on its own, and why (autoArchiveOnMerge)
  // The project's part of factory.list changed (hostd compares after every factory.* call and every 2 s): read it again.
  factory: { project: ProjectId }
  // To one connection that called tracker.offer: run op with the client's trackers, answer with tracker.answer.
  // trusted: the chat's project file is trusted (writes are refused otherwise). rid: an agent's create's or comment's
  // (its chat's id and tracker.call's rid), the same on its retry.
  'tracker.ask': { id: string; op: TrackerOp; args: TrackerArgs; trusted: boolean; rid?: string }
  member: { hub: HubEpoch | null } // this host took a hub's join, or its leave (host.info member)
  hub: { members: string[] } // hub.set changed this host's members (none: no longer a hub)
  trees: { pending: boolean } // a restore's worktrees: not all back (host.info trees), or all back now
  // To the hub's connection (the one whose hub.join this host took): its claim on key of origin, in epoch, before a
  // put; answer with hub.answer, the same answer for the same id. rid: the hub's factory.enqueue's whose put it is.
  // drop: a claim this host holds whose put failed (no item): the key free of it, placed by no one.
  // handle (DD-237): chat's handle in origin, key the one it wants (hub-policy.ts handleOf); granted with the handle it
  // holds now, key if free, else the hub's pick by ws's breed. fixed: a rename's, refused (kind refused) if held.
  // gone: when the chat left (archived or removed), its handle held a week after.
  'hub.ask':
    | { id: string; op: 'claim' | 'drop'; origin: string; key: string; epoch: number; rid?: string }
    | {
        id: string
        op: 'handle'
        origin: string
        key: string
        epoch: number
        chat: SessionId
        ws: string
        aliases: string[]
        fixed?: true
        gone?: number
      }
  // To the hub's connection: a post of this host's project of origin (not a channel's), written or hidden, for the
  // hub to relay to the other members of origin (board.relay). Sent from the outbox: again after a lost connection.
  'hub.post': { origin: string; epoch: number; post: RelayPost; chat?: RelayChat }
  // To the newest connection that offered server for origin: run method with params there for a chat of that git
  // origin, answer with mcp.answer.
  'mcp.ask': { id: string; server: string; method: 'tools/list' | 'tools/call'; params: unknown; origin: string }
  'folders.open': FolderOpen // to the connection that folders.join made a machine's: dial a stream (folders.dial)
  // To every connection each ALIVE.pingMs: answer with pong {n}.
  ping: { n: number }
  // library: the kit library changed (hostd/kits/library.ts; kit-sync follows it); else this host's kits did.
  kits: { library: boolean }
  automations: {} // the journal or an automation of this host changed: read automation.runs again
  bots: {} // a messenger bot of this host changed: read bot.list again
  hostOps: { ops: HostOp[] } // the host's queue (host.ops) after any op's change
  load: { load: HostLoad } // each LOAD_EVERY_MS, to the connections that asked (host.load)
  terms: object // a terminal's program said something new (HostTerm status, call): read host.terms again
  here: { here: boolean } // the human is at some connection's computer (host.here), or no more
  post: Post & { new?: true } // a board post: new on its first broadcast (written); again when it wakes, hides, shows
  channel: Channel // a private channel made, its members changed, closed
}

// Liveness of a connection to hostd (and serve's UI socket): hostd pings every pingMs; a side that hears no line from
// the other for deadMs closes it, as a hung peer would never close it itself. Mutable for tests.
export const ALIVE = { pingMs: 15_000, deadMs: 45_000 }

export type RpcRequest = { id: number; method: string; params: unknown }
export type RpcResponse = {
  id: number
  result?: unknown
  error?: { code: number; message: string; kind?: ErrorKind; host?: string }
}

// What an error is, for code that acts on it; its message is for the human only. hostd throws a HostError, the wire
// carries its kind (RpcResponse, serve's FromServe), each transport rejects with a HostError again.
// busy: the workspace's tree is in use (a turn, task, shell, script or terminal), or the chat is in its agent's own
// TUI; force goes ahead anyway.
// dirty: workspace.switch found uncommitted changes; force checkpoints them.
// bundle: workspace.import's bundle builds on commits the host lacks; a full export goes through.
// diverged: workspace.import's branch has commits the moved one lacks; onDiverged decides.
// unknown_method: hostd has no such method (an older build).
// disconnected: the client's connection to the host is down (set by the transport); a call may have run or not.
// refused: serve --remote does not allow it from a paired device.
// hub: a call of a hub this member has not joined, or not in its epoch (an old hub, after the member's hub moved);
// or a put of a tracker key the member's hub did not answer (none connected, silent, its origin not active yet).
// claimed: the hub gave the key's claim to another host (HostError.host names it), or holds it while it moves.
// started: factory.release of an item that started: it stays where it is.
// unknown: a write was sent and no answer came (a silent or closed peer): it may have run or not, so it is not sent
// to another; the same call asked again gets that one's late answer, if any. A ONCE call's retry gets it too when its
// first run was cut before its end (hostd/once.ts).
// choose: a library's move to a host that holds kits, secrets or folders: its source does too (the human starts again on one),
// or does not answer (host names it, or 'unknown'; the human confirms).
// behind: a move of the hub while a machine lacks the newest files of a synced folder: the human waits, or confirms.
// installing: what the call needs installs on this machine now; the same call works later.
// browser: a screen needs Chrome, and this host has none. sandbox: it has one that may not start its sandbox.
// done: a ONCE call's retry whose first run ended past ONCE_MS, its row still kept: it ran, its result is gone; nothing
// runs.
export type ErrorKind =
  | 'busy'
  | 'dirty'
  | 'bundle'
  | 'diverged'
  | 'unknown_method'
  | 'disconnected'
  | 'refused'
  | 'hub'
  | 'claimed'
  | 'started'
  | 'unknown'
  | 'done'
  | 'choose'
  | 'behind'
  | 'installing'
  | 'browser'
  | 'sandbox'
  // the state the call was made on changed since it was shown (settings.approveOrigin's origin; a plan's hand-off whose plan no longer waits, or whose chat is not the one its
  // hand-off made: handOffOk)
  | 'stale'
  // a settings or secrets file that does not read (hostd's secrets.json): nothing starts from it till it reads
  | 'settings'
  // what the call names is there, its value not (a vault secret indexed without one)
  | 'absent'
  // the host's gh is missing or not logged in
  | 'gh'
  // the project's forge has no port in this hostd (forges/forges.ts): its PR calls do nothing
  | 'forge'
  // a private channel refused it: a judge called in, a tag of a chat not in it, the human posting uncalled
  | 'channel'
  // this machine's dock.json is a moved panel's copy: the shared list (dock.json, the vault) is not changed from here
  | 'copy'
// host: kind claimed's holder; kind choose's source that does not answer (moveHub's own goes on), none: both hold
// (the wire carries it).
export class HostError extends Error {
  kind: ErrorKind
  host?: string
  constructor(kind: ErrorKind, message: string, host?: string) {
    super(message)
    this.kind = kind
    if (host) this.host = host
  }
}
// By the field, not instanceof: a second bundle's HostError is still one.
export const isKind = (e: unknown, kind: ErrorKind) => e instanceof Error && 'kind' in e && e.kind === kind
// The source that did not answer, of a hub move's refusal that the human may confirm (client/hub.ts moveHub).
export const silentSource = (e: unknown) =>
  isKind(e, 'choose') && e instanceof Error && 'host' in e && typeof e.host === 'string' ? e.host : null
// A JSON-RPC reply's error as each transport rejects with it.
export const rpcError = (e: { message: string; kind?: ErrorKind; host?: string }) =>
  e.kind ? new HostError(e.kind, e.message, e.host) : new Error(e.message)
