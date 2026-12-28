// Who may have TURN keys, by the traffic Cloudflare counted: a machine's day, all machines' month. No traffic is paid
// for, so with no fresh count nobody gets keys. Pure: index.ts keeps the state and calls Cloudflare.
import type { RelayLimit } from '../src/relay-schema.ts'

const GB = 1e9
const BLIND_MS = 15 * 60_000 // a count is trusted for this long when Cloudflare gives no newer one
export const KEY_S = 2 * 60 * 60 // a key lives: the phone connects again with a new one

// A day and a month as Cloudflare counts them, UTC.
export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10)
export const monthOf = (now: number) => `${dayOf(now).slice(0, 7)}-01`
const nextDay = (now: number) => Date.parse(dayOf(now)) + 86_400_000
const nextMonth = (now: number) => {
  const d = new Date(now)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
}

// day: each room's bytes that day, the largest first.
export type Count = { at: number; month: number; day: Record<string, number> }
export type Limits = { off: boolean; dayGb: number; monthGb: number } // 0: no such limit
export function limitOf(c: Count | undefined, l: Limits, room: string, now = Date.now()): RelayLimit | undefined {
  if (l.off) return { of: 'off' }
  if (!l.dayGb && !l.monthGb) return
  if (!c || now - c.at > BLIND_MS) return { of: 'off' }
  if (l.monthGb && monthOf(c.at) === monthOf(now) && c.month >= l.monthGb * GB)
    return { of: 'month', until: nextMonth(now) }
  if (l.dayGb && dayOf(c.at) === dayOf(now) && (c.day[room] ?? 0) >= l.dayGb * GB)
    return { of: 'day', gb: l.dayGb, until: nextDay(now) }
}

// Cloudflare's own count of a TURN key's traffic to the phones: only that is billed.
export const QUERY = `query ($account: string!, $key: string!, $month: Date!, $day: Date!) {
  viewer {
    accounts(filter: { accountTag: $account }) {
      month: callsTurnUsageAdaptiveGroups(limit: 1, filter: { keyId: $key, date_geq: $month }) {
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
