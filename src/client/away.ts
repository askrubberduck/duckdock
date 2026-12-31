// The chats that the human puts away (protocol/away.ts), for the app and the TUI: the terms on offer, their words, the
// call and its undo. The rows of the shelf are sidebar.ts putAwayRows.
import { t } from '../i18n/index.ts'
import { Duration, startOfDay } from '../lib/time.ts'
import {
  type Away,
  canPutAway,
  type PullRequest,
  resting,
  type Session,
  type Until,
  type Workspace,
} from '../protocol.ts'
import { soonText } from './time.ts'
import type { Client, HostState } from './types.ts'

export type AwayTerm = { label: string; hint?: string; until: Until; event?: true }

// The hour of a day, days from now: by the calendar, as a day is not always 24 hours.
const hourOf = (now: number, days: number, hour: number) => {
  const d = new Date(startOfDay(now))
  d.setDate(d.getDate() + days)
  return d.setHours(hour)
}
const EVENING = 18,
  MORNING = 9

// What the snooze menu offers for these chats: times, then what the chat waits for. pr: that of their workspace. A term
// that says the same as another, or would pass within the hour, is left out.
export function awayTerms(ss: Session[], pr: PullRequest | undefined, now = Date.now()): AwayTerm[] {
  const at = (label: string, until: number) => ({ label, hint: soonText(until, now), until })
  const evening = hourOf(now, 0, EVENING),
    toMonday = (8 - new Date(now).getDay()) % 7 || 7
  return [
    at(t('away.hour'), now + Duration.Hour),
    ...(evening > now + Duration.Hour ? [at(t('away.evening'), evening)] : []),
    at(t('away.morning'), hourOf(now, 1, MORNING)),
    ...(toMonday > 1 ? [at(t('away.monday'), hourOf(now, toMonday, MORNING))] : []),
    ...(ss.length === 1 && !resting(ss[0]!)
      ? [{ label: t('away.turnEnd'), until: 'turn' as const, event: true as const }]
      : []),
    ...(pr?.state === 'open' && pr.checks === 'pending' && pr.mergeable !== 'conflict' && ss[0]
      ? [
          {
            label: t('away.checksEnd', { n: pr.number }),
            until: { pr: pr.number, project: ss[0].workspace.projectId },
            event: true as const,
          },
        ]
      : []),
  ]
}
// A typed time: 18:30 (its next one), or 2026-01-05 9:00. undefined: none, or it has passed.
export function whenOf(text: string, now = Date.now()): number | undefined {
  const [, day, h, m] = /^(?:(\d{4}-\d{2}-\d{2})[ T]+)?(\d{1,2}):(\d{2})$/.exec(text.trim()) ?? []
  if (!h || +h > 23 || +m! > 59) return
  const on = (days: number) => new Date(hourOf(now, days, +h)).setMinutes(+m!)
  const at = day ? new Date(`${day}T${h.padStart(2, '0')}:${m}`).getTime() : on(0) > now ? on(0) : on(1)
  return at > now ? at : undefined
}

const eventWord = (until: Until) => t(until === 'turn' ? 'away.afterTurn' : 'away.afterChecks')
// At a snoozed row's end: 18:00, Thu 9:00, after its turn.
export const untilText = (until: Until) => (typeof until === 'number' ? soonText(until) : eventWord(until))
export const awayNote = ({ until }: Pick<Away, 'until'>) =>
  until === undefined
    ? t('away.noteDone')
    : t(typeof until === 'number' ? 'away.noteUntil' : 'away.noteAfter', { at: untilText(until) })
const saidOf = (name: string, until?: Until) =>
  until === undefined
    ? t('away.saidDone', { name })
    : t(typeof until === 'number' ? 'away.saidUntil' : 'away.saidAfter', { name, at: untilText(until) })

export type Put = { host: string; ss: Session[]; name: string } // name: what the toast calls them, a chat or a workspace
// The chats that a workspace's acts take: its own ones, and a subchat only while it waits for the human.
export const chatsToPut = (h: Pick<HostState, 'sessions'>, w: Pick<Workspace, 'id'>) =>
  h.sessions.filter(
    (s) =>
      s.workspace.id === w.id && canPutAway(s) && (!s.parent || s.status === 'needs-approval' || s.status === 'error'),
  )
export const putBack = (call: Client['call'], { host, ss }: Pick<Put, 'host' | 'ss'>) =>
  call(host, 'session.away', { sessions: ss.map((s) => s.id), away: null })
// until absent: done. What it says once done, and its undo: each chat as it was.
export async function putAway(call: Client['call'], { host, ss, name }: Put, until?: Until) {
  const was = Map.groupBy(ss, (s) => JSON.stringify([s.away?.until, !!s.back]))
  const all = [...was.values()].map((xs) => ({ ids: xs.map((s) => s.id), away: xs[0]!.away, back: !!xs[0]!.back })) // read now: the mock changes its rows in place
  await call(host, 'session.away', { sessions: ss.map((s) => s.id), away: { ...(until !== undefined && { until }) } })
  return {
    said: saidOf(name, until),
    undo: () =>
      Promise.all(
        all.map(({ ids, away, back }) =>
          call(host, 'session.away', {
            sessions: ids,
            away: away ? { ...(away.until !== undefined && { until: away.until }) } : null,
            ...(back && { back }),
          }),
        ),
      ),
  }
}
