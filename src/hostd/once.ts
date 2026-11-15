// A ONCE method's run by its rid (protocol.ts): a call with a rid it has seen gets that run's answer, not a second
// run. A run under way is joined; a finished one's result is in the once table for ONCE_MS, so a rid survives a
// restart. A failed run is not kept: the same rid runs again.
import type { Database } from 'bun:sqlite'

import { ONCE_MS } from '../protocol.ts'
import { table } from './schema.ts'

export function createOnce(db: Database, now = Date.now) {
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS once (
      rid TEXT PRIMARY KEY,
      method TEXT NOT NULL,
      result TEXT,
      at INTEGER NOT NULL
    )
  `,
  )
  const running = new Map<string, Promise<unknown>>()
  const keep = (rid: string, method: string, r: unknown) => {
    db.query('DELETE FROM once WHERE at < ?').run(now() - ONCE_MS)
    db.query('INSERT OR REPLACE INTO once VALUES (?, ?, ?, ?)').run(rid, method, JSON.stringify(r) ?? null, now())
  }
  // A sync result stays sync: it goes out before any notification can overtake it (server.ts handle).
  return (method: string, rid: string, run: () => unknown): unknown => {
    const on = running.get(rid)
    if (on) return on
    const row = db
      .query<{ method: string; result: string | null }, [string, number]>(
        'SELECT method, result FROM once WHERE rid = ? AND at >= ?',
      )
      .get(rid, now() - ONCE_MS)
    if (row) {
      if (row.method !== method) throw new Error(`rid ${rid} was a ${row.method}`)
      return row.result === null ? undefined : JSON.parse(row.result)
    }
    const r = run()
    if (!(r instanceof Promise)) return (keep(rid, method, r), r)
    const p = r.then((v) => (keep(rid, method, v), v))
    running.set(rid, p)
    void p.finally(() => running.delete(rid)).catch(() => {})
    return p
  }
}
