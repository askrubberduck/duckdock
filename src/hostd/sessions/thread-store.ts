import type { Database } from 'bun:sqlite'
import { randomUUID } from 'node:crypto'

import type { ArtifactThread, ScreenPin, SessionId, ThreadNote, WorkspaceId } from '../../protocol.ts'
import { asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { table } from '../schema.ts'

type ThreadRow = {
  id: string
  ws: string
  path: string
  quote: string
  pin: string
  shot: string
  chats: string
  session: string
  state: string
  at: number
  notes: string
}
const thread = (r: ThreadRow): ArtifactThread => ({
  id: r.id,
  ws: asWorkspaceId(r.ws),
  path: r.path,
  ...(r.quote && { quote: r.quote }),
  ...(r.pin && { pin: JSON.parse(r.pin) as ScreenPin }),
  ...(r.shot && { shot: r.shot }),
  session: asSessionId(r.session),
  ...(r.chats && { chats: JSON.parse(r.chats) as SessionId[] }),
  state: r.state === 'resolved' ? 'resolved' : 'open',
  at: r.at,
  notes: JSON.parse(r.notes) as ThreadNote[],
})

// The comment threads on a workspace's files (artifacts.html step 5): a quote (empty: the whole file), its chat, its
// notes in order.
export function createThreadStore(raw: Database) {
  table(
    raw,
    `
    CREATE TABLE IF NOT EXISTS artifact_threads (
      id TEXT PRIMARY KEY,
      ws TEXT NOT NULL,
      path TEXT NOT NULL,
      quote TEXT NOT NULL DEFAULT '',
      pin TEXT NOT NULL DEFAULT '',
      shot TEXT NOT NULL DEFAULT '',
      chats TEXT NOT NULL DEFAULT '',
      session TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',
      at INTEGER NOT NULL,
      notes TEXT NOT NULL DEFAULT '[]'
    )
  `,
  )
  const get = (id: string) => {
    const r = raw.query<ThreadRow, [string]>('SELECT * FROM artifact_threads WHERE id = ?').get(id)
    return r ? thread(r) : null
  }
  return {
    get,
    // A workspace's, oldest first; path: that file's alone.
    list: (ws: WorkspaceId, path?: string) =>
      (path === undefined
        ? raw.query<ThreadRow, [string]>('SELECT * FROM artifact_threads WHERE ws = ? ORDER BY at').all(ws)
        : raw
            .query<ThreadRow, [string, string]>('SELECT * FROM artifact_threads WHERE ws = ? AND path = ? ORDER BY at')
            .all(ws, path)
      ).map(thread),
    // The open ones of a chat, its own and those it was called into, oldest first.
    openOf: (session: SessionId) =>
      raw
        .query<ThreadRow, [string, string]>(
          `SELECT * FROM artifact_threads WHERE state = 'open' AND (session = ?
           OR (chats != '' AND EXISTS (SELECT 1 FROM json_each(chats) WHERE value = ?))) ORDER BY at`,
        )
        .all(session, session)
        .map(thread),
    // These are in it from now on.
    call(t: ArtifactThread, ids: SessionId[]) {
      const chats = [...new Set([...(t.chats ?? []), ...ids])].filter((id) => id !== t.session)
      if (chats.length) raw.run('UPDATE artifact_threads SET chats = ? WHERE id = ?', [JSON.stringify(chats), t.id])
    },
    newId: () => randomUUID().slice(0, 8), // the id a new thread's message names before it is stored
    open(t: Pick<ArtifactThread, 'id' | 'ws' | 'path' | 'session' | 'quote' | 'pin' | 'shot'>, note: ThreadNote) {
      const { id, ws, path, session, quote = '', pin, shot = '' } = t
      raw.run(
        'INSERT INTO artifact_threads (id, ws, path, quote, pin, shot, session, at, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, ws, path, quote, pin ? JSON.stringify(pin) : '', shot, session, note.at, JSON.stringify([note])],
      )
      return get(id)!
    },
    // A note added; state: set with it (a reply that resolves, a human's note that opens it again).
    note(t: ArtifactThread, note: ThreadNote | null, state: ArtifactThread['state']) {
      raw.run('UPDATE artifact_threads SET notes = ?, state = ? WHERE id = ?', [
        JSON.stringify(note ? [...t.notes, note] : t.notes),
        state,
        t.id,
      ])
      return get(t.id)!
    },
  }
}
