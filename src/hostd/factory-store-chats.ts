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
          WHERE (?1 IS NULL OR c.project = ?1)
          ORDER BY c.rowid
        `)
        .all(project ?? null),
    // The bindings of a chat, the newest run's first.
    chatsOn: (id: SessionId) =>
      raw.query<ChatRow, Bind>(`SELECT * FROM factory_chats WHERE session = ? ORDER BY run DESC`).all(id),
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
    // A chat the line still needs: a run not off the line binds it. A prune keeps its events (server.ts
    // pruneChats).
    namesChat: (id: SessionId) =>
      !!raw
        .query(`
          SELECT 1 FROM factory_chats c
          JOIN factory_items i ON i.project = c.project AND i.key = c.key AND i.run = c.run
          WHERE c.session = ?1 AND ${placeSql('i.')} NOT IN (${inPlaces(isOffLine)})
        `)
        .get(id),
  }
}
