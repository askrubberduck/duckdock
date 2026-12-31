// The chats put away and what brings them back, by hostd's rule (hostd/away.ts).
import { Duration } from '../../lib/time.ts'
import { awayRefusal, backBy, HostError, type Session } from '../../protocol.ts'
import type { Deps, Handlers } from './index.ts'
import type { Core } from './sessions-core.ts'

const LOOK_MS = 1000

export function createAway(cx: Deps, c: Core) {
  const { hosts, emit } = cx
  const { find, row } = c
  const set = (host: string, s: Session, away?: Session['away'], back?: number) => {
    delete s.away
    delete s.back
    Object.assign(s, { ...(away && { away }), ...(back && { back }) })
    emit(row(host, s))
  }
  const checked = (host: string, s: Session) => {
    const until = s.away?.until
    if (typeof until !== 'object') return false
    const v = cx.call(host, 'pr.view', { project: until.project, number: until.pr })
    return (
      v.checks.some((x) => x.state === 'fail')
      || !v.checks.some((x) => x.state === 'pending')
      || Date.now() > s.away!.at + 1 * Duration.Day
    )
  }
  const look = (host: string, s: Session) => {
    if (!s.away) return
    if (s.workspace.archivedAt || s.archivedAt) return set(host, s)
    const by = backBy(s, Date.now()) ?? (checked(host, s) ? 'term' : undefined)
    if (by) set(host, s, undefined, by === 'term' ? Date.now() : undefined)
  }
  const timer: { unref?: () => void } = setInterval(() => {
    for (const h of hosts) for (const s of h.sessions) look(h.name, s)
  }, LOOK_MS)
  timer.unref?.() // none in a browser
  const api = {
    'session.away': (host, { sessions, away, back }) => {
      const at = Date.now(),
        ss = [...new Set(sessions)].map((id) => find(host, id).s)
      for (const s of ss) {
        const until = away?.until
        const why = away && awayRefusal(s, until, at)
        if (why) throw new HostError('refused', why)
        if (typeof until === 'object' && s.workspace.projectId !== until.project)
          throw new HostError('refused', `pull request #${until.pr} is of another project than chat ${s.title}`)
      }
      for (const s of ss)
        set(
          host,
          s,
          away ? { at, seq: s.lastSeq, ...(away.until !== undefined && { until: away.until }) } : undefined,
          !away && back ? at : undefined,
        )
      return {}
    },
  } satisfies Partial<Handlers>
  return {
    api,
    look,
    // The human wrote to it.
    back(host: string, id: string) {
      const { s } = find(host, id)
      if (s.away || s.back) set(host, s)
    },
  }
}
