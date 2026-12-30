// What a new bot could take on, told by what went on here in the last week: the human picks one, or writes their own.
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import type { HelperOffer, ItemKind, Project, Result } from '../../protocol.ts'
import type { Db } from '../db.ts'
import type { Bind } from '../schema.ts'
import type { Settings } from '../settings/settings.ts'

const LONG = 2 * Duration.Hour // a chat waited for the human
const LOOKED = 5 // projects, the last used first: each costs calls of the forge's CLI

export function createOffers(o: { db: Db; settings: Settings }) {
  const { db, settings } = o
  // The human's chats whose question or approval waited long, or waits so now.
  function waited(now: number) {
    const query = db.raw.query<{ n: number }, Bind>(`
      SELECT count(*) AS n FROM events q INDEXED BY events_type
      WHERE q.session_id = ?1 AND q.type IN ('question', 'approval_request') AND q.ts > ?2
        AND ?3 < coalesce((
          SELECT e.ts FROM events e
          WHERE e.session_id = q.session_id AND e.seq > q.seq
            AND e.type IN ('answered', 'approval_resolved', 'turn_end')
          ORDER BY e.seq LIMIT 1
        ), ?4) - q.ts
    `)
    return db
      .list()
      .filter((s) => s.kind === 'chat' && !s.helper && !s.parent && (s.activeAt ?? 0) > now - Duration.Week)
      .filter((s) => query.get(s.id, now - Duration.Week, LONG, now)!.n > 0).length
  }
  async function counted(p: Pick<Project, 'id' | 'name' | 'path'>, now: number): Promise<HelperOffer[]> {
    const { f, cx } = settings.forge(p.id, p.path, settings.hostEnv().env, true)
    const count = async (kind: ItemKind) =>
      f.recent(cx, kind).then(
        (xs) =>
          kind === 'pr'
            ? xs.filter((x) => x.open && x.pr?.failed).length
            : xs.filter((x) => x.open && x.at > now - Duration.Week).length,
        () => 0, // no login, no such forge: nothing to offer there
      )
    const [checks, issues] = await Promise.all([count('pr'), count('issue')])
    return [
      { kind: 'checks', n: checks, project: p.name },
      { kind: 'issues', n: issues, project: p.name },
    ]
  }
  return async (): Promise<Result<'helper.offers'>> => {
    const now = Date.now(),
      used = new Map<string, number>()
    for (const s of db.list()) {
      const id = s.workspace.projectId
      used.set(id, Math.max(used.get(id) ?? 0, s.activeAt ?? s.createdAt))
    }
    const near = db
      .projects()
      .filter((p) => !settings.isAuto(p) && settings.approvedOrigin(p))
      .toSorted((a, b) => (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0))
      .slice(0, LOOKED)
    const found: HelperOffer[] = []
    // what a slow forge did not tell in time is left out
    await Promise.race([
      Promise.all(
        near.map((p) =>
          counted(p, now).then(
            (xs) => found.push(...xs),
            () => {},
          ),
        ),
      ),
      Bun.sleep(limits.botOffersMs),
    ])
    const most = (kind: 'checks' | 'issues') =>
      found
        .filter((x) => x.kind === kind && x.n > 0)
        .toSorted((a, b) => b.n - a.n)
        .slice(0, 1)
    const n = waited(now)
    return { offers: [...(n ? [{ kind: 'chats' as const, n }] : []), ...most('checks'), ...most('issues')] }
  }
}
