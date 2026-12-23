// What the host drops as it ages: at the start and every PRUNE_MS (server.ts). One run at a time, chained; stop ends one
// at its next step and waits for that before the DB closes.
import { type Session, type SessionId, settled } from '../protocol.ts'
import type { openDb } from './db.ts'
import type { Once } from './once.ts'
import type { Sessions } from './sessions.ts'

// An idle chat whose events a prune may drop: settled, no background task running (bg: Session.bg, held in memory),
// no message waiting or undelivered (Session.pending: a hold start's too) or queued, and none the factory line needs (named).
export const prunable = (
  s: Pick<Session, 'status' | 'pending'>,
  { bg, named, queued = false }: { bg: number; named: boolean; queued?: boolean },
) => settled(s.status) && !s.pending && !queued && !bg && !named

export function createPrune({
  db,
  sessions,
  once,
  keepMs,
  named,
}: {
  db: ReturnType<typeof openDb>
  sessions: Pick<Sessions, 'bgOf' | 'dropFiles'>
  once: Pick<Once, 'prune'>
  keepMs: () => number // retentionDays, read at each run; Infinity: kept for good
  named: (id: SessionId) => boolean // the factory line needs the chat
}) {
  let running = Promise.resolve()
  let stopped = false

  // An idle chat's events past retentionDays, and its images and attached files: only a prunable one. One chat a step,
  // yielding between, so a big DB never blocks the loop.
  async function chats() {
    const k = keepMs()
    if (k === Infinity) return
    const before = Date.now() - k
    for (const id of db.idleChats(before)) {
      if (stopped) break
      const s = db.get(id)
      if (
        s
        && prunable(s, { bg: sessions.bgOf(id), named: named(id), queued: db.queued(id).length > 0 })
        && db.dropEvents(id, before)
      )
        sessions.dropFiles(s)
      await Bun.sleep(0)
    }
  }

  return {
    run() {
      once.prune()
      running = running.then(chats).catch((e: Error) => console.error(`duckdock hostd: prune: ${e.message}`))
    },
    stop() {
      stopped = true
      return running
    },
  }
}
