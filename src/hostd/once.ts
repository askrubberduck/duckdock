// A ONCE method's run by its rid (protocol.ts): a call with a rid it has seen gets that run's answer, not a second
// run. A run under way is joined. Its row: running while its effect may be under way, done with its result once it
// ended (written in the same transaction as a sync run's own writes), unknown when a hostd restart cut it while
// running, or it ended with kind unknown (no answer came: it may have run). A retry of an unknown one gets kind unknown
// and runs nothing, unless a late answer made it done (done()); an unknown row is kept for good. A done row's result
// goes after ONCE_MS: its retry gets kind done and runs nothing. The done row goes whole keep() ms after its end (the
// host's retentionDays, Infinity: kept for good): a retry after that runs again. A failed run's row goes: the same rid
// runs again.
import type { Database } from 'bun:sqlite'

import { Duration } from '../lib/time.ts'
import { HostError, isKind, ONCE_MS } from '../protocol.ts'
import { table } from './schema.ts'

export const PRUNE_MS = Duration.Hour
export type Once = ReturnType<typeof createOnce>
export function createOnce(db: Database, now = Date.now, keep = () => Infinity) {
  table(
    db,
    `
    CREATE TABLE IF NOT EXISTS once (
      rid TEXT PRIMARY KEY,
      method TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'done',
      result TEXT,
      at INTEGER NOT NULL
    )
  `,
  )
  db.query("UPDATE once SET state = 'unknown' WHERE state = 'running'").run() // cut by the restart: it may have run
  const running = new Map<string, Promise<unknown>>()
  // The results past ONCE_MS cleared and the done rows past keep() deleted: at the start, at each call before its rid is looked up, and every PRUNE_MS
  // (server/server.ts) on an idle host. ponytail: a scan of the table a call; an index on at if it grows past what one scan
  // takes.
  const prune = () => {
    db.query("UPDATE once SET result = NULL WHERE state = 'done' AND result IS NOT NULL AND at < ?").run(
      now() - ONCE_MS,
    )
    const k = keep()
    if (k < Infinity) db.query("DELETE FROM once WHERE state = 'done' AND at < ?").run(now() - k)
  }
  prune()
  const put = (rid: string, method: string, state: 'running' | 'done', r?: unknown) =>
    db
      .query('INSERT OR REPLACE INTO once (rid, method, state, result, at) VALUES (?, ?, ?, ?, ?)')
      .run(rid, method, state, state === 'done' ? JSON.stringify({ r }) : null, now())
  // A run's end, written where its effect is: inside that effect's transaction (session.send's user event), or a late
  // answer to one that ended unknown.
  const done = (rid: string, r: unknown) =>
    void db
      .query("UPDATE once SET state = 'done', result = ?, at = ? WHERE rid = ?")
      .run(JSON.stringify({ r }), now(), rid)
  // A sync result stays sync: it goes out before any notification can overtake it (server/server.ts handle).
  const run = (method: string, rid: string, fn: () => unknown): unknown => {
    prune()
    const row = db
      .query<{ method: string; state: string; result: string | null; at: number }, [string]>(
        'SELECT method, state, result, at FROM once WHERE rid = ?',
      )
      .get(rid)
    if (row && row.method !== method) throw new Error(`rid ${rid} was a ${row.method}`)
    const on = running.get(rid)
    if (on) return on
    if (row) {
      if (row.state !== 'done')
        throw new HostError(
          'unknown',
          `${method} ${rid} was cut before its end: it may have run, so it is not run again`,
        )
      if (row.result === null)
        throw new HostError('done', `${method} ${rid} ran over ${ONCE_MS / Duration.Day} days ago: its result is gone`)
      return (JSON.parse(row.result) as { r: unknown }).r
    }
    // The run's sync part and its row in one transaction: a sync run's writes and its done, or an async one's running.
    // A throw, or a promise rejected already (bun:sqlite's rule), rolls it all back: nothing kept, the rid runs again.
    const r = db.transaction(() => {
      const r = fn()
      put(rid, method, r instanceof Promise ? 'running' : 'done', r)
      return r
    })()
    if (!(r instanceof Promise)) return r
    const p = r.then(
      (v) => (done(rid, v), v),
      (e: unknown) => {
        // One done already (session.send's, at its user event) stays done: its effect is in.
        if (isKind(e, 'unknown'))
          db.query("UPDATE once SET state = 'unknown' WHERE rid = ? AND state = 'running'").run(rid)
        else db.query("DELETE FROM once WHERE rid = ? AND state = 'running'").run(rid)
        throw e
      },
    )
    running.set(rid, p)
    void p.finally(() => running.delete(rid)).catch(() => {})
    return p
  }
  return Object.assign(run, { done, prune })
}
