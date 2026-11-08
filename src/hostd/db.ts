import { Database, type SQLQueryBindings } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import type {
  AgentEvent,
  AgentKind,
  ContextUsage,
  HostSettings,
  PermissionMode,
  Project,
  ProjectId,
  ProjectSettings,
  Session,
  SessionEvent,
  SessionId,
  SessionStatus,
  SetupState,
  SyncedTrackers,
  TodoItem,
  TrustMode,
  Workspace,
  WorkspaceId,
  WorkspaceMode,
} from '../protocol.ts'
import { usageTables } from './usage.ts'

export const duckdockHome = () => process.env.DUCKDOCK_HOME ?? join(homedir(), '.duckdock')
// Holds the DB, secrets and the socket: owner only, also when it already existed wider.
export function ensureHome(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  chmodSync(home, 0o700)
}

type Bind = SQLQueryBindings[]
// The tables' rows as the queries select them; JSON columns as text, decoded by toSession, toWorkspace, toEvent.
type ProjectDbRow = { id: ProjectId; path: string; name: string; git: number; created_at: number }
// Without the columns sessionSql leaves out.
type WorkspaceCols = {
  id: WorkspaceId
  repo_path: string
  dir: string
  mode: WorkspaceMode
  branch: string | null
  project_id: ProjectId
  name: string
  label: string | null
  base_branch: string | null
  archived_at: number | null
  moved_from: string | null
  moved_to: string | null
  created_at: number | null
  review: string | null
}
type WorkspaceRow = WorkspaceCols & {
  base_sha: string | null
  owns_branch: number
  port: number | null
  setup: string | null
  diff: string | null
  ticket_todos: string | null
}
type SessionRow = {
  id: SessionId
  workspace_id: WorkspaceId
  agent: AgentKind
  agent_session_id: string | null
  status: SessionStatus
  permission: PermissionMode
  title: string
  created_at: number
  base_sha: string | null
  opts: string | null
  context: string | null
  todos: string | null
  moved_from: string | null
  remote: string | null
  renamed: number | null
}
type SessionJoinRow = SessionRow
  & Omit<WorkspaceCols, 'id' | 'name' | 'base_branch' | 'moved_from' | 'created_at'> & {
    ws_base_branch: string | null
    workspace_name: string
    ws_moved_from: string | null
    ws_created_at: number | null
    last_seq: number
  }
type EventRow = { session_id: SessionId; seq: number; ts: number; type: string; payload: string }

export function openDb(home: string) {
  ensureHome(home)
  const file = join(home, 'state.db')
  const db = new Database(file, { create: true, strict: true })
  db.run('PRAGMA journal_mode = WAL')
  for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) chmodSync(f, 0o600)
  db.run(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, git INTEGER NOT NULL,
    created_at INTEGER NOT NULL)`)
  db.run(`CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY, repo_path TEXT NOT NULL, dir TEXT NOT NULL, mode TEXT NOT NULL,
    branch TEXT, base_sha TEXT, project_id TEXT REFERENCES projects(id), name TEXT, owns_branch INTEGER NOT NULL DEFAULT 0)`) // base_sha: unused since base_branch, read by migrate
  db.run(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), agent TEXT NOT NULL,
    agent_session_id TEXT, status TEXT NOT NULL, permission TEXT NOT NULL, title TEXT NOT NULL,
    created_at INTEGER NOT NULL, base_sha TEXT)`)
  db.run(`CREATE TABLE IF NOT EXISTS events (
    session_id TEXT NOT NULL, seq INTEGER NOT NULL, ts INTEGER NOT NULL, type TEXT NOT NULL,
    payload TEXT NOT NULL, PRIMARY KEY (session_id, seq))`)
  // scope: "host", "trackers", "local:<project id>", "trust:<project id>" or "mode:<project id>"; json: HostSettings /
  // SyncedTrackers / ProjectSettings / {hash} / {mode: TrustMode} (absent: "ask").
  db.run('CREATE TABLE IF NOT EXISTS settings (scope TEXT PRIMARY KEY, json TEXT NOT NULL)')

  // Running script process groups (pgid = leader pid) and the leader's `ps -o lstart=`, so a hostd
  // that died without stopping them can kill them on its next start.
  db.run('CREATE TABLE IF NOT EXISTS script_procs (pgid INTEGER PRIMARY KEY, started TEXT NOT NULL)')

  migrate(db)

  const sessionSql = `SELECT s.*, w.repo_path, w.dir, w.mode, w.branch, w.base_branch AS ws_base_branch, w.project_id, w.name AS workspace_name, w.label, w.archived_at,
    w.moved_from AS ws_moved_from, w.moved_to, w.created_at AS ws_created_at, w.review,
    (SELECT coalesce(max(seq), 0) FROM events e WHERE e.session_id = s.id) AS last_seq
    FROM sessions s JOIN workspaces w ON w.id = s.workspace_id`
  const toSession = (r: SessionJoinRow): Session => {
    const o: SessionOpts = JSON.parse(r.opts ?? '{}')
    return {
      id: r.id,
      agent: r.agent,
      agentSessionId: r.agent_session_id,
      status: r.status,
      permission: r.permission,
      title: r.title,
      lastSeq: r.last_seq,
      createdAt: r.created_at,
      workspace: toWorkspace({
        ...r,
        id: r.workspace_id,
        name: r.workspace_name,
        base_branch: r.ws_base_branch,
        moved_from: r.ws_moved_from,
        created_at: r.ws_created_at,
      }),
      ...(o.model !== undefined && { model: o.model }),
      ...(o.effort !== undefined && { effort: o.effort }),
      ...(o.fast && { fast: true }),
      ...(o.options && { options: o.options }),
      ...(o.plan && { plan: true }),
      ...(o.handoffFrom && { handoffFrom: o.handoffFrom }),
      ...(o.reviewOf && { reviewOf: o.reviewOf }),
      ...(o.itemReviewOf && { itemReviewOf: o.itemReviewOf }),
      ...(r.context && { context: JSON.parse(r.context) }),
      ...(r.todos && { todos: JSON.parse(r.todos) }),
      ...(r.moved_from && { movedFrom: JSON.parse(r.moved_from) }),
      ...(r.remote && { remote: `https://claude.ai/code/${(JSON.parse(r.remote) as RemoteRow).id}` }),
    }
  }
  const toEvent = (r: EventRow): SessionEvent => {
    const e: AgentEvent = JSON.parse(r.payload)
    return { ...e, session: r.session_id, seq: r.seq, ts: r.ts }
  }

  const append = db.transaction((session: SessionId, e: AgentEvent): SessionEvent => {
    const { seq } = db
      .query<{ seq: number }, Bind>('SELECT coalesce(max(seq), 0) + 1 AS seq FROM events WHERE session_id = ?')
      .get(session)!
    const ts = Date.now()
    db.query('INSERT INTO events VALUES (?, ?, ?, ?, ?)').run(session, seq, ts, e.type, JSON.stringify(e))
    return { ...e, session, seq, ts }
  })

  return {
    raw: db, // usage.ts takes the Database itself
    close: () => db.close(),
    has: (id: SessionId) => db.query('SELECT 1 FROM sessions WHERE id = ?').get(id) !== null,
    get: (id: SessionId) => {
      const r = db.query<SessionJoinRow, Bind>(`${sessionSql} WHERE s.id = ?`).get(id)
      return r ? toSession(r) : null
    },
    list: () => db.query<SessionJoinRow, Bind>(`${sessionSql} ORDER BY s.created_at`).all().map(toSession),
    insert(s: Omit<Session, 'lastSeq' | 'workspace'>, workspaceId: WorkspaceId, opts: SessionOpts = {}) {
      db.query(
        'INSERT INTO sessions (id, workspace_id, agent, agent_session_id, status, permission, title, created_at, opts, moved_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        s.id,
        workspaceId,
        s.agent,
        s.agentSessionId,
        s.status,
        s.permission,
        s.title,
        s.createdAt,
        JSON.stringify(opts),
        s.movedFrom ? JSON.stringify(s.movedFrom) : null,
      )
    },
    // Set only for chats merged into another folder workspace by migrate: their diff base.
    sessionBase: (id: SessionId) =>
      db.query<Pick<SessionRow, 'base_sha'>, Bind>('SELECT base_sha FROM sessions WHERE id = ?').get(id)?.base_sha
      ?? null,
    setStatus: (id: SessionId, status: SessionStatus) =>
      db.query('UPDATE sessions SET status = ? WHERE id = ?').run(status, id),
    setTitle: (id: SessionId, title: string) => db.query('UPDATE sessions SET title = ? WHERE id = ?').run(title, id),
    setContext: (id: SessionId, c: ContextUsage) =>
      db.query('UPDATE sessions SET context = ? WHERE id = ?').run(JSON.stringify(c), id),
    setTodos: (id: SessionId, items: TodoItem[] | null) =>
      db.query('UPDATE sessions SET todos = ? WHERE id = ?').run(items && JSON.stringify(items), id),
    setAgentSessionId: (id: SessionId, a: string) =>
      db.query('UPDATE sessions SET agent_session_id = ? WHERE id = ?').run(a, id),
    // Renamed in duckdock and not yet on the agent's side: its own names wait until it has this one (sessions.ts).
    renamed: (id: SessionId) =>
      !!db.query<Pick<SessionRow, 'renamed'>, Bind>('SELECT renamed FROM sessions WHERE id = ?').get(id)?.renamed,
    setRenamed: (id: SessionId, on: boolean) =>
      db.query('UPDATE sessions SET renamed = ? WHERE id = ?').run(on ? 1 : null, id),
    // A chat moved back here: its agent session and context stayed on the other host.
    resetAgent: (id: SessionId) =>
      db.query("UPDATE sessions SET agent_session_id = NULL, context = NULL, status = 'idle' WHERE id = ?").run(id),
    remove(id: SessionId) {
      db.transaction(() => {
        db.query('DELETE FROM events WHERE session_id = ?').run(id)
        db.query('DELETE FROM sessions WHERE id = ?').run(id)
      })()
    },
    // Remote Control (remote.ts): the claude.ai session id and the last inbound sequence number, for a re-attach.
    remote: (id: SessionId): RemoteRow | null =>
      one(
        db.query<{ remote: string }, Bind>('SELECT remote FROM sessions WHERE id = ? AND remote IS NOT NULL').get(id),
        (r) => JSON.parse(r.remote),
      ),
    // archived too: also those of archived workspaces, which a restart leaves alone.
    remotes: (archived = false) =>
      db
        .query<
          { id: SessionId; workspace_id: WorkspaceId; remote: string },
          Bind
        >(`SELECT s.id, s.workspace_id, s.remote FROM sessions s JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.remote IS NOT NULL${archived ? '' : ' AND w.archived_at IS NULL'}`)
        .all()
        .map((r) => {
          const remote: RemoteRow = JSON.parse(r.remote)
          return { session: r.id, workspace: r.workspace_id, ...remote }
        }),
    setRemote: (id: SessionId, r: RemoteRow | null) =>
      db.query('UPDATE sessions SET remote = ? WHERE id = ?').run(r && JSON.stringify(r), id),
    cost: (session: SessionId) =>
      db
        .query<{ c: number }, Bind>(
          "SELECT coalesce(sum(json_extract(payload, '$.costUsd')), 0) AS c FROM events WHERE session_id = ? AND type = 'turn_end'",
        )
        .get(session)!.c,

    projects: () => db.query<ProjectDbRow, Bind>('SELECT * FROM projects ORDER BY created_at').all().map(toProject),
    project: (id: ProjectId) =>
      one(db.query<ProjectDbRow, Bind>('SELECT * FROM projects WHERE id = ?').get(id), toProject),
    projectByPath: (path: string) =>
      one(db.query<ProjectDbRow, Bind>('SELECT * FROM projects WHERE path = ?').get(path), toProject),
    insertProject: (p: ProjectRow) =>
      db.query('INSERT INTO projects VALUES (?, ?, ?, ?, ?)').run(p.id, p.path, p.name, p.git ? 1 : 0, p.createdAt),
    setProjectName: (id: ProjectId, name: string) =>
      db.query('UPDATE projects SET name = ? WHERE id = ?').run(name, id),
    removeProject: (id: ProjectId) => {
      db.query('DELETE FROM settings WHERE scope IN (?, ?, ?)').run(`local:${id}`, `trust:${id}`, `mode:${id}`)
      db.query('DELETE FROM projects WHERE id = ?').run(id)
    },
    deleteSettings: (scope: keyof Scopes) => db.query('DELETE FROM settings WHERE scope = ?').run(scope),
    settings: <S extends keyof Scopes>(scope: S): Scopes[S] =>
      JSON.parse(
        db.query<{ json: string }, Bind>('SELECT json FROM settings WHERE scope = ?').get(scope)?.json ?? '{}',
      ),
    setSettings: (scope: keyof Scopes, v: object) =>
      db
        .query('INSERT INTO settings VALUES (?, ?) ON CONFLICT (scope) DO UPDATE SET json = excluded.json')
        .run(scope, JSON.stringify(v)),
    // session.create's settings layer (env/model/effort), kept for every later adapter start.
    sessionOpts: (id: SessionId): SessionOpts =>
      JSON.parse(
        db.query<Pick<SessionRow, 'opts'>, Bind>('SELECT opts FROM sessions WHERE id = ?').get(id)?.opts ?? '{}',
      ),
    setSessionOpts: (id: SessionId, opts: SessionOpts) =>
      db.query('UPDATE sessions SET opts = ? WHERE id = ?').run(JSON.stringify(opts), id),

    workspaces: (project?: ProjectId) =>
      (project === undefined
        ? db.query<WorkspaceRow, Bind>('SELECT * FROM workspaces ORDER BY rowid').all()
        : db.query<WorkspaceRow, Bind>('SELECT * FROM workspaces WHERE project_id = ? ORDER BY rowid').all(project)
      ).map(toWorkspace),
    workspace: (id: WorkspaceId) =>
      one(db.query<WorkspaceRow, Bind>('SELECT * FROM workspaces WHERE id = ?').get(id), toWorkspace),
    insertWorkspace: (w: Workspace, ownsBranch: boolean) =>
      db
        .query(
          'INSERT INTO workspaces (id, repo_path, dir, mode, branch, base_branch, project_id, name, owns_branch, port, moved_from, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          w.id,
          w.repoPath,
          w.dir,
          w.mode,
          w.branch,
          w.baseBranch,
          w.projectId,
          w.name,
          ownsBranch ? 1 : 0,
          w.port ?? null,
          w.movedFrom ? JSON.stringify(w.movedFrom) : null,
          w.createdAt ?? Date.now(),
        ),
    ports: () =>
      db
        .query<{ port: number }, Bind>('SELECT port FROM workspaces WHERE port IS NOT NULL')
        .all()
        .map((r) => r.port),
    setPort: (id: WorkspaceId, port: number | null) =>
      db.query('UPDATE workspaces SET port = ? WHERE id = ?').run(port, id),
    setSetup: (id: WorkspaceId, s: SetupState) =>
      db.query('UPDATE workspaces SET setup = ? WHERE id = ?').run(JSON.stringify(s), id),
    setReview: (id: WorkspaceId, r: Workspace['review'] | undefined) =>
      db.query('UPDATE workspaces SET review = ? WHERE id = ?').run(r ? JSON.stringify(r) : null, id),
    setDiff: (id: WorkspaceId, d: Workspace['diff'] | null) =>
      db.query('UPDATE workspaces SET diff = ? WHERE id = ?').run(d ? JSON.stringify(d) : null, id),
    // The task-list comments trackers.ts mirrors into the workspace's tickets, by key: the comment's id, the text last sent.
    ticketTodos: (id: WorkspaceId): TodoNotes =>
      JSON.parse(
        db.query<Pick<WorkspaceRow, 'ticket_todos'>, Bind>('SELECT ticket_todos FROM workspaces WHERE id = ?').get(id)
          ?.ticket_todos ?? '{}',
      ),
    setTicketTodos: (id: WorkspaceId, v: TodoNotes) =>
      db.query('UPDATE workspaces SET ticket_todos = ? WHERE id = ?').run(JSON.stringify(v), id),
    // The branch was created by workspace.create (not adopted), so workspace.remove may delete it.
    ownsBranch: (id: WorkspaceId) =>
      !!db.query<Pick<WorkspaceRow, 'owns_branch'>, Bind>('SELECT owns_branch FROM workspaces WHERE id = ?').get(id)
        ?.owns_branch,
    // workspace.switch: the branch it adopted is not its own to delete, nor the one it left.
    // The auto-title's rename of its own placeholder branch: still its own to delete.
    renameBranch: (id: WorkspaceId, branch: string | null) =>
      db.query('UPDATE workspaces SET branch = ? WHERE id = ?').run(branch, id),
    setBranch: (id: WorkspaceId, branch: string, baseBranch: string | null) =>
      db
        .query('UPDATE workspaces SET branch = ?, base_branch = ?, owns_branch = 0 WHERE id = ?')
        .run(branch, baseBranch, id),
    setLabel: (id: WorkspaceId, label: string) =>
      db.query('UPDATE workspaces SET label = ? WHERE id = ?').run(label, id),
    setArchived: (id: WorkspaceId, at: number | null) =>
      db.query('UPDATE workspaces SET archived_at = ? WHERE id = ?').run(at, id),
    setMovedTo: (id: WorkspaceId, to: Workspace['movedTo'] | null) =>
      db.query('UPDATE workspaces SET moved_to = ? WHERE id = ?').run(to ? JSON.stringify(to) : null, id),
    removeWorkspace: (id: WorkspaceId) => db.query('DELETE FROM workspaces WHERE id = ?').run(id),
    scriptProcs: () => db.query<{ pgid: number; started: string }, Bind>('SELECT * FROM script_procs').all(),
    addScriptProc: (pgid: number, started: string) =>
      db.query('INSERT OR REPLACE INTO script_procs VALUES (?, ?)').run(pgid, started),
    removeScriptProc: (pgid: number) => db.query('DELETE FROM script_procs WHERE pgid = ?').run(pgid),
    appendEvent: append,
    // A moved chat's event, its seq and ts kept.
    insertEvent: (session: SessionId, e: SessionEvent) => {
      const { session: _, seq, ts, ...rest } = e
      db.query('INSERT INTO events VALUES (?, ?, ?, ?, ?)').run(session, seq, ts, rest.type, JSON.stringify(rest))
    },
    // limit: the newest that many; before: only seqs below it; bytes: the newest that fit in about that many, at least one.
    events: (session: SessionId, since: number, limit?: number, before?: number, bytes = Infinity) => {
      const out: SessionEvent[] = []
      let n = 0
      // Its own statement: a cached one left mid-iteration by the break fails its next run (Bun 1.4).
      const q = db.prepare<EventRow, Bind>(
        'SELECT * FROM events WHERE session_id = ? AND seq > ? AND seq < ? ORDER BY seq DESC LIMIT ?',
      )
      try {
        for (const r of q.iterate(session, since, before ?? Number.MAX_SAFE_INTEGER, limit ?? -1)) {
          n += Buffer.byteLength(r.payload) + 100 // 100: session, seq and ts around it
          if (out.length && n > bytes) break
          out.push(toEvent(r))
        }
      } finally {
        q.finalize()
      }
      return out.reverse()
    },
    lastEvent: <T extends AgentEvent['type']>(session: SessionId, type: T) =>
      one(
        db
          .query<EventRow, Bind>('SELECT * FROM events WHERE session_id = ? AND type = ? ORDER BY seq DESC LIMIT 1')
          .get(session, type),
        toEvent,
      ) as Extract<SessionEvent, { type: T }> | null,
    // shell events of the session with no shell_end of the same id.
    openShells: (session: SessionId) =>
      db
        .query<
          EventRow,
          Bind
        >(`SELECT * FROM events s WHERE s.session_id = ?1 AND s.type = 'shell' AND NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id = ?1
        AND e.type = 'shell_end' AND json_extract(e.payload, '$.id') = json_extract(s.payload, '$.id')) ORDER BY s.seq`)
        .all(session)
        .map(toEvent) as Extract<SessionEvent, { type: 'shell' }>[],
    turns: (session: SessionId) =>
      db
        .query<{ n: number }, Bind>("SELECT count(*) AS n FROM events WHERE session_id = ? AND type = 'turn_start'")
        .get(session)!.n,
  }
}

export type Db = ReturnType<typeof openDb>
interface RemoteRow {
  id: string
  seq: number
}
// sessions.opts: session.create's settings layer (checkSessionOpts) and what started the chat (sessions.ts create's link).
type SessionOpts = {
  env?: Record<string, string>
  model?: string
  effort?: string
  fast?: boolean
  options?: Record<string, string>
  plan?: boolean
  handoffFrom?: SessionId
  factory?: boolean
  reviewer?: boolean
  role?: string
  product?: boolean
  startedBy?: SessionId
  reviewOf?: SessionId
  itemReviewOf?: SessionId
}
// The project's factory switches (factory.ts switches): halted (factory.halt); paused: its autopass (rules and the
// product's verdicts taking effect by themselves), after blocks blocked decisions in a row (factory.resume).
// signed, tested, cut: [factory.release]'s (cut): the human's sign-off (a sha's prefix), the test's outcome on a
// candidate (why: the fact it failed, null a pass), the recipe's (out: what its tickets show); blocking: the escaped
// keys R2 waits on (FactoryItem.unsettled); awaiting: the candidate R5 waits on (factory.list signoff).
export type FactorySwitches = {
  halted?: boolean
  paused?: boolean
  blocks?: number
  signed?: string
  blocking?: string[]
  awaiting?: string
  tested?: { sha: string; why: string | null }
  cut?: { sha: string; out: string }
}
// The settings table's json by scope (openDb's comment); a scope with no row reads as {}.
type Scopes = { host: HostSettings; trackers: SyncedTrackers } & Record<`local:${string}`, ProjectSettings>
  & Record<`trust:${string}`, { hash?: string }>
  & Record<`mode:${string}`, { mode?: TrustMode }>
  & Record<`factory:${string}`, FactorySwitches>
export type TodoNotes = Record<string, { comment: string; text: string }>

const hex = (bytes: number) => randomBytes(bytes).toString('hex')
export const newProjectId = () => asProjectId(hex(4))
export const newWorkspaceId = () => asWorkspaceId(hex(4))
export const newSessionId = () => asSessionId(hex(2)) // short: sessions-turns.ts newId draws again on a clash
const one = <R, T>(r: R | null, f: (r: R) => T) => (r ? f(r) : null)
// Project without the trust fields, which settings computes from the project file.
export type ProjectRow = Omit<Project, 'trustMode' | 'trustColor' | 'origin'>
// Default worktree names (sessions.ts duckName): an epithet and a duck, brave-mallard.
const EPITHETS = [
  'brave',
  'calm',
  'bold',
  'swift',
  'quiet',
  'merry',
  'lucky',
  'sunny',
  'plucky',
  'nimble',
  'jolly',
  'keen',
  'proud',
  'witty',
  'cozy',
  'dapper',
  'fuzzy',
  'gentle',
  'happy',
  'humble',
  'jaunty',
  'kind',
  'lively',
  'mellow',
  'noble',
  'peppy',
  'perky',
  'quick',
  'sleek',
  'snappy',
  'spry',
  'steady',
  'sturdy',
  'tidy',
  'zesty',
  'breezy',
  'chipper',
  'daring',
  'eager',
  'sly',
]
export const DUCKS = [
  'mallard',
  'teal',
  'eider',
  'pintail',
  'wigeon',
  'gadwall',
  'scaup',
  'merganser',
  'bufflehead',
  'canvasback',
  'shoveler',
  'garganey',
  'smew',
  'goldeneye',
  'harlequin',
  'redhead',
  'ruddy',
  'muscovy',
  'pekin',
  'mandarin',
  'wood-duck',
  'black-duck',
  'mottled',
  'baikal',
  'falcated',
  'steamer',
  'scoter',
  'longtail',
  'ringneck',
  'whistler',
  'shelduck',
  'torrent',
  'comb',
  'musk',
  'spotbill',
  'hottentot',
  'marbled',
  'pochard',
  'blue-wing',
  'cinnamon',
]
export const DUCK_NAMES = EPITHETS.flatMap((e) => DUCKS.map((d) => `${e}-${d}`))
const DUCKY = new RegExp(`^((${EPITHETS.join('|')})-)?(${DUCKS.join('|')})(-\\d+)?$`) // a bare duck: older workspaces
// Named by hostd (a duck, or the id before ducks), not by the user: its first titled chat labels it.
export const defaultNamed = (w: Pick<Workspace, 'id' | 'name'>) => w.name === w.id || DUCKY.test(w.name)
// A chat title from message text: its first line, whitespace collapsed, 60 characters.
export const titleOf = (text: string) => text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 60)
const toProject = (r: ProjectDbRow): ProjectRow => ({
  id: r.id,
  path: r.path,
  name: r.name,
  git: !!r.git,
  createdAt: r.created_at,
})
const toWorkspace = (r: WorkspaceCols & Partial<WorkspaceRow>): Workspace => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  ...(r.label && { label: r.label }),
  repoPath: r.repo_path,
  dir: r.dir,
  mode: r.mode,
  branch: r.branch,
  baseBranch: r.base_branch ?? null,
  ...(r.port != null && { port: r.port }),
  ...(r.setup && { setup: JSON.parse(r.setup) }),
  ...(r.created_at != null && { createdAt: r.created_at }),
  ...(r.archived_at != null && { archivedAt: r.archived_at }),
  ...(r.moved_from && { movedFrom: JSON.parse(r.moved_from) }),
  ...(r.moved_to && { movedTo: JSON.parse(r.moved_to) }),
  ...(r.diff && r.archived_at == null && { diff: JSON.parse(r.diff) }),
  ...(r.review && { review: JSON.parse(r.review) }),
})

// Pre-project databases: workspaces had no project (one workspace per session). Give each distinct
// repo_path a project and link its workspaces; folder workspaces of one project merge into the first,
// its chats moving along. Only touches unlinked rows, so it runs on every open.
function migrate(db: Database) {
  const cols = db
    .query<{ name: string }, Bind>('PRAGMA table_info(workspaces)')
    .all()
    .map((c) => c.name)
  if (!cols.includes('project_id')) db.run('ALTER TABLE workspaces ADD COLUMN project_id TEXT REFERENCES projects(id)')
  if (!cols.includes('name')) db.run('ALTER TABLE workspaces ADD COLUMN name TEXT')
  if (!cols.includes('owns_branch')) {
    db.run('ALTER TABLE workspaces ADD COLUMN owns_branch INTEGER NOT NULL DEFAULT 0')
    // Keeps the previous rule: only duckdock/<name> was deleted (<name> = the old session id = workspace id).
    db.run(
      "UPDATE workspaces SET owns_branch = 1 WHERE mode = 'worktree' AND branch = 'duckdock/' || coalesce(name, id)",
    )
  }
  if (!cols.includes('port')) db.run('ALTER TABLE workspaces ADD COLUMN port INTEGER')
  if (!cols.includes('setup')) db.run('ALTER TABLE workspaces ADD COLUMN setup TEXT')
  if (!cols.includes('archived_at')) db.run('ALTER TABLE workspaces ADD COLUMN archived_at INTEGER')
  if (!cols.includes('moved_from')) db.run('ALTER TABLE workspaces ADD COLUMN moved_from TEXT')
  if (!cols.includes('moved_to')) db.run('ALTER TABLE workspaces ADD COLUMN moved_to TEXT')
  if (!cols.includes('label')) db.run('ALTER TABLE workspaces ADD COLUMN label TEXT')
  if (!cols.includes('diff')) db.run('ALTER TABLE workspaces ADD COLUMN diff TEXT')
  if (!cols.includes('review')) db.run('ALTER TABLE workspaces ADD COLUMN review TEXT')
  if (!cols.includes('ticket_todos')) db.run('ALTER TABLE workspaces ADD COLUMN ticket_todos TEXT')
  if (!cols.includes('base_branch')) db.run('ALTER TABLE workspaces ADD COLUMN base_branch TEXT') // null (older rows too): the default
  if (!cols.includes('created_at')) {
    // Older rows: their first chat's time, else none (any merged PR on the branch still counts).
    db.run('ALTER TABLE workspaces ADD COLUMN created_at INTEGER')
    db.run(
      'UPDATE workspaces SET created_at = (SELECT min(created_at) FROM sessions WHERE workspace_id = workspaces.id)',
    )
  }
  usageTables(db)
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS workspaces_port ON workspaces(port)')
  // Where an unreleased 0.2.45 build kept synced trackers (a rolled-back hostd refuses it): the client syncs again.
  db.run("UPDATE settings SET json = json_remove(json, '$.trackers') WHERE scope = 'host'")
  // A setup still running when hostd stopped was killed with it.
  db.run(
    `UPDATE workspaces SET setup = '{"state":"failed","code":null}' WHERE json_extract(setup, '$.state') = 'running'`,
  )
  const scols = db
    .query<{ name: string }, Bind>('PRAGMA table_info(sessions)')
    .all()
    .map((c) => c.name)
  if (!scols.includes('base_sha')) db.run('ALTER TABLE sessions ADD COLUMN base_sha TEXT')
  if (!scols.includes('opts')) db.run('ALTER TABLE sessions ADD COLUMN opts TEXT')
  if (!scols.includes('context')) db.run('ALTER TABLE sessions ADD COLUMN context TEXT')
  if (!scols.includes('todos')) db.run('ALTER TABLE sessions ADD COLUMN todos TEXT')
  if (!scols.includes('moved_from')) db.run('ALTER TABLE sessions ADD COLUMN moved_from TEXT')
  if (!scols.includes('remote')) db.run('ALTER TABLE sessions ADD COLUMN remote TEXT')
  if (!scols.includes('renamed')) db.run('ALTER TABLE sessions ADD COLUMN renamed INTEGER')
  // Chats made before auto-titles: still titled with the workspace name, they take their first (stored, so redacted)
  // message's line; a default-named workspace then takes its first titled chat's. Once, as label arrives with them
  // (0.2.1): later, a chat at its workspace's name was renamed so.
  if (!cols.includes('label'))
    db.transaction(() => {
      const untitled = db
        .query<
          { id: string; p: string | null },
          Bind
        >(`SELECT s.id, (SELECT payload FROM events e WHERE e.session_id = s.id AND e.type = 'user' ORDER BY seq LIMIT 1) AS p
      FROM sessions s JOIN workspaces w ON w.id = s.workspace_id WHERE s.title = w.name`)
        .all()
      for (const r of untitled) {
        const t = r.p && titleOf((JSON.parse(r.p) as { text?: string }).text ?? '')
        if (t) db.query('UPDATE sessions SET title = ? WHERE id = ?').run(t, r.id)
      }
      for (const w of db
        .query<Pick<Workspace, 'id' | 'name'>, Bind>('SELECT id, name FROM workspaces WHERE label IS NULL')
        .all()) {
        if (!defaultNamed(w)) continue
        const first = db
          .query<{ title: string }, Bind>(
            'SELECT title FROM sessions WHERE workspace_id = ? AND title != ? ORDER BY created_at LIMIT 1',
          )
          .get(w.id, w.name)
        if (first) db.query('UPDATE workspaces SET label = ? WHERE id = ?').run(first.title, w.id)
      }
    })()
  db.transaction(() => {
    for (const w of db
      .query<WorkspaceRow, Bind>('SELECT * FROM workspaces WHERE project_id IS NULL ORDER BY rowid')
      .all()) {
      let path = w.repo_path
      try {
        path = realpathSync(path)
      } catch {} // gone: keep the recorded path
      let p = db.query<ProjectDbRow, Bind>('SELECT * FROM projects WHERE path = ?').get(path)
      if (!p) {
        p = {
          id: newProjectId(),
          path,
          name: basename(path) || path,
          git: w.mode === 'worktree' || existsSync(join(path, '.git')) ? 1 : 0,
          created_at: Date.now(),
        }
        db.query('INSERT INTO projects VALUES (?, ?, ?, ?, ?)').run(p.id, p.path, p.name, p.git, p.created_at)
      }
      const folder =
        w.mode === 'folder'
        && db
          .query<{ id: string }, Bind>("SELECT id FROM workspaces WHERE project_id = ? AND mode = 'folder'")
          .get(p.id)
      if (folder) {
        // Each old folder chat had its own base; keep it so workspace.diff with its sessionId still shows that chat's changes.
        db.query('UPDATE sessions SET workspace_id = ?, base_sha = coalesce(base_sha, ?) WHERE workspace_id = ?').run(
          folder.id,
          w.base_sha,
          w.id,
        )
        db.query('DELETE FROM workspaces WHERE id = ?').run(w.id)
      } else {
        // Worktree name = old session id keeps the duckdock/<name> branch cleanup rule intact.
        db.query('UPDATE workspaces SET project_id = ?, name = ? WHERE id = ?').run(
          p.id,
          w.mode === 'folder' ? p.name : w.id,
          w.id,
        )
      }
    }
  })()
}
