import { lifetime } from '../lifetime.ts'
import type {
  Adapter,
  AdapterEvent,
  AdapterFactory,
  AdapterStart,
  AgentEvent,
  AgentKind,
  Params,
  Project,
  Result,
  Session,
  SessionEvent,
  StopReason,
  TicketBefore,
  Workspace,
} from '../protocol.ts'
import type { Blobs } from './blob.ts'
import type { Db, ProjectRow } from './db.ts'
import type { Scripts } from './scripts.ts'
import { type Base, createDiff } from './sessions-diff.ts'
import { createPeers } from './sessions-peers.ts'
import { createTransfer } from './sessions-transfer.ts'
import { createTurns } from './sessions-turns.ts'
import { createWorkspaces } from './sessions-workspaces.ts'
import type { Broadcast, Settings } from './settings.ts'

type Mcp = {
  spec(session: string, write: boolean): AdapterStart['mcp']
  drop(session: string): void
  who(token: unknown): string | undefined
  before?(session: string, input: unknown, ask: string): Promise<TicketBefore | 'busy' | null>
  decided?(session: string, ask: string, allow: boolean): void
}
type Check = (
  agent: AgentKind,
  project: string,
  model?: string,
  effort?: string,
  fast?: boolean,
  options?: Record<string, string>,
) => void | Promise<void>
export type Deps = {
  db: Db
  home: string
  factory: (a: AgentKind) => AdapterFactory
  event: (e: SessionEvent) => void
  settings: Settings
  scripts: Scripts
  blobs: Blobs
  usage: (agent: AgentKind, e: Extract<AdapterEvent, { type: 'usage' }>) => void
  mcp?: Mcp
  must: (id: string) => Session
  redact: <T>(v: T, extra?: Record<string, string>) => T
  broadcast: Broadcast
  down: boolean // stopAll began
}
// What the session modules share: createSessions' arguments and helpers (Deps), then each module's API to the others.
// A module reads Deps as it is created and the rest through mods(), once createSessions has built it.
export type Ctx = Deps & {
  // The handlers one module calls of another's.
  api: {
    create(
      p: Params<'session.create'>,
      check?: Check,
      link?: { handoffFrom?: string; title?: string; factory?: boolean; startedBy?: string },
    ): Promise<Session>
    send(p: Params<'session.send'>, relay?: string, still?: () => boolean): Promise<{}>
    changed(id: string): Session
    remove(p: Params<'session.remove'>): Promise<{}>
  }
  // sessions-turns.ts: the live chats (lives), their adapters, turns, asks, tasks and shell runs.
  liveSession(id: string): Session
  append(id: string, e: AgentEvent): void
  syncTodos(id: string): boolean
  cutShort(s: Session, why: string, quiet?: boolean): void
  notReleased(s: Session): void
  notMidTurn(s: Session): void
  adapterFor(s: Session, quiet?: boolean): Promise<Adapter>
  stopAdapter(id: string, reason: StopReason): Promise<void>
  stopShells(id: string): void
  newId(): string
  secretsOf(a: AgentKind, project: string, o: object): Record<string, string>
  eventAt(s: Session, seq: unknown, max: number): void
  liveSecrets(id: string): Record<string, string> | undefined
  bgOf(id: string): number
  shellsOf(id: string): number
  // sessions-workspaces.ts: projects, workspaces and their git worktrees, one op at a time per workspace (serial).
  mustWs(id: string): Workspace
  mustProject(id: string): ProjectRow
  liveProject(id: string): ProjectRow
  liveWs(id: string): Workspace
  dirOf(w: Workspace): string
  ownFile(real: string): boolean
  holdsHome(w: Workspace): void
  serial<T>(id: string, f: () => Promise<T>, block?: boolean): Promise<T>
  wsRemoving(id: string): boolean
  projectRemoving(id: string): boolean
  addProject(path: string): Promise<Project>
  checkedOut(dir: string): Promise<string | null>
  syncBranch(w: Workspace, branch: string | null): Workspace
  wtDir(repo: string, n: string): string
  createWorkspace(p: Params<'workspace.create'>): Promise<Workspace>
  forkWorkspace(src: Workspace): Promise<Workspace>
  chatsIn(ws: string): Session[]
  busyWhy(ws: string): string | null
  notBusy(dir: string, shown: string): Promise<void>
  stopChats(ws: string, why: string, reason: StopReason): Promise<void>
  wsChanged(id: string): Workspace
  opWs(id: string): Workspace
  restoreWorkspace(p: Params<'workspace.restore'>): Promise<Workspace>
  removeWorkspace(id: string, undoImport?: boolean, force?: boolean): Promise<{}>
  renameBranch(ws: string, slug: string): Promise<void>
  markImported(id: string, x: { branch: string; tip: string | null }): void
  // sessions-diff.ts: Workspace.diff, workspace.diff and workspace.revert.
  queueDiff(id: string): void
  baseOf(w: Workspace): Promise<Base | null>
  ownBase(w: Workspace, b?: string | null, base?: Base | null): Promise<string | null>
  workspaceDiff(p: Params<'workspace.diff'>): Promise<Result<'workspace.diff'>>
  // sessions-peers.ts: chats talking to chats (session.message, deliver, start).
  notDelivering(s: Session): void
}

// usage: a running agent's rate-limit update; not logged, the server merges it into agent.usage.
export function createSessions(
  db: Db,
  home: string,
  factory: (a: AgentKind) => AdapterFactory,
  event: (e: SessionEvent) => void,
  notify: Broadcast,
  settings: Settings,
  scripts: Scripts,
  blobs: Blobs,
  usage: (agent: AgentKind, e: Extract<AdapterEvent, { type: 'usage' }>) => void = () => {},
  mcp?: Mcp,
) {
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
    down: false,
    broadcast: (m, p) =>
      notify(
        m,
        m === 'session'
          ? (withTasks(p as Session) as typeof p)
          : m === 'workspace'
            ? (scripts.withRuns(p as Workspace) as typeof p)
            : p,
      ),
    must: (id: string) => {
      const s = db.get(id)
      if (!s) throw new Error(`no session ${id}`)
      return s
    },
    // Every stored secret and the chat's own resolved ones.
    redact: <T>(v: T, extra?: Record<string, string>) => settings.redact(v, extra),
  } satisfies Deps
  // Called only once cx is built below (a call before it throws: cx not yet initialised).
  const mods = (): Ctx => cx
  const { api: workspaces, ...w } = createWorkspaces(deps, mods) // first: a missing home throws before any timer starts
  const { api: turns, sweep, stopTurns, withTasks, ...t } = createTurns(deps, mods)
  const { api: diff, diffSweep, diffsDone, ...d } = createDiff(deps, mods)
  const { api: transfer } = createTransfer(deps, mods)
  const { api: peers, ...p } = createPeers(deps, mods)
  const api = {
    ...peers,
    ...turns,
    ...transfer,
    ...workspaces,
    ...diff,
    async stopAll() {
      cx.down = true
      life.stop()
      await stopTurns()
      await diffsDone() // one under way still reads the DB
    },
  }
  const helpers: Omit<Ctx, keyof Deps> = { api, ...t, ...w, ...d, ...p }
  const cx: Ctx = Object.assign(deps, helpers)

  // hostd restarted: nothing is running any more.
  for (const s of db.list()) {
    cx.cutShort(s, 'hostd restarted', true)
    // Shells left without an end died with the old hostd (its stop kills them; scripts' reap kills a crashed one's).
    for (const e of db.openShells(s.id))
      cx.append(s.id, { type: 'shell_end', id: e.id, output: 'hostd restarted', exitCode: null })
  }
  for (const w of db.workspaces()) if (!w.archivedAt) cx.queueDiff(w.id) // its branch too: a renameBranch cut between git and the db
  const life = lifetime()
  sweep(life)
  diffSweep(life)
  return api
}

export type Sessions = ReturnType<typeof createSessions>
