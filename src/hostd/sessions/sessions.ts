// The chats of this host. createSessions builds the modules of this folder: read it first. Deps is what
// they get, and Ctx what they give each other. turns.ts runs an agent's turn, workspaces.ts owns the worktrees, and
// peers.ts carries the messages between chats.
import { lifetime } from '../../lib/lifetime.ts'
import { mark } from '../../node/watchdog.ts'
import type {
  PoolRoom,
  PoolWait,
  BoardChat,
  FeedOff,
  Adapter,
  AdapterEvent,
  AdapterFactory,
  AdapterStart,
  AgentEvent,
  AgentId,
  DiffStat,
  Params,
  PostId,
  Project,
  ProjectId,
  Post,
  Result,
  Session,
  SessionEvent,
  SessionId,
  StopReason,
  SubagentAnswer,
  DeniedCall,
  SubagentStart,
  TicketBefore,
  UserOrigin,
  Workspace,
  WorkspaceId,
  ScreenAgents,
} from '../../protocol.ts'
import type { BoxChoice, PeerHost } from '../../schema/settings.ts'
import type { Blobs } from '../blob.ts'
import type { createHelpers } from '../bots/helpers.ts'
import type { Places } from '../box/host.ts'
import type { ChatMemory, Db, ProjectRow, QueuedRow } from '../db.ts'
import type { MemoryOf } from '../notes/agent.ts'
import type { Scripts } from '../scripts.ts'
import type { Broadcast, Settings } from '../settings/settings.ts'
import type { End } from '../splice.ts'
import type { openTerms } from '../terms.ts'
import type { createTrackers } from '../trackers/trackers.ts'
import { createArtifacts } from './artifacts.ts'
import { createBoard } from './board.ts'
import { createSessionBox, type QuickEnd, type QuickRun } from './box.ts'
import { type Base, createDiff } from './diff.ts'
import { createFiles } from './files.ts'
import { createSessionHeavy } from './heavy.ts'
import { createPeers } from './peers.ts'
import { createProjects } from './projects.ts'
import { createReferences } from './refs.ts'
import { createTransfer } from './transfer.ts'
import { createTurns } from './turns.ts'
import { createWorkspaces } from './workspaces.ts'

type Mcp = {
  spec(
    session: SessionId,
    write: boolean,
    feed?: boolean,
    artifacts?: false | { copy?: string },
    subagents?: false | 'start' | 'wait',
    box?: boolean | 'sandbox',
    screen?: false | ScreenAgents,
    memory?: false | 'read' | 'write',
    bot?: false | 'talk' | 'task',
    terms?: false | ScreenAgents,
  ): AdapterStart['mcp'] // feed: the feed's tools; artifacts: artifact_publish, its copies' folder; subagents: spawn.native's tools; box: box_run, of a sandbox git_run too; screen: the screen_* tools; memory: memory_save, memory_forget (write) and chat_find; bot: bot_task, in a talk bot_change too; terms: the term_* tools
  drop(session: SessionId): void
  who(token: unknown): SessionId | undefined
  get?: ReturnType<typeof createTrackers>['get']
  before?(session: SessionId, input: unknown, ask: string): Promise<TicketBefore | 'busy' | null>
  decided?(session: SessionId, ask: string, allow: boolean): void
  servers?(session: SessionId, duckdock: NonNullable<AdapterStart['mcp']>): AdapterStart['servers'] // mcp/relay.ts
}
export type Check = (
  agent: AgentId,
  project: ProjectId,
  model?: string,
  effort?: string,
  fast?: boolean,
  options?: Record<string, string>,
) => void | Promise<void>
export type Deps = {
  db: Db
  home: string
  factory: (a: AgentId) => AdapterFactory
  event: (e: SessionEvent) => void
  settings: Settings
  scripts: Scripts
  blobs: Blobs
  usage: (agent: AgentId, e: Extract<AdapterEvent, { type: 'usage' }>) => void
  mcp?: Mcp
  done: (rid: string, r: unknown) => void // a ONCE call's end (once.ts), inside its effect's transaction
  // Remote Control's owner (hostd/remote-control.ts): an agent started, a link lost.
  remote?: { started(id: SessionId, a: Adapter): void; lost(id: SessionId, message: string, final?: boolean): void }
  boxes?: (to?: PeerHost) => Promise<End> // a stream to a host's containers; none: this one's (box/box.ts)
  boxPicks: () => PeerHost[] // the hosts that this one's automations run commands on
  places: Places // this host's own, for a command that runs here (box/host.ts)
  pool: () => PeerHost[] | undefined // the pool's other hosts, none: it is off (box/pool.ts)
  memory: MemoryOf // the notes that a chat's agent has
  helpers: Pick<ReturnType<typeof createHelpers>, 'get' | 'has' | 'free' | 'spent' | 'stopped' | 'brief' | 'paid'>
  must: (id: SessionId) => Session
  redact: <T>(v: T, extra?: Record<string, string>) => T
  broadcast: Broadcast
  tick: (id: SessionId) => void
  down: boolean // stopAll began
}
// What the session modules share: createSessions' arguments and helpers (Deps), then each module's API to the others.
// A module reads Deps as it is created and the rest through mods(), once createSessions has built it.
// hostd's own send (never a client's). relay: a message event's (sessions/peers.ts deliver): id stored on its user
// event; sent runs once the agent took the text (Adapter.send). still: the factory's fence, asked right before the message
// is stored; false drops it. origin: whom the user event says it is from.
export type Relay = { id: string; sent: () => void }
// handed: create's first message, a plan handed off (the user event's fields). told: hostd's answer to dead
// asks (an approved plan's implementPlan…): the agent gets it before text; the transcript does not, their cards show it.
export type Via = {
  relay?: Relay
  still?: () => boolean
  taken?: () => void // in the transaction that stores the user event
  origin?: UserOrigin
  handed?: Pick<Extract<SessionEvent, { type: 'user' }>, 'planFrom' | 'planTitle' | 'planComment'>
  told?: string
  exitPlan?: true
  limit?: { seq: number; replay?: Extract<SessionEvent, { type: 'user' }> }
  // queue: the human's composer send (server/server.ts), which waits in Session.queue while queueHolds. fromQueue: a queued
  // row on its way, deleted with its user event (handed, then: send awaits the agent's receipt); steer: the human's,
  // into a running turn too.
  queue?: true
  unasked?: true // not the human's own act now: queued, it does not let a paused queue go
  alarm?: true // what the chat waited for came (hostd/alarms.ts): not the human's words
  calm?: true // queued, it waits for the turn's end: no steer (an artifact comment's commentWake idle)
  fromQueue?: { row: QueuedRow; steer?: true; handed: () => void }
  receipt?: true // send awaits the agent's receipt, its failure a rejection: session.fork ask's, which then removes the aside
}
export type Ctx = Deps & {
  // The handlers one module calls of another's.
  api: {
    create(
      p: Params<'session.create'>,
      check?: Check,
      link?: {
        handoffFrom?: SessionId
        title?: string
        factory?: boolean
        factoryKey?: string
        automation?: boolean
        memory?: ChatMemory
        startedBy?: SessionId
        parent?: SessionId
        readOnly?: boolean
        aside?: boolean
        history?: boolean
        as?: string
        alone?: boolean
      },
    ): Promise<Session>
    send(p: Params<'session.send'>, via?: Via): Promise<{}>
    changed(id: SessionId): Session
    clearLimit(id: SessionId): void
    restore(p: Params<'session.restore'>): Session
    remove(p: Params<'session.remove'>): Promise<{}>
  }
  // sessions/turns.ts: the live chats (lives), their adapters, turns, asks, tasks and shell runs.
  liveSession(id: SessionId): Session
  append(id: SessionId, e: AgentEvent): void
  syncTodos(id: SessionId): boolean
  cutShort(s: Session, why: string, quiet?: boolean): void
  notReleased(s: Session): void
  adapterFor(s: Session, quiet?: boolean): Promise<Adapter>
  stopAdapter(id: SessionId, reason: StopReason): Promise<void>
  resetAgent(id: SessionId): void // agent_session_id cleared with the live chat's kept id
  stopShells(id: SessionId): void
  newId(): SessionId
  secretsOf(a: AgentId, project: ProjectId, o: object): Record<string, string>
  eventAt(s: Session, seq: number, max: number): void
  liveSecrets(id: SessionId): Record<string, string> | undefined
  bgOf(id: SessionId): number
  onGoing(id: SessionId): boolean // goesOn, read without its row
  dropFiles(s: Session): void // a chat's images and attachments
  imageOf(id: SessionId, image: string): Result<'session.image'>
  nativeRunning(id: SessionId, but?: string): number // the agent's own subagents that run now (sessions/peers.ts' check)
  holdSub(id: SessionId, call: string): void // an allowed one, counted as running till its result
  shellsOf(id: SessionId): number
  clearQueue(id: SessionId, tell?: boolean): void
  pauseQueue(id: SessionId): void
  // sessions/projects.ts: projects, one removal at a time per project.
  mustProject(id: string): ProjectRow
  liveProject(id: string): ProjectRow
  projectRemoving(id: string): boolean
  addProject(path: string): Promise<Project>
  // sessions/files.ts: a workspace's files, duckdock's own kept out.
  ownFile(real: string): boolean
  fileIn(w: Workspace, path: string): { root: string; real: string } // sessions/artifacts.ts' publish
  holdsHome(w: Workspace): void
  // sessions/artifacts.ts: the Labs' artifacts for an agent's start, its copies' folder excluded from git.
  artifactsFor(s: Session): false | { copy?: string }
  // sessions/workspaces.ts: workspaces and their git worktrees, one op at a time per workspace (serial).
  mustWs(id: WorkspaceId): Workspace
  liveWs(id: WorkspaceId): Workspace
  dirOf(w: Workspace): string
  serial<T>(id: string, f: () => Promise<T>, block?: boolean): Promise<T>
  wsRemoving(id: WorkspaceId): boolean
  checkedOut(dir: string): Promise<string | null>
  syncBranch(w: Workspace, branch: string | null): Workspace
  wtDir(repo: string, n: string): string
  createWorkspace(
    p: Params<'workspace.create'>,
    fork?: { at: string; baseBranch: string | null; avoid?: string },
  ): Promise<Workspace>
  folderWs(project: ProjectId): Promise<Workspace>
  chatsIn(ws: WorkspaceId): Session[]
  busyWhy(ws: WorkspaceId, terms?: string | null): string | null
  termsIn(ws: WorkspaceId): ReturnType<typeof openTerms>
  notBusy(dir: string, shown: string): Promise<void>
  stopChats(ws: WorkspaceId, why: string, reason: StopReason): Promise<void>
  wsChanged(id: WorkspaceId): Workspace
  opWs(id: WorkspaceId, inTask?: boolean): Workspace
  archiveWorkspace(p: Params<'workspace.archive'>): Promise<Workspace>
  restoreWorkspace(p: Params<'workspace.restore'>): Promise<Workspace>
  taskGuides(task: Workspace): void
  refuseForeign(w: Workspace): void
  removeWorkspace(id: WorkspaceId, undoImport?: boolean, force?: boolean): Promise<{}>
  renameBranch(ws: WorkspaceId, slug: string): Promise<void>
  markImported(id: WorkspaceId, x: { branch: string; tip: string | null }): void
  // sessions/diff.ts: Workspace.diff, workspace.diff and workspace.revert.
  queueDiff(id: WorkspaceId): void
  baseOf(w: Workspace): Promise<Base | null>
  ownBase(w: Workspace, b?: string | null, base?: Base | null): Promise<string | null>
  turnDiff(w: Workspace, id: SessionId, n: number): Promise<{ patch: string; stat: DiffStat[] }>
  partsOf(w: Workspace): { w: Workspace; at: string }[] // the trees its chats edit; at: a repository's folder in its task
  checkpointAll(w: Workspace, name: string): Promise<string | null> // of its tree, or of each repository of a task
  turnEdited(id: SessionId, n: number): void // the agent edited in turn n: Session.turnStat is read again
  runningTurn(id: SessionId): number | undefined // sessions/turns.ts: the turn its live agent runs now
  turnEnded(id: SessionId): void
  turnStatOf(id: SessionId): { turn: number; stat: DiffStat[] } | undefined
  workspaceDiff(p: Params<'workspace.diff'>): Promise<Result<'workspace.diff'>>
  // sessions/box.ts: where the chats' commands run.
  boxTerm: ReturnType<typeof createSessionBox>['boxTerm']
  boxed: ReturnType<typeof createSessionBox>['boxed']
  boxFor(s: Session): BoxChoice | undefined // sessions/agent.ts: its agent has box_run
  boxWay(s: Session): 'tool' | 'auto' | undefined // sessions/agent.ts: what its agent gets of the choice
  boxPool(s: Session): PeerHost[] | undefined // sessions/heavy.ts: where its heavy programs may go; none: not in the pool
  boxRoom(to: PeerHost): Promise<PoolRoom | null | undefined> // sessions/heavy.ts
  poolWait(id: SessionId): PoolWait | undefined // sessions/turns.ts: its command that waits for a place
  heavyProjects(since: number): ProjectId[] // sessions/box.ts: those with a heavy program since then, the last first
  boxQuick(s: Session, to: PeerHost, x: QuickRun): Promise<QuickEnd | null> // sessions/heavy.ts
  filesNow(s: Session): Promise<string | null> // its workspace's files, as one word; null: a merge is under way
  boxPicked(c: BoxChoice | undefined): void // sessions/agent.ts, sessions/starts.ts: a chat's choice
  boxStop(id: SessionId): void // sessions/peers.ts: the human stopped the chat's turn, its command there ends
  // sessions/peers.ts: chats reading chats (session.peers, read, start and its task's deliver).
  notDelivering(s: Session): void
  replayRelay(id: SessionId, relay: string): Relay | undefined
  childNews(id: SessionId): void // a chat settled or asks: its news for the chat that started it, and what waits for it
  waitedOn(id: SessionId): boolean // a subchat its parent waits for (session.wait): Child.wait
  bgEnded(id: SessionId): void // its background work ended, or went with its agent
  holdNews(id: SessionId, on: boolean): void // the human stopped it: no news wakes it till they write
  caller(token: unknown): SessionId // the board's: a line's chat posts too
  chatCaller(token: unknown): SessionId // a chat tool's: a line's chat refused
  // sessions/agent.ts: whether hostd checks the agent's own subagent starts (AdapterStart.subagent), and the check.
  subagentsChecked(s: Session): boolean
  subagentAsk(id: SessionId, x: SubagentStart): Promise<SubagentAnswer>
  denied(id: SessionId, c: DeniedCall): string | undefined // sessions/turns.ts
  // sessions/board.ts: the project board.
  boardSettled(id: SessionId): void
  boardChat(s: Session, note: 'hatch' | 'gone'): void // sessions/turns.ts: a chat came or left, a quiet factory post
  boardHandles(project: ProjectId, since: number, notBy?: SessionId): string[] // the handles its posts since carry
  boardOrigin(project: ProjectId): string | undefined // the origin its posts and handles share with other hosts
  boardPrivate(post: PostId, reader: SessionId): boolean // sessions/peers.ts: a channel's post the reader is not in
  boardAs(me: Session, text: string): Post // a chat's post that hostd writes for it
  boardRemote(project: ProjectId): BoardChat[] // sessions/refs.ts: the origin's chats on other hosts
  peerResult(id: SessionId, reader: SessionId): string | null // sessions/refs.ts: a chat's snapshot
  privateTurn(id: SessionId, seq: number, reader: SessionId): boolean // of a private channel that reader is not in
  botsText(s: Session): string // sessions/turns.ts send: what bots were told and said here
  refsText(s: Session, text: string): Promise<string> // sessions/turns.ts send: the snapshots of a message's tags
  // sessions/handles.ts: a chat's handle (lib/ducks.ts). handleIn: one for a chat coming to a project (a moved one's kept if
  // free); rehome: a restored chat's, again if another took it meanwhile; syncHandle: a chat's to its origin's hub.
  handleIn(project: ProjectId, ws: string, want?: string): string
  rehome(id: SessionId): void
  syncHandle(id: SessionId): Promise<void>
  boardRules(id: SessionId): string // sessions/turns.ts: the board's part of every chat's instructions
  feedOff(s: Session): FeedOff | undefined // sessions/turns.ts: Session.feedOff, and an agent's restart when it moves
}

// usage: a running agent's rate-limit update; not logged, the server merges it into agent.usage.
type SessionsArgs = Pick<Deps, 'db' | 'home' | 'factory' | 'event' | 'settings' | 'scripts' | 'blobs'>
  & Partial<
    Pick<Deps, 'usage' | 'mcp' | 'remote' | 'done' | 'boxes' | 'boxPicks' | 'places' | 'pool' | 'memory' | 'helpers'>
  > & {
    notify: Broadcast
    held?: boolean // host.shutdown's hold: no resend, no board wake at this start
  }
export function createSessions({
  db,
  home,
  factory,
  event,
  notify,
  settings,
  scripts,
  blobs,
  usage = () => {},
  mcp,
  remote,
  done = () => {},
  held = false,
  boxes,
  boxPicks = () => [],
  places = {
    room: () => Promise.reject(new Error('no containers')),
    reserve: () => Promise.resolve(() => {}),
    reserveNow: () => Promise.resolve(() => {}),
  },
  pool = () => undefined,
  memory = () => null,
  helpers: theirs = {
    get: () => null,
    has: () => false,
    free: () => 'helper',
    spent: () => false,
    stopped: () => false,
    brief: () => '',
    paid: () => {},
  },
}: SessionsArgs) {
  const ticks = new Set<SessionId>() // chats whose tick row is still to go
  const deps = {
    db,
    home,
    factory,
    event,
    settings,
    scripts,
    blobs,
    usage,
    mcp,
    remote,
    boxes,
    boxPicks,
    places,
    pool,
    memory,
    helpers: theirs,
    done,
    down: false,
    broadcast: (m, p, clients) => {
      if (m === 'session') ticks.delete((p as Session).id) // a row read after its appends: newer than a tick's
      notify(
        m,
        m === 'session'
          ? (withTasks(p as Session) as typeof p)
          : m === 'workspace'
            ? (scripts.withRuns(p as Workspace) as typeof p)
            : p,
        clients,
      )
    },
    // A reply event's row, to the clients once the tick ends. A row sent before that carries it: a turn's start, end or
    // ask sets the status in the same tick, so one row goes out, not two.
    tick: (id: SessionId) => {
      if (ticks.has(id)) return
      ticks.add(id)
      queueMicrotask(() => void (ticks.delete(id) && db.has(id) && deps.broadcast('session', deps.must(id), true)))
    },
    must: (id: SessionId) => {
      const s = db.get(id)
      if (!s) throw new Error(`no session ${id}`)
      return s
    },
    // Every stored secret and the chat's own resolved ones.
    redact: <T>(v: T, extra?: Record<string, string>) => settings.redact(v, extra ?? {}),
  } satisfies Deps
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const { api: files, ...f } = createFiles(deps, mods) // first: a missing home throws before any timer starts
  const { api: workspaces, ...w } = createWorkspaces(deps, mods)
  const { api: projects, ...pr } = createProjects(deps, mods)
  const { api: turns, sweep, sweepLimits, initQueues, stopTurns, withTasks, openAsks, ...t } = createTurns(deps, mods)
  const { api: diff, diffSweep, diffsDone, ...d } = createDiff(deps, mods)
  const { api: transfer } = createTransfer(deps, mods)
  const { api: peers, redrive, redriveNews, endWaits, ...p } = createPeers(deps, mods)
  const refs = createReferences(deps, mods)
  const { api: board, boardRedrive, ...b } = createBoard(deps, mods)
  const { api: artifacts, ...a } = createArtifacts(deps, mods)
  const { api: box, boxSweep, ...bx } = createSessionBox(deps, mods)
  const { api: heavy, poolWait, heavyProjects } = createSessionHeavy(deps, mods)
  const api = {
    ...peers,
    ...board,
    ...turns,
    ...transfer,
    ...workspaces,
    ...projects,
    ...files,
    ...diff,
    ...artifacts,
    ...box,
    ...heavy,
    onGoing: (id: SessionId) => cx.onGoing(id),
    bgOf: (id: SessionId) => cx.bgOf(id), // the factory's: a builder with background tasks is not done
    peerResult: (id: SessionId, reader: SessionId) => cx.peerResult(id, reader), // a bot's look
    privateTurn: (id: SessionId, seq: number, reader: SessionId) => cx.privateTurn(id, seq, reader), // a bot's look
    folderWs: (project: ProjectId) => cx.folderWs(project), // an automation's chat in a project without git
    boxPicked: (c: BoxChoice) => cx.boxPicked(c), // an automation's
    dropFiles: (s: Session) => cx.dropFiles(s), // the prune's
    liveSecrets: (id: SessionId) => cx.liveSecrets(id), // the screen's tools
    boxed: (s: Session) => cx.boxed(s), // the terminals'
    partsOf: (w: Workspace) => cx.partsOf(w), // git_run's
    boxTerm: (...a: Parameters<Ctx['boxTerm']>) => cx.boxTerm(...a),
    async stopAll() {
      cx.down = true
      endWaits() // a turn that waits for a subchat gets its answer as a message after the restart
      life.stop()
      await stopTurns()
      await diffsDone() // one under way still reads the DB
    },
  }
  const apis: Omit<Ctx, keyof Deps> = {
    api,
    ...t,
    ...w,
    ...pr,
    ...f,
    ...d,
    ...p,
    ...b,
    ...refs,
    ...a,
    ...bx,
    poolWait,
    heavyProjects,
  }
  const cx: Ctx = Object.assign(deps, apis)

  // hostd restarted: nothing is running any more; a turn waiting on the user waits on, its asks dead (openAsks).
  for (const s of db.list()) {
    if (!openAsks(s)) cx.cutShort(s, 'hostd restarted', true)
    // Shells left without an end died with the old hostd (its stop kills them; scripts' reap kills a crashed one's).
    for (const e of db.openShells(s.id))
      cx.append(s.id, { type: 'shell_end', id: e.id, output: 'hostd restarted', exitCode: null })
  }
  initQueues() // before any send: a queue opens paused
  if (!held) (redrive(), redriveNews(), boardRedrive())
  for (const w of db.workspaces()) if (!w.archivedAt) cx.queueDiff(w.id) // its branch too: a renameBranch cut between git and the db
  const life = lifetime(globalThis, mark)
  sweep(life)
  sweepLimits(life, held)
  diffSweep(life)
  boxSweep(life)
  return api
}

export type Sessions = ReturnType<typeof createSessions>
