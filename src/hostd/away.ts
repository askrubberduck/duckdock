// The chats that the human put away (session.away): kept on the chat's row, so hostd's restart keeps them, and brought
// back by the one rule (protocol/away.ts backBy) and by the end of a pull request's checks (prs/checks.ts).
import { Duration } from '../lib/time.ts'
import { limits } from '../node/limits.ts'
import { awayRefusal, type Away, backBy, HostError, type Params, type Session, type SessionId } from '../protocol.ts'
import type { Db } from './db.ts'
import { checksEnd, type ChecksWatch, type PrChecks } from './prs/checks.ts'
import type { Sessions } from './sessions/sessions.ts'

const CHECKS_MS = 1 * Duration.Day // the longest wait for checks: one that never ends hides the chat no longer

export function createAway(o: { db: Db; sessions: Sessions; checks: PrChecks }) {
  const { db, sessions } = o
  const watches = new Map<SessionId, ChecksWatch & { of: Away; next: number }>() // of: a new term starts a new watch

  function settle(s: Session) {
    const by = backBy(s, Date.now())
    if (!by) return false
    db.setAway(s.id, null, by === 'term' ? Date.now() : null)
    sessions.changed(s.id)
    return true
  }

  // True once the checks that the chat waits for are over.
  async function look(id: SessionId, a: Away) {
    if (typeof a.until !== 'object') return
    const now = Date.now(),
      was = watches.get(id)
    const w = was?.of.at === a.at ? was : { of: a, next: 0 }
    watches.set(id, w)
    if (now < w.next) return
    w.next = now + limits.alarmChecksMs
    const late = now >= a.at + CHECKS_MS,
      seen = await o.checks.read(a.until.project, [a.until.pr], a.at)
    if (!checksEnd(seen, w, late) && !late) return
    // put away again, brought back or removed while it read
    if (watches.get(id) !== w || db.get(id)?.away?.at !== a.at) return
    db.setAway(id, null, Date.now())
    sessions.changed(id)
  }

  return {
    // All or none: each chat is checked before the first one changes.
    put({ sessions: ids, away, back }: Params<'session.away'>) {
      const at = Date.now()
      const rows = [...new Set(ids)].map((id) => {
        const s = sessions.row(id),
          until = away?.until
        const why = away && awayRefusal(s, until, at)
        if (why) throw new HostError('refused', why)
        if (typeof until === 'object' && !sessions.partsOf(s.workspace).some((x) => x.w.projectId === until.project))
          throw new HostError('refused', `pull request #${until.pr} is of another project than chat ${s.title}`)
        return s
      })
      for (const s of rows) {
        db.setAway(
          s.id,
          away && { at, seq: s.lastSeq, ...(away.until !== undefined && { until: away.until }) },
          !away && back ? at : null,
        )
        sessions.changed(s.id)
      }
      return {}
    },
    // The human wrote to the chat: it is before them again.
    back(id: SessionId) {
      const s = db.get(id)
      if (!s?.away && !s?.back) return
      db.setAway(id, null)
      sessions.changed(id)
    },
    onSession: (s: Session) => void (s.away && settle(s)),
    tick() {
      const rows = db.aways(),
        there = new Set(rows.map(([id]) => id))
      for (const id of watches.keys()) if (!there.has(id)) watches.delete(id)
      for (const [id, a] of rows) {
        const s = sessions.row(id)
        // its workspace went to the archive: restored, it is there for the human to see
        if (s.workspace.archivedAt) (db.setAway(id, null), sessions.changed(id))
        else if (!settle(s))
          void look(id, a).catch((e: unknown) => console.error(`duckdock hostd: away chat ${id}: ${String(e)}`))
      }
    },
  }
}
