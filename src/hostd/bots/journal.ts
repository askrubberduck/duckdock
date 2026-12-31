// What the bots did by themselves, written by hostd and not by their agents: the human reads it in About, Journal.
import type { Database } from 'bun:sqlite'

import { Duration } from '../../lib/time.ts'
import type { HelperDeed, HelperId, ProjectId, SessionId } from '../../protocol.ts'
import { type Bind, table } from '../schema.ts'

const KEPT = 30 * Duration.Day
const SHOWN = 100
const TEXT = 300 // characters of what it wrote

export function createJournal(o: { db: Database; redact: (s: string) => string; redactStored: <T>(v: T) => T }) {
  const { db } = o
  table(
    db,
    'CREATE TABLE IF NOT EXISTS helper_did (id INTEGER PRIMARY KEY, helper TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, chat TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL)',
  )
  db.run('CREATE INDEX IF NOT EXISTS helper_did_helper ON helper_did(helper, id)')
  db.run(
    'CREATE TABLE IF NOT EXISTS helper_retried (project TEXT NOT NULL, key TEXT NOT NULL, run INTEGER NOT NULL, PRIMARY KEY (project, key, run))',
  )
  return {
    // A run of a factory's task that a bot sends back to work: true the first time, for all the bots together.
    once: (project: ProjectId, key: string, run: number) =>
      db.query('INSERT OR IGNORE INTO helper_retried (project, key, run) VALUES (?, ?, ?)').run(project, key, run)
        .changes > 0,
    // chat: none is a task of the factory
    did(helper: HelperId, kind: HelperDeed['kind'], chat: { id?: SessionId; title: string }, text: string) {
      const now = Date.now()
      db.query('DELETE FROM helper_did WHERE helper = ? AND ts < ?').run(helper, now - KEPT)
      db.query('INSERT INTO helper_did (helper, ts, kind, chat, title, text) VALUES (?, ?, ?, ?, ?, ?)').run(
        ...([
          helper,
          now,
          kind,
          chat.id ?? '',
          chat.title,
          o.redact(text.replace(/\s+/g, ' ').trim().slice(0, TEXT)),
        ] as const),
      )
    },
    list: (helper: HelperId): HelperDeed[] =>
      db
        .query<HelperDeed, Bind>(
          `SELECT id, ts, kind, chat, title, text FROM helper_did WHERE helper = ? ORDER BY id DESC LIMIT ${SHOWN}`,
        )
        .all(helper)
        .map(({ chat, ...x }) => o.redactStored({ ...x, ...(chat && { chat }) })),
  }
}
