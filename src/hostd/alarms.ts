// What wakes a chat after its turn (the agent's wake_me, session.wake): the checks of its pull requests ended, or a time
// came. One for each chat, in the DB, so hostd's restart keeps it. It goes in the transaction that stores its message.
import { errorHead } from '../lib/redact.ts'
import { Duration } from '../lib/time.ts'
import { limits } from '../node/limits.ts'
import {
  type Alarm,
  ALARM_CHECKS_MIN,
  HostError,
  type Params,
  type ProjectId,
  type Result,
  type SessionId,
  settled,
} from '../protocol.ts'
import type { Db } from './db.ts'
import { checksEnd, type ChecksEnd, type ChecksWatch, linesOf, type PrChecks } from './prs/checks.ts'
import type { Sessions } from './sessions/sessions.ts'

// since: when it was set, its own mark too. project: that of prs.
export type AlarmRow = Alarm & { since: number; project?: ProjectId; note?: string }

const ENDS: Record<ChecksEnd, string> = {
  failed: 'a check failed or did not run.',
  conflict: 'a pull request conflicts with its base.',
  idle: 'the checks do not start.',
  over: 'no pull request that you wait for is open any more.',
  ended: 'the checks ended.',
}

export function createAlarms(o: {
  db: Db
  sessions: Sessions
  checks: PrChecks
  changed: (id: SessionId) => void
  redact: (s: string, ...extra: Record<string, string>[]) => string
  held: boolean // hostd starts no chat by itself this time
}) {
  const { db, sessions } = o
  if (o.held) for (const [id] of db.alarms()) db.setAlarm(id, null)
  // The wait of a chat as this hostd looks at it; a new wait gets a new one. next: no look at its PRs before; ended: the
  // last look found all checks ended.
  type Watch = ChecksWatch & { next: number; looking?: boolean }
  const watches = new Map<SessionId, Watch>()

  // The project that PR numbers of the chat are of.
  function projectOf(id: SessionId, repo?: string) {
    const parts = sessions.partsOf(db.get(id)!.workspace),
      names = parts.map((x) => x.at.replace(/\/$/, ''))
    const part =
      parts.length === 1 && repo === undefined ? parts[0] : parts[names.indexOf(repo?.replace(/\/$/, '') ?? '')]
    if (!part) throw new HostError('refused', `repo must be one of ${names.filter(Boolean).join(', ') || 'none here'}`)
    return part.w.projectId
  }

  async function set(p: Params<'session.wake'>): Promise<Result<'session.wake'>> {
    const id = sessions.chatCaller(p.token)
    if (!p.prs && p.minutes === undefined) {
      if (db.alarm(id)) (db.setAlarm(id, null), o.changed(id))
      return { now: [] }
    }
    const prs = p.prs && [...new Set(p.prs)],
      project = prs && projectOf(id, p.repo),
      since = Date.now(),
      at = since + (p.minutes ?? ALARM_CHECKS_MIN) * Duration.Minute
    // Stored before the read: a Stop, an archive or a later call meanwhile ends this one, and the read brings it not back.
    db.setAlarm(id, {
      since,
      at,
      ...(prs && { prs, project }),
      ...(p.note && { note: o.redact(p.note, sessions.liveSecrets(id) ?? {}) }),
    })
    watches.set(id, { next: since + limits.alarmChecksMs }) // the checks of a commit just pushed may not be there yet
    const seen = prs && project ? await o.checks.read(project, prs, since) : []
    if (db.alarm(id)?.since !== since) throw new HostError('stale', 'this wait was ended meanwhile')
    const bad = seen.filter((x) => x.is === 'unread'), // it would only end by the time
      over = !!prs && seen.every((x) => x.is === 'over')
    if (bad.length || over) db.setAlarm(id, null)
    o.changed(id)
    if (bad.length) throw new HostError('refused', ['no wait is set.', ...linesOf(bad)].join('\n'))
    return { ...(!over && { alarm: { at, ...(prs && { prs }) } }), now: linesOf(seen) }
  }

  async function look(id: SessionId, row: AlarmRow, w: Watch) {
    const now = Date.now()
    const ready = () => {
      const x = db.get(id)
      return !!x && settled(x.status) && sessions.free(id) && !db.queued(id).length && db.alarm(id)?.since === row.since
    }
    const late = now >= row.at
    if (!ready() || now < w.next || (!late && !row.prs)) return
    w.next = now + limits.alarmChecksMs
    const seen = row.prs ? await o.checks.read(row.project!, row.prs, row.since) : []
    const end = checksEnd(seen, w, late)
    const why = end
      ? ENDS[end]
      : late
        ? row.prs
          ? 'the time is up, and the checks have not ended. Find out why before you wait again.'
          : 'the time that you set came.'
        : undefined
    if (!why) return
    const text = [`duckdock: ${why}`, ...linesOf(seen), ...(row.note ? [`Your note: ${row.note}`] : [])].join('\n')
    await sessions.send({ session: id, text }, { alarm: true, still: ready, taken: () => db.setAlarm(id, null) })
  }

  return {
    set,
    tick() {
      const rows = db.alarms(),
        there = new Set(rows.map(([id]) => id))
      for (const id of watches.keys()) if (!there.has(id)) watches.delete(id)
      for (const [id, row] of rows) {
        const w = watches.get(id) ?? { next: 0 }
        if (w.looking) continue
        watches.set(id, w)
        w.looking = true
        void look(id, row, w)
          .catch((e: unknown) => {
            w.next = Date.now() + limits.alarmChecksMs
            console.error(`duckdock hostd: the wait of chat ${id}: ${errorHead(e, o.redact)}`)
          })
          .finally(() => (w.looking = false))
      }
    },
  }
}
