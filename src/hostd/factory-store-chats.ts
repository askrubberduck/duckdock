import type { SQLQueryBindings } from 'bun:sqlite'

import { isOffLine, type AgentKind, type ProjectId, type SessionId } from '../protocol.ts'
import { type ChatRole, type ChatRow, inPlaces, placeSql, type Run, type StoreCtx } from './factory-store-rows.ts'
import type { Bind } from './schema.ts'

// A run's binding as its list shows it. own: its chat's agent, null once the chat is gone.
export type ShownChat = ChatRow & { own: AgentKind | null }
// A binding's columns that a write sets (putChat); the key's are the binding's own.
export type ChatPatch = Partial<Pick<ChatRow, 'session' | 'agent' | 'fallback' | 'sent' | 'turns' | 'judged'>>

// factory_chats: each chat of a run in one role (factory-bindings.ts), one row a binding.
export function chatStore({ raw }: StoreCtx) {
  return {
    chatOf: (r: Run, role: ChatRole, seat: number) =>
      raw
        .query<ChatRow, Bind>(
          'SELECT * FROM factory_chats WHERE project = ? AND key = ? AND run = ? AND role = ? AND seat = ?',
        )
        .get(r.project, r.key, r.run, role, seat),
    chatsOf: (r: Run) =>
      raw
        .query<ShownChat, Bind>(`
          SELECT c.*, s.agent AS own FROM factory_chats c
          LEFT JOIN sessions s ON s.id = c.session
          WHERE c.project = ? AND c.key = ? AND c.run = ?
          ORDER BY c.rowid
        `)
        .all(r.project, r.key, r.run),
    // The bindings of each item's run now, of one project or all (a list's views).
    chatsIn: (project?: ProjectId) =>
      raw
        .query<ShownChat, Bind>(`
          SELECT c.*, s.agent AS own FROM factory_chats c
          JOIN factory_items i ON i.project = c.project AND i.key = c.key AND i.run = c.run
          LEFT JOIN sessions s ON s.id = c.session
          WHERE ?1 IS NULL OR c.project = ?1
          ORDER BY c.rowid
        `)
        .all(project ?? null),
    // The bindings of a chat, the newest run's first.
    chatsOn: (id: SessionId) =>
      raw.query<ChatRow, Bind>('SELECT * FROM factory_chats WHERE session = ? ORDER BY run DESC').all(id),
    // A binding made, or its columns f set.
    putChat: (r: Run, role: ChatRole, seat: number, f: ChatPatch) => {
      const ks = Object.keys(f)
      raw
        .query(`
          INSERT INTO factory_chats (project, key, run, role, seat, created_at${ks.map((k) => `, ${k}`).join('')})
          VALUES (?, ?, ?, ?, ?, ?${ks.map(() => ', ?').join('')})
          ON CONFLICT (project, key, run, role, seat) DO UPDATE SET ${ks.map((k) => `${k} = excluded.${k}`).join(', ') || 'seat = seat'}
        `)
        .run(r.project, r.key, r.run, role, seat, Date.now(), ...(Object.values(f) as SQLQueryBindings[]))
    },
    // Each seat's binding of a role (a reviewer's) with its columns f set.
    setChats: (r: Run, role: ChatRole, f: ChatPatch) => {
      const ks = Object.keys(f)
      if (!ks.length) return
      raw
        .query(`
          UPDATE factory_chats
          SET ${ks.map((k) => `${k} = ?`).join(', ')}
          WHERE project = ? AND key = ? AND run = ? AND role = ?
        `)
        .run(...(Object.values(f) as SQLQueryBindings[]), r.project, r.key, r.run, role)
    },
    // A removed chat let go of by each binding.
    unbind: (id: SessionId) =>
      raw.query('UPDATE factory_chats SET session = NULL, agent = NULL, fallback = NULL WHERE session = ?').run(id),
    // A chat the line still needs: a run not off the line binds it, or it is a product chat. A prune keeps its
    // events (server.ts pruneChats).
    namesChat: (id: SessionId) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_chats c
          JOIN factory_items i ON i.project = c.project AND i.key = c.key AND i.run = c.run
          WHERE c.session = ?1 AND ${placeSql('i.')} NOT IN (${inPlaces(isOffLine)})
          UNION ALL SELECT 1 FROM factory_product WHERE session = ?1
        `)
        .get(id),
  }
}

// The chat columns of factory_items and factory_runs before factory_chats (before 0.11.0): each copied to its binding,
// then dropped. A builder's judged: its chat's last turn_end that a message answered (a retry, a reply); a turn after it,
// unanswered or cut by the restart, is the tick's to judge, once. Other roles count their answers instead (0).
const ANSWERED = `coalesce((
  SELECT max(e.seq) FROM events e
  WHERE e.session_id = x.session AND e.type = 'turn_end'
    AND e.seq < (SELECT max(u.seq) FROM events u WHERE u.session_id = x.session AND u.type = 'user')
), 0)`
// A role chat's counts: the open question's role, or the role that accepts a delivered document.
const OPEN_ROLE = `(json_extract(i.asking, '$.to') = j.key
  OR i.acceptor IN ('role:' || j.key, 'role+report:' || j.key))`
const CHATS_OF_ITEMS = `
  SELECT project, key, run, 'builder' AS role, 0 AS seat, session, NULL AS agent, NULL AS fallback, 0 AS sent,
    0 AS turns, updated_at AS ts
  FROM factory_items WHERE session IS NOT NULL
  UNION ALL
  SELECT project, key, run, 'reviewer', seat, reviewer, reviewer_agent, reviewer_fallback, review_sent, review_turns,
    updated_at
  FROM factory_items WHERE state != 'planning' AND (reviewer IS NOT NULL OR review_sent > 0)
  UNION ALL
  SELECT project, key, run, 'planner', 0, planner, NULL, NULL,
    CASE state WHEN 'planning' THEN review_sent ELSE 0 END, CASE state WHEN 'planning' THEN review_turns ELSE 0 END,
    updated_at
  FROM factory_items WHERE planner IS NOT NULL OR (state = 'planning' AND review_sent > 0)
  UNION ALL
  SELECT i.project, i.key, i.run, 'role:' || j.key, 0, j.value, NULL, NULL,
    CASE WHEN ${OPEN_ROLE} THEN i.role_sent ELSE 0 END, CASE WHEN ${OPEN_ROLE} THEN i.role_turns ELSE 0 END,
    i.updated_at
  FROM factory_items i, json_each(i.roles) j WHERE i.roles IS NOT NULL
  UNION ALL
  SELECT project, key, run, 'builder', 0, session, NULL, NULL, 0, 0, ts FROM factory_runs WHERE session IS NOT NULL
  UNION ALL
  SELECT project, key, run, 'reviewer', 0, reviewer, NULL, NULL, 0, 0, ts FROM factory_runs WHERE reviewer IS NOT NULL
  UNION ALL
  SELECT project, key, run, 'planner', 0, planner, NULL, NULL, 0, 0, ts FROM factory_runs WHERE planner IS NOT NULL
  UNION ALL
  SELECT r.project, r.key, r.run, 'role:' || j.key, 0, j.value, NULL, NULL, 0, 0, r.ts
  FROM factory_runs r, json_each(r.roles) j WHERE r.roles IS NOT NULL`
// Each column with its type: one a DB of 0.10.0 lacks (planner) is added first, so the one copy reads every column.
const OLD_CHAT_COLUMNS = {
  factory_items: {
    session: 'TEXT',
    reviewer: 'TEXT',
    reviewer_agent: 'TEXT',
    reviewer_fallback: 'TEXT',
    review_sent: 'INTEGER NOT NULL DEFAULT 0',
    review_turns: 'INTEGER NOT NULL DEFAULT 0',
    roles: 'TEXT',
    role_sent: 'INTEGER NOT NULL DEFAULT 0',
    role_turns: 'INTEGER NOT NULL DEFAULT 0',
    planner: 'TEXT',
  },
  factory_runs: { session: 'TEXT', reviewer: 'TEXT', roles: 'TEXT', planner: 'TEXT' },
}
export function chatsFromColumns(raw: StoreCtx['raw']) {
  const colsOf = (t: string) =>
    new Set(
      raw
        .query<{ name: string }, Bind>('SELECT name FROM pragma_table_info(?)')
        .all(t)
        .map((c) => c.name),
    )
  if (!colsOf('factory_items').has('session')) return
  raw.transaction(() => {
    for (const [t, cols] of Object.entries(OLD_CHAT_COLUMNS)) {
      const has = colsOf(t)
      for (const [c, type] of Object.entries(cols)) if (!has.has(c)) raw.run(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`)
    }
    raw.run(`
      INSERT OR IGNORE INTO factory_chats (
        project, key, run, role, seat, session, agent, fallback, sent, turns, judged, created_at
      )
      SELECT project, key, run, role, seat, session, agent, fallback, sent, turns,
        CASE role WHEN 'builder' THEN ${ANSWERED} ELSE 0 END, ts
      FROM (${CHATS_OF_ITEMS}) x
    `)
    for (const [t, cols] of Object.entries(OLD_CHAT_COLUMNS))
      for (const c of Object.keys(cols)) raw.run(`ALTER TABLE ${t} DROP COLUMN ${c}`)
  })()
}
