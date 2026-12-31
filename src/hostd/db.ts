// hostd's database: projects, workspaces, chats, their events and queues, and the settings, with the migrations. The
// board's rows are board-store.ts's, the factory's factory/store/'s.
import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync } from 'node:fs'
import { join } from 'node:path'

import { ensureHome } from '../node/home.ts'
import { ACTIVITY, chatKind, DEFAULT_REMOTE, ranModel, REPLY, saidOf, WAITING_TYPES, waiting } from '../protocol.ts'
import type {
  AgentEvent,
  AgentId,
  AgentKind,
  AllowedFolder,
  Away,
  DistTag,
  ChatKind,
  Child,
  ContextUsage,
  FactoryHalt,
  FactoryWhy,
  Params,
  DockSettings,
  FileRef,
  GoneChats,
  HelperId,
  HostSettings,
  ImageRef,
  LimitMode,
  LimitState,
  NoteOwner,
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
import { asProjectId, asSessionId, asWorkspaceId } from '../protocol/ids.ts'
import type { BoxChoice, PeerHost } from '../schema/settings.ts'
import type { AlarmRow } from './alarms.ts'
import type { PoolList } from './box/pool.ts'
import { chatSearchTables, OWN, searchChats } from './chat-search.ts'
import type { Kept } from './folders/folders.ts'
import { heavyTables } from './heavy/log.ts'
import { type Bind, sqlIn, table } from './schema.ts'
import { usageTables } from './usage/usage.ts'

// The tables' rows as the queries select them; JSON columns as text, decoded by toSession, toWorkspace, toEvent.
type ProjectDbRow = { id: ProjectId; path: string; name: string; git: number; created_at: number; rank: number | null }
// Without the columns sessionSql leaves out.
type WorkspaceCols = {
  id: WorkspaceId
  repo_path: string
  dir: string
  mode: WorkspaceMode
  branch: string | null
  project_id: ProjectId
  name: string
  ticket_key: string | null
  ticket_tracker: NonNullable<Workspace['ticket']>['tracker'] | null
  label: string | null
  base_branch: string | null
  archived_at: number | null
  moved_from: string | null
  moved_to: string | null
  created_at: number | null
  review: string | null
  feed_off: number
}
type WorkspaceRow = WorkspaceCols & {
  owns_branch: number
  parent: WorkspaceId | null
  port: number | null
  setup: string | null
  diff: string | null
  ticket_todos: string | null
  rank: number | null
}
type SessionRow = {
  id: SessionId
  workspace_id: WorkspaceId
  agent: AgentId
  agent_session_id: string | null
  status: SessionStatus
  permission: PermissionMode
  title: string
  created_at: number
  opts: string | null
  context: string | null
  todos: string | null
  suggestion: string | null
  moved_from: string | null
  remote: string | null
  renamed: number | null
  answers: string | null
  board_muted: number
  feed_off: number
  chat_archived_at: number | null
  chat_moved_to: string | null
  away: string | null
  back: number | null
  handle: string
  aliases: string
}
type SessionJoinRow = SessionRow
  & Omit<WorkspaceCols, 'id' | 'name' | 'base_branch' | 'moved_from' | 'created_at' | 'feed_off'> & {
    ws_base_branch: string | null
    ws_feed_off: number
    workspace_name: string
    ws_moved_from: string | null
    ws_created_at: number | null
    last_seq: number
    reply_seq: number | null
    active_at: number | null
    said: string | null
    agent_open: number | null
  }
type ChildRow = {
  start_seq: number | null
  start_ts: number | null
  end_seq: number | null
  end_ts: number | null
  cost: number
  own: number
}
type EventRow = { session_id: SessionId; seq: number; ts: number; type: string; payload: string }

// A chat whose newest event is older than the bound ts: the prune's (idleChats, dropEvents).
const IDLE = '(SELECT ts FROM events e WHERE e.session_id = s.id ORDER BY seq DESC LIMIT 1) < ?'
// Chat s's turns' dollars and count in its events; its row keeps what a prune dropped (events_cost, events_turns).
const COST =
  "SELECT coalesce(sum(json_extract(payload, '$.costUsd')), 0) FROM events e WHERE e.session_id = s.id AND e.type = 'turn_end'"
const TURNS = "SELECT count(*) FROM events e WHERE e.session_id = s.id AND e.type = 'turn_start'"
// Chat s was forked: few chats are, so the rest skip the sort of all their user events (sessionSql agent_open).
const FORKED = "SELECT 1 FROM events e INDEXED BY events_type WHERE e.session_id = s.id AND e.type = 'forked'"
// A user event that the human wrote (sessions/approval-review.ts human).
const HUMAN = `type = 'user' AND ${['origin', 'relay', 'own'].map((k) => `json_extract(payload, '$.${k}') IS NULL`).join(' AND ')}`

export function openDb(home: string) {
  ensureHome(home)
  const file = join(home, 'state.db')
  const db = new Database(file, { create: true, strict: true })
  let settingsRev = 0 // settingsRev below
  db.run('PRAGMA busy_timeout = 5000') // another hostd winding down still writes for a moment
  db.run('PRAGMA journal_mode = WAL')
  for (const f of [file, `${file}-wal`, `${file}-shm`]) if (existsSync(f)) chmodSync(f, 0o600)
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      git INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      rank INTEGER
    )
  `,
  )
  // base_branch: null, the default.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      repo_path TEXT NOT NULL,
      dir TEXT NOT NULL,
      mode TEXT NOT NULL,
      branch TEXT,
      project_id TEXT REFERENCES projects(id),
      name TEXT,
      owns_branch INTEGER NOT NULL DEFAULT 0,
      port INTEGER,
      setup TEXT,
      archived_at INTEGER,
      moved_from TEXT,
      moved_to TEXT,
      ticket_key TEXT,
      ticket_tracker TEXT,
      label TEXT,
      diff TEXT,
      review TEXT,
      ticket_todos TEXT,
      base_branch TEXT,
      created_at INTEGER,
      feed_off INTEGER NOT NULL DEFAULT 0,
      rank INTEGER,
      parent TEXT
    )
  `,
  )
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id),
      agent TEXT NOT NULL,
      agent_session_id TEXT,
      status TEXT NOT NULL,
      permission TEXT NOT NULL,
      title TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      opts TEXT,
      context TEXT,
      todos TEXT,
      suggestion TEXT,
      moved_from TEXT,
      remote TEXT,
      renamed INTEGER,
      answers TEXT,
      board_muted INTEGER NOT NULL DEFAULT 0,
      feed_off INTEGER NOT NULL DEFAULT 0,
      chat_archived_at INTEGER,
      chat_moved_to TEXT,
      events_floor INTEGER NOT NULL DEFAULT 0,
      events_cost REAL NOT NULL DEFAULT 0,
      events_turns INTEGER NOT NULL DEFAULT 0,
      handle TEXT NOT NULL DEFAULT '',
      aliases TEXT NOT NULL DEFAULT '[]',
      looked INTEGER NOT NULL DEFAULT 0,
      away TEXT,
      back INTEGER
    )
  `,
  )
  // before 0.18.0: a chat may name the hosts of its commands itself (auto). Now the pool decides.
  db.run(`
    UPDATE sessions SET opts = json_set(json_remove(opts, '$.box.auto'), '$.box.pool', json('true'))
    WHERE json_extract(opts, '$.box.auto') IS NOT NULL
  `)
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS events (
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      ts INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (session_id, seq)
    )
  `,
  )
  // A chat's earlier agent sessions (one a /clear replaced): their transcripts' turns are still the chat's (usage-scan).
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS agent_sessions (
      agent TEXT NOT NULL,
      agent_session TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY (agent, agent_session)
    )
  `,
  )
  // A removed chat's kind (ChatKind, absent: 'chat') by its agent sessions: workspace.history tells whose it was.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS chat_kinds (
      agent TEXT NOT NULL,
      agent_session TEXT NOT NULL,
      kind TEXT NOT NULL,
      PRIMARY KEY (agent, agent_session)
    )
  `,
  )
  // The removed chats (GoneChats).
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS gone_chats (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      agent TEXT NOT NULL
    )
  `,
  )
  // Messages queued while a chat's turn runs: survive hostd restarts and open paused after one.
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS queued_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      ord INTEGER NOT NULL,
      text TEXT NOT NULL,
      images TEXT,
      files TEXT,
      rid TEXT,
      at INTEGER NOT NULL
    )
  `,
  )
  // What wakes a chat after its turn (alarms.ts); json: AlarmRow.
  table(db, 'CREATE TABLE IF NOT EXISTS alarms (session_id TEXT PRIMARY KEY, json TEXT NOT NULL)')
  // scope: "host", "dock", "trackers", "local:<project id>", "trust:<project id>" or "mode:<project id>"; json:
  // HostSettings / DockSettings / SyncedTrackers / ProjectSettings / {hash} / {mode: TrustMode} (absent: "ask");
  // "hold": host.shutdown's hold ({on}), which the next start takes (server/server.ts).
  table(db, 'CREATE TABLE IF NOT EXISTS settings (scope TEXT PRIMARY KEY, json TEXT NOT NULL)')

  // Running script process groups (pgid = leader pid) and the leader's `ps -o lstart=`, so a hostd
  // that died without stopping them can kill them on its next start.
  table(db, 'CREATE TABLE IF NOT EXISTS script_procs (pgid INTEGER PRIMARY KEY, started TEXT NOT NULL)')

  usageTables(db)
  heavyTables(db)
  chatSearchTables(db)
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS workspaces_port ON workspaces(port)')
  db.run('CREATE INDEX IF NOT EXISTS events_type ON events(session_id, type)') // a chat's events of a type
  db.run('CREATE INDEX IF NOT EXISTS queued_messages_session ON queued_messages(session_id, ord)')
  // A setup still running when hostd stopped was killed with it.
  db.run(`
    UPDATE workspaces
    SET setup = '{"state":"failed","code":null}'
    WHERE json_extract(setup, '$.state') = 'running'
  `)

  // A chat's newest event of these types, its col: Session's derived fields. The (session_id, seq) key walks back from
  // the newest, so it reads as far as the last such event. own: the chat's own, not a sub-agent's (parent). byType:
  // types sparser than the chat (forked, user) read only their own rows through events_type, then sort them by seq.
  const lastOf = (types: ReadonlySet<string>, col: string, own = false, byType = false) => {
    const of = sqlIn([...types]),
      mine = own ? ` AND ${OWN}` : '',
      by = byType ? ' INDEXED BY events_type' : ''
    return `
      SELECT ${col} FROM events e${by}
      WHERE e.session_id = s.id AND e.type IN (${of})${mine}
      ORDER BY seq DESC LIMIT 1
    `
  }
  const sessionSql = `
    SELECT
      s.*, w.repo_path, w.dir, w.mode, w.branch, w.base_branch AS ws_base_branch, w.project_id,
      w.name AS workspace_name, w.label, w.ticket_key, w.ticket_tracker, w.archived_at, w.moved_from AS ws_moved_from, w.moved_to,
      w.created_at AS ws_created_at, w.review, w.feed_off AS ws_feed_off,
      max(s.events_floor, (SELECT coalesce(max(seq), 0) FROM events e WHERE e.session_id = s.id)) AS last_seq,
      (${lastOf(REPLY, 'seq', true)}) AS reply_seq,
      (${lastOf(ACTIVITY, 'ts')}) AS active_at,
      (${lastOf(SAID, "json_extract(payload, '$.text')", true)}) AS said,
      CASE WHEN EXISTS (${FORKED}) THEN (${lastOf(new Set(['forked', 'user']), 'type', false, true)}) = 'forked' END
        AS agent_open
    FROM sessions s
    JOIN workspaces w ON w.id = s.workspace_id
  `
  // waits: the chat's events of WAITING_TYPES in seq order (waitsOf).
  const toSession = (r: SessionJoinRow, waits: SessionEvent[]): Session => {
    const o: SessionOpts = JSON.parse(r.opts ?? '{}'),
      pending = waiting(waits).filter((m) => !m.auto).length
    return {
      id: r.id,
      agent: r.agent,
      agentSessionId: r.agent_session_id,
      status: r.status,
      permission: r.permission,
      title: r.title,
      lastSeq: r.last_seq,
      createdAt: r.created_at,
      kind: chatKind(o),
      ...(o.factoryKey && { factoryKey: o.factoryKey }),
      replySeq: r.reply_seq ?? 0,
      ...(r.active_at != null && { activeAt: r.active_at }),
      ...(r.said != null && { said: saidOf(r.said) }),
      ...(pending > 0 && { pending }),
      ...(r.board_muted && { muted: true }),
      ...(r.feed_off && { feedOff: 'chat' as const }), // its own; sessions/board.ts feedOff judges the wider levels
      ...(r.handle && { handle: r.handle }),
      ...(r.aliases !== '[]' && { aliases: JSON.parse(r.aliases) as string[] }),
      ...(r.chat_archived_at != null && { archivedAt: r.chat_archived_at }),
      ...(r.chat_moved_to != null && { movedTo: { host: r.chat_moved_to } }),
      workspace: toWorkspace({
        ...r,
        id: r.workspace_id,
        name: r.workspace_name,
        base_branch: r.ws_base_branch,
        moved_from: r.ws_moved_from,
        created_at: r.ws_created_at,
        feed_off: r.ws_feed_off,
      }),
      ...(o.model !== undefined && { model: o.model }),
      ...(o.effort !== undefined && { effort: o.effort }),
      ...(o.fast && { fast: true }),
      ...(o.options && { options: o.options }),
      ...(o.plan && { plan: true }),
      ...(o.keepWarm && { keepWarm: true }),
      ...(r.away && { away: JSON.parse(r.away) as Away }),
      ...(r.back != null && { back: r.back }),
      ...(o.box && { box: o.box }),
      ...(o.helper && { helper: o.helper }),
      ...(o.talk && { talk: true }),
      ...(o.handoffFrom && { handoffFrom: o.handoffFrom }),
      ...(r.agent_open && { agentOpen: true }),
      ...(o.reviewOf && { reviewOf: o.reviewOf }),
      ...(o.itemReviewOf && { itemReviewOf: o.itemReviewOf }),
      ...(o.check && { check: o.check }),
      ...(o.parent && { parent: o.parent }),
      ...(o.readOnly && { readOnly: true }),
      ...(o.aside && { aside: true }),
      ...(o.parent && o.startedBy === o.parent && !r.chat_archived_at && { child: childOf(r.id, o) }),
      ...(r.context && { context: JSON.parse(r.context) }),
      ...(r.todos && { todos: JSON.parse(r.todos) }),
      ...(r.suggestion && { suggestion: r.suggestion }),
      ...(r.moved_from && { movedFrom: JSON.parse(r.moved_from) }),
      ...(r.remote && { remote: (JSON.parse(r.remote) as RemoteRow).url }),
    }
  }
  const toEvent = (r: EventRow): SessionEvent => {
    const e: AgentEvent = JSON.parse(r.payload)
    return { ...e, session: r.session_id, seq: r.seq, ts: r.ts }
  }
  // The events that decide waiting() (protocol/session.ts) of the chats in ids (an SQL set), by chat, in seq order: one query for a
  // whole list. INDEXED BY: without ANALYZE stats the planner walks the chat's (session_id, seq) range.
  const waitsOf = (ids: string, ...bind: Bind) =>
    Map.groupBy(
      db
        .query<EventRow, Bind>(
          `
          SELECT * FROM events INDEXED BY events_type
          WHERE session_id IN (${ids}) AND type IN (${sqlIn(WAITING_TYPES)})
          ORDER BY seq
        `,
        )
        .all(...bind)
        .map(toEvent),
      (e) => e.session,
    )
  // The chat's messages waiting for its user.
  const waitingIn = (id: SessionId) => waiting(waitsOf('?', id).get(id) ?? [])
  // The chats that where (an SQL WHERE on sessions s, or '') keeps, oldest first: list and its narrower reads.
  const listWhere = (where: string, ...bind: Bind) => {
    const waits = waitsOf(`SELECT id FROM sessions s${where}`, ...bind)
    return db
      .query<SessionJoinRow, Bind>(`${sessionSql}${where} ORDER BY s.created_at`)
      .all(...bind)
      .map((r) => toSession(r, waits.get(r.id) ?? []))
  }

  // A subchat's last turn_start and turn_end, its dollars (events_cost: what a prune dropped) and whether the human wrote to it, in one query.
  const CHILD_SQL = `
    SELECT
      (${lastOf(new Set(['turn_start']), 'seq')}) AS start_seq,
      (${lastOf(new Set(['turn_start']), 'ts')}) AS start_ts,
      (${lastOf(new Set(['turn_end']), 'seq')}) AS end_seq,
      (${lastOf(new Set(['turn_end']), 'ts')}) AS end_ts,
      events_cost + (${COST}) AS cost,
      EXISTS (SELECT 1 FROM events e WHERE e.session_id = s.id AND ${HUMAN}) AS own
    FROM sessions s
    WHERE id = ?
  `
  // The chat's model (ranModel) as the clients read it from its events: its last turn that names one, else s's. The
  // SQL keeps ranModel's predicate; INDEXED BY: only turn_ends and model_switches are read, not the whole chat back to the one that names a model.
  const ranOf = (id: SessionId, s: { model?: string }) => {
    const r = db
      .query<EventRow, Bind>(
        `SELECT * FROM events INDEXED BY events_type
         WHERE session_id = ?1
           AND type IN ('turn_end', 'model_switch')
           AND (
             (type = 'turn_end' AND json_extract(payload, '$.model') <> '')
             OR (type = 'model_switch' AND json_extract(payload, '$.from.agent') <> json_extract(payload, '$.to.agent'))
           )
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(id)
    return ranModel(r ? [toEvent(r)] : [], s)
  }
  const childOf = (id: SessionId, o: SessionOpts): Child => {
    const c = db.query<ChildRow, Bind>(CHILD_SQL).get(id)!, // toSession's own row
      model = ranOf(id, o)
    return {
      ...(o.history && { history: true as const }),
      ...(o.as && { as: o.as }),
      costUsd: c.cost,
      ...(model && { model }),
      ...(c.start_ts != null && { from: c.start_ts }),
      ...(c.start_seq != null && c.end_seq != null && c.end_seq > c.start_seq && { to: c.end_ts! }),
      ...(c.own && { own: true as const }),
    }
  }

  // A chat's next seq: past its events and past events_floor, the last seq a prune dropped (dropIdle): no seq goes back.
  const append = db.transaction((session: SessionId, e: AgentEvent): SessionEvent => {
    const { seq } = db
      .query<{ seq: number }, Bind>(`
        SELECT max(
          (SELECT coalesce(max(seq), 0) FROM events WHERE session_id = ?1),
          coalesce((SELECT events_floor FROM sessions WHERE id = ?1), 0)
        ) + 1 AS seq
      `)
      .get(session)!
    const ts = Date.now()
    db.query('INSERT INTO events VALUES (?, ?, ?, ?, ?)').run(session, seq, ts, e.type, JSON.stringify(e))
    return { ...e, session, seq, ts }
  })

  const project = (id: ProjectId) =>
    one(db.query<ProjectDbRow, Bind>('SELECT * FROM projects WHERE id = ?').get(id), toProject)
  return {
    raw: db, // usage/usage.ts takes the Database itself
    ranOf,
    close: () => db.close(),
    // Every chat's own env (live or archived).
    chatEnvs: () =>
      db
        .query<{ env: string }, []>(`
          SELECT json_extract(opts, '$.env') AS env FROM sessions
          WHERE json_extract(opts, '$.env') IS NOT NULL
        `)
        .all()
        .map((r): Record<string, string> => JSON.parse(r.env)),
    has: (id: SessionId) => db.query('SELECT 1 FROM sessions WHERE id = ?').get(id) !== null,
    get: (id: SessionId) => {
      const r = db.query<SessionJoinRow, Bind>(`${sessionSql} WHERE s.id = ?`).get(id)
      return r ? toSession(r, waitsOf('?', id).get(id) ?? []) : null
    },
    list: () => listWhere(''),
    // Each chat's status alone: host.info's count of chats at work, with list's workspace join only.
    statuses: () =>
      db
        .query<{ id: SessionId; status: SessionStatus }, Bind>(
          'SELECT s.id, s.status FROM sessions s JOIN workspaces w ON w.id = s.workspace_id',
        )
        .all(),
    // list's chats of one workspace, of one project, or of one parent (its subchats), in list's order.
    inWorkspace: (ws: WorkspaceId) => listWhere(' WHERE s.workspace_id = ?', ws),
    inProject: (project: ProjectId) =>
      listWhere(' WHERE s.workspace_id IN (SELECT id FROM workspaces WHERE project_id = ?)', project),
    subchats: (parent: SessionId) => listWhere(" WHERE json_extract(s.opts, '$.parent') = ?", parent),
    waiting: waitingIn,
    // Every message event a chat got, a rewound one too.
    messages: (id: SessionId) =>
      db
        .query<EventRow, Bind>("SELECT * FROM events WHERE session_id = ? AND type = 'message' ORDER BY seq")
        .all(id)
        .map((r) => toEvent(r) as Extract<SessionEvent, { type: 'message' }>),
    insert(
      s: Omit<Session, 'lastSeq' | 'replySeq' | 'workspace' | 'kind'>,
      workspaceId: WorkspaceId,
      opts: SessionOpts = {},
    ) {
      db.query(`
        INSERT INTO sessions (
          id, workspace_id, agent, agent_session_id, status, permission, title, created_at, opts, moved_from, handle
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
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
        s.handle ?? '',
      )
    },
    // A new handle; the one before it joins the aliases, so a tag of it still finds the chat.
    setHandle: (id: SessionId, handle: string, aliases: string[]) =>
      db.query('UPDATE sessions SET handle = ?, aliases = ? WHERE id = ?').run(handle, JSON.stringify(aliases), id),
    setStatus: (id: SessionId, status: SessionStatus) =>
      db.query('UPDATE sessions SET status = ? WHERE id = ?').run(status, id),
    setTitle: (id: SessionId, title: string) => db.query('UPDATE sessions SET title = ? WHERE id = ?').run(title, id),
    // session.configure's agent. The agent it leaves keeps its session as an earlier one of the chat: its transcript is
    // still the chat's (usage-scan, archive).
    setAgent: db.transaction((id: SessionId, agent: AgentId, permission: PermissionMode, title: string) => {
      db.query(`
        INSERT OR IGNORE INTO agent_sessions (agent, agent_session, session_id)
        SELECT agent, agent_session_id, id FROM sessions WHERE id = ? AND agent <> ? AND agent_session_id IS NOT NULL
      `).run(id, agent)
      db.query('UPDATE sessions SET agent = ?, permission = ?, title = ? WHERE id = ?').run(
        agent,
        permission,
        title,
        id,
      )
    }),
    setContext: (id: SessionId, c: ContextUsage) =>
      db.query('UPDATE sessions SET context = ? WHERE id = ?').run(JSON.stringify(c), id),
    setTodos: (id: SessionId, items: TodoItem[] | null) =>
      db.query('UPDATE sessions SET todos = ? WHERE id = ?').run(items && JSON.stringify(items), id),
    setSuggestion: (id: SessionId, text: string | null) =>
      db.query('UPDATE sessions SET suggestion = ? WHERE id = ?').run(text, id),
    setAgentSessionId: db.transaction((id: SessionId, a: string) => {
      db.query(`
        INSERT OR IGNORE INTO agent_sessions (agent, agent_session, session_id)
        SELECT agent, agent_session_id, id FROM sessions WHERE id = ? AND agent_session_id <> ?
      `).run(id, a)
      db.query('UPDATE sessions SET agent_session_id = ? WHERE id = ?').run(a, id)
    }),
    // Renamed in duckdock and not yet on the agent's side: its own names wait until it has this one (sessions/sessions.ts).
    renamed: (id: SessionId) =>
      !!db.query<Pick<SessionRow, 'renamed'>, Bind>('SELECT renamed FROM sessions WHERE id = ?').get(id)?.renamed,
    setRenamed: (id: SessionId, on: boolean) =>
      db.query('UPDATE sessions SET renamed = ? WHERE id = ?').run(on ? 1 : null, id),
    // board.mute: its board posts wake nobody.
    setMuted: (id: SessionId, muted: boolean) =>
      db.query('UPDATE sessions SET board_muted = ? WHERE id = ?').run(muted ? 1 : 0, id),
    // board.off: the chat out of the feed (Session.feedOff 'chat').
    setFeedOff: (id: SessionId, off: boolean) =>
      db.query('UPDATE sessions SET feed_off = ? WHERE id = ?').run(off ? 1 : 0, id),
    // The chat's secret answers (sessions/live.ts Live.answers), redacted from its events across hostd restarts.
    answers: (id: SessionId) => {
      const a = db
        .query<Pick<SessionRow, 'answers'>, Bind>('SELECT answers FROM sessions WHERE id = ?')
        .get(id)?.answers
      return a ? (JSON.parse(a) as Record<string, string>) : undefined
    },
    setAnswers: (id: SessionId, answers: Record<string, string>) =>
      db.query('UPDATE sessions SET answers = ? WHERE id = ?').run(JSON.stringify(answers), id),
    // session.archive (at) and session.restore (null). Neither leaves it moved: session.export marks that after.
    // Archived, a chat waits for nothing more (alarms), and it is not put away.
    setChatArchived(id: SessionId, at: number | null) {
      db.query(
        'UPDATE sessions SET chat_archived_at = ?, chat_moved_to = NULL, away = NULL, back = NULL WHERE id = ?',
      ).run(at, id)
      if (at) db.query('DELETE FROM alarms WHERE session_id = ?').run(id)
    },
    setChatMovedTo: (id: SessionId, host: string) =>
      db.query('UPDATE sessions SET chat_moved_to = ? WHERE id = ?').run(host, id),
    // A chat moved back here: its agent session and context stayed on the other host.
    resetAgent: (id: SessionId) =>
      db
        .query(
          "UPDATE sessions SET agent_session_id = NULL, context = NULL, suggestion = NULL, status = 'idle' WHERE id = ?",
        )
        .run(id),
    remove(id: SessionId) {
      db.transaction(() => {
        const s = db
            .query<Pick<SessionRow, 'agent' | 'agent_session_id' | 'opts'>, Bind>(
              'SELECT agent, agent_session_id, opts FROM sessions WHERE id = ?',
            )
            .get(id),
          kind = s && chatKind(JSON.parse(s.opts ?? '{}'))
        if (kind && kind !== 'chat')
          db.query(`
            INSERT OR REPLACE INTO chat_kinds (agent, agent_session, kind)
            SELECT agent, agent_session, ?2 FROM agent_sessions WHERE session_id = ?1
            UNION SELECT agent, agent_session_id, ?2 FROM sessions WHERE id = ?1 AND agent_session_id IS NOT NULL
          `).run(id, kind)
        db.query('DELETE FROM events WHERE session_id = ?').run(id)
        db.query('DELETE FROM queued_messages WHERE session_id = ?').run(id)
        db.query('DELETE FROM alarms WHERE session_id = ?').run(id)
        db.query('DELETE FROM agent_sessions WHERE session_id = ?').run(id)
        db.query(
          'INSERT OR REPLACE INTO gone_chats (id, title, agent) SELECT id, title, agent FROM sessions WHERE id = ?',
        ).run(id)
        db.query('DELETE FROM sessions WHERE id = ?').run(id)
      })()
    },
    goneChats: (): GoneChats =>
      Object.fromEntries(
        db
          .query<{ id: SessionId } & GoneChats[SessionId], Bind>('SELECT id, title, agent FROM gone_chats')
          .all()
          .map(({ id, title, agent }) => [id, { title, agent }]),
      ),
    isGone: (id: SessionId) => db.query('SELECT 1 FROM gone_chats WHERE id = ?').get(id) !== null,
    // The chats whose newest event is older than before: the prune's candidates (hostd/archive/prune.ts).
    idleChats: (before: number) =>
      db
        .query<{ id: SessionId }, Bind>(`SELECT id FROM sessions s WHERE ${IDLE} ORDER BY rowid`)
        .all(before)
        .map((r) => r.id),
    // A chat's events, while it is still idle: the row stays (factory items, usage and the board name it) and keeps
    // what the events told: the last seq (events_floor: the next event numbers on from it), the turns' cost and count.
    // chat_search's trigger drops their rows. false: an event came since, nothing dropped.
    dropEvents: db.transaction((id: SessionId, before: number) => {
      const { changes } = db
        .query(`
        UPDATE sessions AS s
        SET
          events_floor = (SELECT max(seq) FROM events e WHERE e.session_id = s.id),
          events_cost = events_cost + (${COST}),
          events_turns = events_turns + (${TURNS})
        WHERE id = ? AND ${IDLE}
      `)
        .run(id, before)
      if (changes) db.query('DELETE FROM events WHERE session_id = ?').run(id)
      return changes > 0
    }),
    // The kinds removed chats of agent had, by agent session (absent: 'chat').
    kinds: (agent: AgentId) =>
      new Map(
        db
          .query<{ agent_session: string; kind: ChatKind }, Bind>(
            'SELECT agent_session, kind FROM chat_kinds WHERE agent = ?',
          )
          .all(agent)
          .map((r) => [r.agent_session, r.kind]),
      ),
    // Remote Control (remote-control.ts): the claude.ai session's id, to link again, and its page.
    remote: (id: SessionId): RemoteRow | null =>
      one(
        db.query<{ remote: string }, Bind>('SELECT remote FROM sessions WHERE id = ? AND remote IS NOT NULL').get(id),
        (r) => JSON.parse(r.remote),
      ),
    remotes: () =>
      db
        .query<{ id: SessionId }, Bind>('SELECT id FROM sessions WHERE remote IS NOT NULL')
        .all()
        .map((r) => r.id),
    setRemote: (id: SessionId, r: RemoteRow | null) =>
      db.query('UPDATE sessions SET remote = ? WHERE id = ?').run(r && JSON.stringify(r), id),
    cost: (session: SessionId) =>
      db.query<{ c: number }, Bind>(`SELECT events_cost + (${COST}) AS c FROM sessions s WHERE id = ?`).get(session)?.c
      ?? 0,
    queued: (session: SessionId): QueuedRow[] =>
      db
        .query<QueuedDbRow, Bind>('SELECT * FROM queued_messages WHERE session_id = ? ORDER BY ord')
        .all(session)
        .map(toQueued),
    // Session.away and .back; a chat has one of them at most.
    setAway: (id: SessionId, away: Away | null, back: number | null = null) =>
      db.query('UPDATE sessions SET away = ?, back = ? WHERE id = ?').run(away && JSON.stringify(away), back, id),
    aways: () =>
      db
        .query<{ id: SessionId; away: string }, Bind>('SELECT id, away FROM sessions WHERE away IS NOT NULL')
        .all()
        .map((r) => [r.id, JSON.parse(r.away) as Away] as const),
    alarm(session: SessionId): AlarmRow | undefined {
      const r = db.query<{ json: string }, Bind>('SELECT json FROM alarms WHERE session_id = ?').get(session)
      return r ? (JSON.parse(r.json) as AlarmRow) : undefined
    },
    alarms: () =>
      db
        .query<{ session_id: SessionId; json: string }, Bind>('SELECT session_id, json FROM alarms')
        .all()
        .map((r) => [r.session_id, JSON.parse(r.json) as AlarmRow] as const),
    setAlarm: (session: SessionId, r: AlarmRow | null) =>
      void (r
        ? db.query('INSERT OR REPLACE INTO alarms (session_id, json) VALUES (?, ?)').run(session, JSON.stringify(r))
        : db.query('DELETE FROM alarms WHERE session_id = ?').run(session)),
    enqueue(session: SessionId, r: Omit<QueuedRow, 'ord'>) {
      db.query(`
        INSERT INTO queued_messages (id, session_id, ord, text, images, files, rid, at)
        SELECT ?, ?, coalesce(max(ord), 0) + 1, ?, ?, ?, ?, ? FROM queued_messages WHERE session_id = ?2
      `).run(
        r.id,
        session,
        r.text,
        r.images?.length ? JSON.stringify(r.images) : null,
        r.files?.length ? JSON.stringify(r.files) : null,
        r.rid ?? null,
        r.at,
      )
    },
    // Only inside the transaction that writes its user event, or as its delete: undefined, gone already.
    dequeue: (session: SessionId, id: string): QueuedRow | undefined => {
      const r = db
        .query<QueuedDbRow, Bind>('DELETE FROM queued_messages WHERE session_id = ? AND id = ? RETURNING *')
        .get(session, id)
      return r ? toQueued(r) : undefined
    },
    clearQueue: (session: SessionId): QueuedRow[] =>
      db
        .query<QueuedDbRow, Bind>('DELETE FROM queued_messages WHERE session_id = ? RETURNING *')
        .all(session)
        .map(toQueued),
    moveQueue(session: SessionId, id: string, dir: -1 | 1): boolean {
      const rows = db
        .query<{ id: string; ord: number }, Bind>(
          'SELECT id, ord FROM queued_messages WHERE session_id = ? ORDER BY ord',
        )
        .all(session)
      const i = rows.findIndex((r) => r.id === id),
        j = i + dir
      if (i < 0 || j < 0 || j >= rows.length) return false
      const a = rows[i]!,
        b = rows[j]!
      db.transaction(() => {
        db.query('UPDATE queued_messages SET ord = -1 WHERE session_id = ? AND id = ?').run(session, a.id)
        db.query('UPDATE queued_messages SET ord = ? WHERE session_id = ? AND id = ?').run(a.ord, session, b.id)
        db.query('UPDATE queued_messages SET ord = ? WHERE session_id = ? AND id = ?').run(b.ord, session, a.id)
      })()
      return true
    },
    queuedSessions: (): SessionId[] =>
      db
        .query<{ session_id: SessionId }, []>('SELECT DISTINCT session_id FROM queued_messages')
        .all()
        .map((r) => r.session_id),

    projects: () => db.query<ProjectDbRow, Bind>('SELECT * FROM projects ORDER BY created_at').all().map(toProject),
    project,
    // The same, refused when this host has no such project.
    mustProject: (id: ProjectId) => {
      const p = project(id)
      if (!p) throw new Error(`no project ${id}`)
      return p
    },
    projectByPath: (path: string) =>
      one(db.query<ProjectDbRow, Bind>('SELECT * FROM projects WHERE path = ?').get(path), toProject),
    insertProject: (p: ProjectRow) =>
      db
        .query('INSERT INTO projects (id, path, name, git, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(p.id, p.path, p.name, p.git ? 1 : 0, p.createdAt),
    // A project's row is what the settings' snapshot shows it with: a write of it counts as theirs (settingsRev).
    setProjectName: (id: ProjectId, name: string) => (
      settingsRev++,
      db.query('UPDATE projects SET name = ? WHERE id = ?').run(name, id)
    ),
    setProjectRanks: db.transaction((ids: ProjectId[]) => {
      settingsRev++
      db.run('UPDATE projects SET rank = NULL')
      ids.forEach((id, i) => db.query('UPDATE projects SET rank = ? WHERE id = ?').run(i, id))
    }),
    removeProject: (id: ProjectId) => {
      settingsRev++
      db.query('DELETE FROM settings WHERE scope IN (?, ?, ?, ?, ?, ?, ?)').run(
        `local:${id}`,
        `trust:${id}`,
        `mode:${id}`,
        `repo:${id}`,
        `origin:${id}`,
        `remote:${id}`,
        `factory:${id}`,
      )
      db.query('DELETE FROM heavy_runs WHERE project = ?').run(id)
      db.query('DELETE FROM projects WHERE id = ?').run(id)
    },
    deleteSettings: (scope: keyof Scopes) => (
      settingsRev++,
      db.query('DELETE FROM settings WHERE scope = ?').run(scope)
    ),
    // The git remote a project works with (project.setRemote), origin unless set: every git and gh call names it.
    gitRemote: (project: string): string =>
      (
        JSON.parse(
          db.query<{ json: string }, Bind>('SELECT json FROM settings WHERE scope = ?').get(`remote:${project}`)?.json
            ?? '{}',
        ) as Scopes[`remote:${string}`]
      ).remote ?? DEFAULT_REMOTE,
    settings: <S extends keyof Scopes>(scope: S): Scopes[S] =>
      JSON.parse(
        db.query<{ json: string }, Bind>('SELECT json FROM settings WHERE scope = ?').get(scope)?.json ?? '{}',
      ),
    hasSettings: (scope: keyof Scopes) => !!db.query('SELECT 1 FROM settings WHERE scope = ?').get(scope),
    setSettings: (scope: keyof Scopes, v: object) => (
      settingsRev++,
      db
        .query('INSERT INTO settings VALUES (?, ?) ON CONFLICT (scope) DO UPDATE SET json = excluded.json')
        .run(scope, JSON.stringify(v))
    ),
    // This connection's writes of what the settings' snapshot reads so far: setSettings, deleteSettings, removeProject,
    // setProjectName and setProjectRanks are their only writers (settings/settings.ts's snapshot gate; another connection's show
    // in PRAGMA data_version).
    settingsRev: () => settingsRev,
    // An aside's answer (Session.reply, as stored): its own last assistant text after its fork point, not its parent's
    // copied before it.
    asideReply: (id: SessionId) =>
      db.query<{ seq: number; text: string }, Bind>(ASIDE_REPLY_SQL).get(id, id) ?? undefined,
    // The other hosts that open chats run their commands on.
    boxHosts: () =>
      db
        .query<{ box: string }, []>(
          `SELECT DISTINCT json_extract(s.opts, '$.box') AS box FROM sessions s
           JOIN workspaces w ON w.id = s.workspace_id
           WHERE box IS NOT NULL AND s.chat_archived_at IS NULL AND s.chat_moved_to IS NULL AND w.archived_at IS NULL`,
        )
        .all()
        .flatMap((r) => {
          const { host } = JSON.parse(r.box) as BoxChoice
          return host ?? []
        }),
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
    // A task's worktrees.
    treesOf: (task: WorkspaceId) =>
      db
        .query<WorkspaceRow, Bind>('SELECT * FROM workspaces WHERE parent = ? ORDER BY rowid')
        .all(task)
        .map(toWorkspace),
    insertWorkspace: (w: Workspace, ownsBranch: boolean) =>
      db
        .query(`
          INSERT INTO workspaces (
            id, repo_path, dir, mode, branch, base_branch, project_id, name, owns_branch, port, moved_from, created_at, ticket_key, ticket_tracker, parent
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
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
          w.ticket?.key ?? null,
          w.ticket?.tracker ?? null,
          w.parent ?? null,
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
    // The task-list comments trackers/trackers.ts mirrors into the workspace's tickets, by key: the comment's id, the text last sent.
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
    setTicket: (id: WorkspaceId, ticket: Workspace['ticket']) =>
      db
        .query('UPDATE workspaces SET ticket_key = ?, ticket_tracker = ? WHERE id = ?')
        .run(ticket?.key ?? null, ticket?.tracker ?? null, id),
    setLabel: (id: WorkspaceId, label: string) =>
      db.query('UPDATE workspaces SET label = ? WHERE id = ?').run(label, id),
    // board.workspaceOff: its chats out of the feed (Workspace.feedOff).
    setWsFeedOff: (id: WorkspaceId, off: boolean) =>
      db.query('UPDATE workspaces SET feed_off = ? WHERE id = ?').run(off ? 1 : 0, id),
    setArchived: (id: WorkspaceId, at: number | null) =>
      db.query('UPDATE workspaces SET archived_at = ? WHERE id = ?').run(at, id),
    setMovedTo: (id: WorkspaceId, to: Workspace['movedTo'] | null) =>
      db.query('UPDATE workspaces SET moved_to = ? WHERE id = ?').run(to ? JSON.stringify(to) : null, id),
    // workspace.order: the listed ones take their index, the project's others none.
    setWorkspaceRanks: db.transaction((project: ProjectId, ids: WorkspaceId[]) => {
      db.query('UPDATE workspaces SET rank = NULL WHERE project_id = ?').run(project)
      ids.forEach((id, i) => db.query('UPDATE workspaces SET rank = ? WHERE id = ?').run(i, id))
    }),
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
    // A chat's own events of a type, oldest first (workspace.artifacts' published ones).
    eventsOf: <T extends AgentEvent['type']>(session: SessionId, type: T) =>
      db
        .query<EventRow, Bind>(`SELECT * FROM events WHERE session_id = ? AND type = ? AND ${OWN} ORDER BY seq`)
        .all(session, type)
        .map(toEvent) as Extract<SessionEvent, { type: T }>[],
    // What was sent to the project's chats since then in at most chars characters each, oldest first. A fork's copy of a
    // message has its time: one of them.
    sentIn: (project: ProjectId, since: number, chars: number) =>
      db
        .query<EventRow, Bind>(`
          SELECT e.* FROM workspaces w
          JOIN sessions s ON s.workspace_id = w.id
          JOIN events e ON e.session_id = s.id AND e.type = 'user'
          WHERE w.project_id = ? AND e.ts >= ? AND length(json_extract(e.payload, '$.text')) <= ?
          GROUP BY e.ts
          ORDER BY e.ts
        `)
        .all(project, since, chars)
        .map(toEvent) as Extract<SessionEvent, { type: 'user' }>[],
    // before: the newest one under that seq
    lastEvent: <T extends AgentEvent['type']>(session: SessionId, type: T, before = Number.MAX_SAFE_INTEGER) =>
      one(
        db
          .query<EventRow, Bind>(
            `SELECT * FROM events WHERE session_id = ? AND type = ? AND seq < ? AND ${OWN} ORDER BY seq DESC LIMIT 1`,
          )
          .get(session, type, before),
        toEvent,
      ) as Extract<SessionEvent, { type: T }> | null,
    // shell events of the session with no shell_end of the same id.
    openShells: (session: SessionId) =>
      db
        .query<EventRow, Bind>(`
          SELECT * FROM events s
          WHERE s.session_id = ?1
            AND s.type = 'shell'
            AND NOT EXISTS (
              SELECT 1 FROM events e
              WHERE e.session_id = ?1
                AND e.type = 'shell_end'
                AND json_extract(e.payload, '$.id') = json_extract(s.payload, '$.id')
            )
          ORDER BY s.seq
        `)
        .all(session)
        .map(toEvent) as Extract<SessionEvent, { type: 'shell' }>[],
    search: (p: Params<'session.search'>, among?: SessionId[]) => searchChats(db, p, among),
    // The chats that have the owner's memory.
    remembering: (w: NoteOwner) =>
      db
        .query<{ id: SessionId }, Bind>("SELECT id FROM sessions WHERE json_extract(opts, '$.memory.owner.id') = ?")
        .all(w.id)
        .map((r) => r.id),
    // The settled chats that may write to a memory, with news since the last look back (looked, a seq) and
    // none after before.
    quietTalks: (before: number) =>
      db
        .query<{ id: SessionId; owner: string; looked: number; seq: number; floor: number }, Bind>(`
          SELECT s.id, json_extract(s.opts, '$.memory.owner') AS owner, s.looked, e.seq, s.events_floor AS floor
          FROM sessions s
          JOIN events e ON e.session_id = s.id AND e.seq = (SELECT max(seq) FROM events WHERE session_id = s.id)
          WHERE owner NOT NULL
            AND json_extract(s.opts, '$.memory.read') IS NULL
            AND s.status IN ('idle', 'error')
            AND s.chat_moved_to IS NULL
            AND e.seq > s.looked
            AND e.ts <= ?
        `)
        .all(before)
        .map((r) => ({ ...r, owner: JSON.parse(r.owner) as NoteOwner })),
    looked: (id: SessionId, seq: number) => db.query('UPDATE sessions SET looked = ? WHERE id = ?').run(seq, id),
    turns: (session: SessionId) =>
      db.query<{ n: number }, Bind>(`SELECT events_turns + (${TURNS}) AS n FROM sessions s WHERE id = ?`).get(session)
        ?.n ?? 0,
  }
}

export type QueuedRow = {
  id: string
  ord: number
  text: string
  images?: ImageRef[]
  files?: FileRef[]
  rid?: string
  at: number
}
type QueuedDbRow = {
  id: string
  ord: number
  text: string
  images: string | null
  files: string | null
  rid: string | null
  at: number
}
const toQueued = (r: QueuedDbRow): QueuedRow => ({
  id: r.id,
  ord: r.ord,
  text: r.text,
  ...(r.images && { images: JSON.parse(r.images) as ImageRef[] }),
  ...(r.files && { files: JSON.parse(r.files) as FileRef[] }),
  ...(r.rid && { rid: r.rid }),
  at: r.at,
})
export type Db = ReturnType<typeof openDb>
interface RemoteRow {
  id: string
  url: string
}
// sessions.opts: session.create's settings layer (checkSessionOpts) and what started the chat (sessions/sessions.ts create's link).
export type StoredLimit = LimitState & { mode?: LimitMode; retrySeq?: number }
// Whose notes the chat's agent has (notes/agent.ts). read: it changes none (someone else's event is in it, or it is a
// subchat).
export type ChatMemory = { owner: NoteOwner; read?: true }
type SessionOpts = {
  limit?: StoredLimit
  env?: Record<string, string>
  model?: string
  effort?: string
  fast?: boolean
  options?: Record<string, string>
  plan?: boolean
  keepWarm?: boolean
  box?: Session['box']
  helper?: HelperId
  talk?: boolean // the helper's conversation with the human (bots/chats.ts)
  call?: { chat: SessionId; id: string } // a helper's task that answers in a chat (helper.call)
  handoffFrom?: SessionId
  factory?: boolean
  factoryKey?: string
  reviewer?: boolean

  automation?: boolean // a run of an automation made it
  memory?: ChatMemory
  startedBy?: SessionId
  reviewOf?: SessionId
  itemReviewOf?: SessionId
  check?: Session['check']
  parent?: SessionId // session.fork sub
  readOnly?: boolean
  aside?: boolean // session.fork ask
  history?: boolean // session.start's (Child)
  as?: string
  alone?: boolean // session.start's: it sees no other chat
}
// A chat that only reads: a workspace review's, a read-only subchat. Its agent's own read-only mode holds it
// (AGENT_TRAITS reviews).
export const readsOnly = (o: SessionOpts) => !!(o.reviewOf || o.readOnly)
// The project's factory switches (factory/factory.ts switches): halted (factory.halt: when and by whom).
// signed, tested, cut: [factory.release]'s (cut): the human's sign-off (a sha's prefix), the test's outcome on a
// candidate (why: the fact it failed, null a pass), the recipe's (out: what its tickets show); blocking: the escaped
// keys R2 waits on (FactoryItem.unsettled); awaiting: the candidate R5 waits on (factory.list signoff); rel: the
// candidate line runs join (null: none) and the last version tags (factory.list releases).
export type FactorySwitches = {
  halted?: FactoryHalt
  signed?: string
  blocking?: string[]
  awaiting?: string
  tested?: { sha: string; why: FactoryWhy | null }
  cut?: { sha: string; out: FactoryWhy }
  rel?: { cand: string | null; tags: { tag: string; sha: string }[] }
}
// The settings table's json by scope (openDb's comment); a scope with no row reads as {}.
type Scopes = {
  host: HostSettings
  dock: DockSettings
  trackers: SyncedTrackers
  hold: { on?: true }
  trees: { on?: true; half?: WorkspaceId[] } // a restore's trees not all back yet (archive/restore.ts restoreTrees)
  labs: { board?: boolean; artifacts?: boolean; browser?: boolean; automations?: boolean; bots?: boolean }
  group: Pick<DockSettings, 'env' | 'mcp' | 'autoUpdate'> // the host group's (settings.group)
  boxGrants: { from?: PeerHost[] } // the hosts whose chats may run commands here (box/box.ts)
  boxPool: Record<string, PoolList> // the pool's other hosts, by who gave the list (box/pool.ts)
  boxGvisor: { tried?: true } // its install started by itself (box/box.ts)
  boxHosts: { used?: PeerHost[] } // the hosts that chats here ran commands on (sessions/box.ts)
  folderHub: { alias?: string } // the hub that this machine joins for its folders (folders/link.ts)
  folders: { open?: AllowedFolder[] } // the folders that the human opened to the sync here (folders/host.ts)
  folderHosts: Partial<Params<'folders.hosts'>> // the hosts of the sync whose center is here, as the client sent them
  folderSync: Kept // what the center last knew of them (folders/folders.ts)
  channels: Partial<Record<AgentKind, DistTag>> // the channel duckdock wrote last into each agent's config (server/server.ts)
} & Record<`local:${string}`, ProjectSettings>
  & Record<`trust:${string}`, { hash?: string }>
  & Record<`mode:${string}`, { mode?: TrustMode }>
  & Record<`repo:${string}`, { on?: true }>
  & Record<`origin:${string}`, { origin?: string }> // the approved origin (hostd/settings/settings.ts approvedOf)
  & Record<`remote:${string}`, { remote?: string }> // project.setRemote's; none: origin
  & Record<`factory:${string}`, FactorySwitches>
export type TodoNotes = Record<string, { comment: string; text: string }>

const SAID: ReadonlySet<string> = new Set(['assistant_text'])
const ASIDE_REPLY_SQL = `
  SELECT seq, json_extract(payload, '$.text') AS text FROM events
  WHERE session_id = ? AND type = 'assistant_text' AND ${OWN}
    AND seq > coalesce((SELECT max(seq) FROM events WHERE session_id = ? AND type = 'forked'), 0)
  ORDER BY seq DESC LIMIT 1
`
const hex = (bytes: number) => randomBytes(bytes).toString('hex')
export const newProjectId = () => asProjectId(hex(4))
export const newWorkspaceId = () => asWorkspaceId(hex(4))
export const newSessionId = () => asSessionId(hex(2)) // short: sessions/starts.ts newId draws again on a clash
const one = <R, T>(r: R | null, f: (r: R) => T) => (r ? f(r) : null)
// Project without the trust fields, which settings computes from the project file.
export type ProjectRow = Omit<Project, 'trustMode' | 'trustColor' | 'origin' | 'approvedOrigin' | 'layout'>
const toProject = (r: ProjectDbRow): ProjectRow => ({
  id: r.id,
  path: r.path,
  name: r.name,
  git: !!r.git,
  createdAt: r.created_at,
  ...(r.rank !== null && { rank: r.rank }),
})
const toWorkspace = (r: WorkspaceCols & Partial<WorkspaceRow>): Workspace => ({
  id: r.id,
  projectId: r.project_id,
  name: r.name,
  ticket: r.ticket_key && r.ticket_tracker ? { key: r.ticket_key, tracker: r.ticket_tracker } : null,
  ...(r.label && { label: r.label }),
  repoPath: r.repo_path,
  dir: r.dir,
  mode: r.mode,
  ...(r.parent && { parent: r.parent }),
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
  ...(r.feed_off && { feedOff: true as const }),
  ...(r.rank != null && { rank: r.rank }),
})
