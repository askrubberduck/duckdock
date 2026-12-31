// What the host drops as it ages: at the start and every PRUNE_MS (server/server.ts). One run at a time, chained; stop ends one
// at its next step and waits for that before the DB closes.
import { Duration } from '../../lib/time.ts'
import { isKind, type Session, type SessionId, settled, type WorkspaceId } from '../../protocol.ts'
import type { openDb } from '../db.ts'
import type { Once } from '../once.ts'
import type { Sessions } from '../sessions/sessions.ts'

// An idle chat whose events a prune may drop: settled, no background task running (bg: Session.bg, held in memory),
// no message waiting or undelivered (Session.pending: a hold start's too) or queued, and none the factory line needs (named).
export const prunable = (
  s: Pick<Session, 'status' | 'pending'>,
  { goes, named, queued = false }: { goes: boolean; named: boolean; queued?: boolean },
) => settled(s.status) && !s.pending && !queued && !goes && !named

export function createPrune({
  db,
  sessions,
  once,
  keepMs,
  archivedDays,
  named,
}: {
  db: ReturnType<typeof openDb>
  sessions: Pick<Sessions, 'onGoing' | 'dropFiles' | 'workspaceExpire'>
  once: Pick<Once, 'prune'>
  keepMs: () => number // retentionDays, read at each run; Infinity: kept for good
  archivedDays: () => number | undefined // read at each run; undefined: kept for good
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
        && prunable(s, { goes: sessions.onGoing(id), named: named(id), queued: db.queued(id).length > 0 })
        && db.dropEvents(id, before)
      )
        sessions.dropFiles(s)
      await Bun.sleep(0)
    }
  }

  // A workspace archived longer ago than archivedDays: removed as workspace.remove does, its chats, its checkpoints and
  // the branch duckdock made with it, merged or not (the human, 2026-12-23). One whose chat the factory line needs or has
  // a subchat in another workspace (it would go with its parent), or with an open terminal (busy), waits for a later run.
  const needed = (id: WorkspaceId) =>
    db.inWorkspace(id).some((s) => named(s.id) || db.subchats(s.id).some((c) => c.workspace.id !== id))
  async function workspaces() {
    const days = archivedDays()
    if (days === undefined) return
    const before = Date.now() - days * Duration.Day
    for (const w of db.workspaces()) {
      if (stopped) break
      if (w.parent || !w.archivedAt || w.archivedAt >= before || needed(w.id)) continue // a task takes its worktrees
      await sessions.workspaceExpire(w.id, before).catch((e: Error) => {
        if (!isKind(e, 'busy')) console.error(`duckdock hostd: prune of workspace ${w.name}: ${e.message}`)
      })
    }
  }

  const failed = (e: Error) => console.error(`duckdock hostd: prune: ${e.message}`)
  return {
    run() {
      once.prune()
      running = running.then(chats).catch(failed).then(workspaces).catch(failed)
    },
    stop() {
      stopped = true
      return running
    },
  }
}
