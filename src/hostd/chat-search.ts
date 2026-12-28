import type { Database } from 'bun:sqlite'

import {
  SEARCH_BEST,
  SEARCH_PAGE,
  searchWords,
  type MessageHit,
  type Params,
  type SessionEvent,
  type SessionId,
} from '../protocol.ts'
import type { Bind } from './schema.ts'

type HitRow = { session: SessionId; seq: number; ts: number; type: SessionEvent['type']; snippet: string }

// An event of the chat's own agent, not of a sub-agent under one of its calls (AgentEvent parent).
export const OWN = "json_extract(payload, '$.parent') IS NULL"
// The chats' messages searched (session.search): the human's own words and the agent's main-thread replies. A relaying
// user event carries another chat's framed text, a subagent's text is its own work: neither is the chat's message.
const SEARCHED = `type IN ('user', 'assistant_text') AND json_extract(payload, '$.relay') IS NULL AND ${OWN}`
// A message a later rewound event put away (protocol/session.ts liveEvents): never a hit. Without stats (no ANALYZE) the
// planner walks the chat's (session_id, seq) range instead: 30 to 100 times slower.
const LIVE = `
  NOT EXISTS (
    SELECT 1 FROM events r INDEXED BY events_type
    WHERE r.session_id = e.session_id AND r.type = 'rewound' AND r.seq > e.seq AND json_extract(r.payload, '$.to') < e.seq
  )
`

// chat_search: an FTS5 row a searched event, its rowid the event's (events has no INTEGER PRIMARY KEY, and nothing
// vacuums state.db, so the rowid stays). No stemmer: porter stems a prefix too, so "deploy"* missed "deployment".
// Triggers keep it as events come and go; made on a DB that had events, it
// indexes them once.
export function chatSearchTables(db: Database) {
  const had = db.query("SELECT 1 FROM sqlite_master WHERE name = 'chat_search'").get()
  db.run("CREATE VIRTUAL TABLE IF NOT EXISTS chat_search USING fts5(text, tokenize = 'unicode61')")
  db.run(`
    CREATE TRIGGER IF NOT EXISTS chat_search_add AFTER INSERT ON events
    WHEN ${SEARCHED.replace(/\b(type|payload)\b/g, 'new.$1')}
    BEGIN
      INSERT INTO chat_search (rowid, text) VALUES (new.rowid, json_extract(new.payload, '$.text'));
    END
  `)
  db.run(`
    CREATE TRIGGER IF NOT EXISTS chat_search_drop AFTER DELETE ON events
    BEGIN
      DELETE FROM chat_search WHERE rowid = old.rowid;
    END
  `)
  if (!had)
    db.run(
      `INSERT INTO chat_search (rowid, text) SELECT rowid, json_extract(payload, '$.text') FROM events WHERE ${SEARCHED}`,
    )
}

// The typed words, each quoted (FTS5's own syntax never reaches it), all of them needed, the last a prefix too (a word
// still being typed). null: no word.
function matchOf(q: string) {
  const ws = searchWords(q)
  if (!ws) return null
  return ws.map((w, i) => (i === ws.length - 1 ? `("${w}" OR "${w}"*)` : `"${w}"`)).join(' AND ')
}

// snippet: the hit's whole text; the handler redacts it, then snippetOf.
// among: these chats alone.
export function searchChats(
  db: Database,
  p: Params<'session.search'>,
  among?: SessionId[],
): { hits: MessageHit[]; total: number } {
  const match = matchOf(p.q)
  if (!match) return { hits: [], total: 0 }
  const bound = [match, ...(among ? [JSON.stringify(among)] : [])]
  const from = `
    FROM chat_search
    JOIN events e ON e.rowid = chat_search.rowid
    WHERE chat_search MATCH ?${among ? ' AND e.session_id IN (SELECT value FROM json_each(?))' : ''} AND ${LIVE}
  `
  const { n } = db.query<{ n: number }, Bind>(`SELECT count(*) AS n ${from}`).get(...bound)!
  const after = p.mode === 'recent' && p.after
  const rows = db
    .query<HitRow, Bind>(`
      SELECT e.session_id AS session, e.seq, e.ts, e.type, json_extract(e.payload, '$.text') AS snippet
      ${from}${after ? ' AND (e.ts, e.session_id, e.seq) < (?, ?, ?)' : ''}
      ORDER BY ${p.mode === 'best' ? 'bm25(chat_search)' : 'e.ts DESC, e.session_id DESC, e.seq DESC'}
      LIMIT ?
    `)
    .all(
      ...bound,
      ...(after ? [after.ts, after.session, after.seq] : []),
      p.mode === 'best' ? SEARCH_BEST : SEARCH_PAGE,
    )
  return {
    hits: rows.map((r) => ({
      session: r.session,
      seq: r.seq,
      ts: r.ts,
      role: r.type === 'user' ? 'user' : 'agent',
      snippet: r.snippet,
    })),
    total: n,
  }
}
