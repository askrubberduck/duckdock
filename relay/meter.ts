// Who may have TURN keys, by the traffic Cloudflare counted: a machine's day, all machines' day and month. A network has
// so many machines a day. The day of all keeps one bad day from taking the month. The month's limit leaves room below
// what is free: the count comes minutes late. With no fresh count nobody gets keys. Pure: index.ts keeps the state and calls Cloudflare.
import { Duration } from '../src/lib/time.ts'
import type { RelayLimit } from '../src/schema/relay.ts'

const GB = 1e9
const BLIND_MS = 15 * Duration.Minute // a count is trusted for this long when Cloudflare gives no newer one
export const KEY_S = 2 * 60 * 60 // a key lives: the phone connects again with a new one

// A day and a month as Cloudflare counts them, UTC.
export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10)
export const monthOf = (now: number) => `${dayOf(now).slice(0, 7)}-01`
export const nextDay = (now: number) => Date.parse(dayOf(now)) + Duration.Day
const nextMonth = (now: number) => {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
}

// Whose an address is: IPv4 whole, of IPv6 the first groups, for one place has many addresses.
export function netOf(ip: string, groups: number) {
  if (!ip.includes(':')) return ip
  const [head = [], tail] = ip.split('::').map((x) => (x ? x.split(':') : []))
  const all = tail ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  return all
    .slice(0, groups)
    .map((x) => parseInt(x, 16).toString(16))
    .join(':')
}

// day: each room's bytes that day, the largest first; allDay: those of all rooms, also past the rows of day.
export type Count = { at: number; month: number; allDay: number; day: Record<string, number> }
export type Limits = { dayGb: number; allDayGb: number; monthGb: number }
export function limitOf(c: Count | undefined, l: Limits, room: string, now = Date.now()): RelayLimit | undefined {
  if (!c || now - c.at > BLIND_MS) return { of: 'off' }
  if (monthOf(c.at) === monthOf(now) && c.month >= l.monthGb * GB) return { of: 'month', until: nextMonth(now) }
  if (dayOf(c.at) !== dayOf(now)) return
  if ((c.day[room] ?? 0) >= l.dayGb * GB) return { of: 'day', gb: l.dayGb, until: nextDay(now) }
  if (c.allDay >= l.allDayGb * GB) return { of: 'day', gb: l.allDayGb, until: nextDay(now) }
}

// Cloudflare's own count of a TURN key's traffic to the phones: only that is billed.
export const QUERY = `query ($account: string!, $key: string!, $month: Date!, $day: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      month: callsTurnUsageAdaptiveGroups(limit: 1, filter: { keyId: $key, date_geq: $month }) {
        sum { egressBytes }
      }
      allDay: callsTurnUsageAdaptiveGroups(limit: 1, filter: { keyId: $key, date_geq: $day }) {
        sum { egressBytes }
      }
      day: callsTurnUsageAdaptiveGroups(
        limit: 1000
        filter: { keyId: $key, date_geq: $day }
        orderBy: [sum_egressBytes_DESC]
      ) {
        dimensions { customIdentifier }
        sum { egressBytes }
      }
    }
  }
}`
