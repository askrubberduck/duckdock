// The decisions of the automations, without I/O: when a schedule is due, and when a place stands still.
import { Duration } from '../../lib/time.ts'
import { byHuman, RUN_FAILS, type AutomationRun, type Schedule } from '../../protocol.ts'

// The next time after t, or null. Bun's rule for a clock change: a skipped time comes an hour later, a repeated one once.
export const nextDue = ({ cron, tz }: Pick<Schedule, 'cron' | 'tz'>, t: number) =>
  Bun.cron.parse(cron, t, { tz })?.getTime() ?? null

// The next n times after t.
export function nextTimes(s: Pick<Schedule, 'cron' | 'tz'>, t: number, n: number) {
  const times: number[] = []
  for (let at = nextDue(s, t); at !== null && times.length < n; at = nextDue(s, at)) times.push(at)
  return times
}

// The last time in (since, now], or null: a host that slept runs once, for the newest time that it missed. It looks
// back in growing steps, so a long sleep walks no minute of it twice.
export function lastDue(s: Pick<Schedule, 'cron' | 'tz'>, since: number, now: number): number | null {
  const next = (t: number) => nextDue(s, t) ?? Infinity
  if (next(since) > now) return null
  let from = now
  for (let back = Duration.Minute; next(from) > now; back *= 2) from = Math.max(since, now - back)
  let due = next(from)
  for (let n = next(due); n <= now; n = next(n)) due = n
  return due
}

// ran: a place's ended runs that were not skipped, newest first. The human's own run starts the count again.
export function standsStill(ran: Pick<AutomationRun, 'state' | 'source'>[]) {
  const last = ran.slice(0, RUN_FAILS)
  return (
    last.length === RUN_FAILS
    && last.every((r) => r.state !== 'ok')
    && !last.slice(0, -1).some((r) => byHuman(r.source))
  )
}
