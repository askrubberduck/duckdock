import { t, tn } from '../i18n/index.ts'
import {
  type Account,
  isKind,
  PENDING_ACCOUNT,
  type Params,
  type SessionEvent,
  type TokenCounts,
  type UsageAgent,
  type UsageRow,
} from '../protocol.ts'
import { usd } from './look.ts'
import type { Client } from './types.ts'

export type HostRow = UsageRow & { host: string }

// Every token a count holds, cache reads and writes included.
export const allTokens = (x: TokenCounts) => x.in + x.out + x.cacheRead + x.cacheWrite
// A chat's cost and tokens so far, summed over its turns' ends (hostd's Status panel sums the same cost); each undefined
// until a turn reports it.
export function spentOf(events: readonly SessionEvent[]) {
  let cost: number | undefined, used: number | undefined
  for (const e of events) {
    if (e.type !== 'turn_end') continue
    if (e.costUsd !== undefined) cost = (cost ?? 0) + e.costUsd
    for (const u of e.usage ?? []) used = (used ?? 0) + allTokens(u.tokens)
  }
  return { cost, used }
}
export interface Merged {
  rows: HostRow[]
  accounts: Account[]
  offline: string[]
  outdated: string[]
  missing: number
  scanning: string[]
}
export type By = 'project' | 'account' | 'model' | 'provider'

export const accountKey = (agent: UsageAgent, id: string) => `${agent}:${id}`
// The user's name for the account, else its login; the plan (label) is no name: two Max logins are two accounts.
export const accountName = (a: Account | undefined, id: string) =>
  a?.name ?? a?.email ?? (id === PENDING_ACCOUNT ? t('report.pendingAccount') : id)
// An account's row: agent, name and plan, so claude and codex logins with one email differ.
export const accountLabel = (accounts: Account[], agent: string, id: string) => {
  const a = accounts.find((x) => x.id === id && x.agent === agent)
  return [agent, accountName(a, id), a?.label].filter(Boolean).join(' · ')
}

export async function fetchReport(c: Pick<Client, 'call' | 'hosts'>, q: Params<'usage.report'>): Promise<Merged> {
  const m: Merged = { rows: [], accounts: [], offline: [], outdated: [], missing: 0, scanning: [] }
  const seen = new Map<string, Account>()
  // Disconnected or silent hosts land in offline, an older hostd without the method in outdated; the rest still report.
  const answers = await Promise.all(
    c.hosts().map(async (h) => {
      try {
        if (!h.connected) throw new Error('offline')
        // Client.call has no timeout: a connected host that never answers must not hang the report.
        let timer: Timer | undefined
        const stall = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error('timeout')), 30_000)))
        return {
          h: h.name,
          r: await Promise.race([c.call(h.name, 'usage.report', q), stall]).finally(() => clearTimeout(timer)),
        }
      } catch (e) {
        ;(isKind(e, 'unknown_method') ? m.outdated : m.offline).push(h.name)
        return null
      }
    }),
  )
  for (const a of answers) {
    if (!a) continue
    m.rows.push(...a.r.rows.map((r) => ({ ...r, host: a.h })))
    for (const x of a.r.accounts) {
      const k = accountKey(x.agent, x.id),
        had = seen.get(k)
      if (!had) (seen.set(k, x), m.accounts.push(x))
      else if (!had.name && x.name) had.name = x.name // a name set on any host
    }
    m.missing += a.r.missing
    if (a.r.scanning) m.scanning.push(a.h)
  }
  return m
}

// A session in several rows (models, periods, accounts) counts once; messages add up (a turn is in one row).
export function totals(rows: UsageRow[]) {
  const tokens: TokenCounts = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }
  const ids = new Set<string>()
  let messages = 0,
    costUsd = 0,
    unpriced = false
  for (const r of rows) {
    for (const id of r.sessionIds) ids.add(`${r.agent}:${id}`)
    messages += r.messages
    for (const k of Object.keys(tokens) as (keyof TokenCounts)[]) tokens[k] += r.tokens[k]
    costUsd += r.costUsd
    unpriced ||= r.unpriced
  }
  return { sessions: ids.size, messages, tokens, costUsd, unpriced }
}

// Accounts group by agent and id; accounts only gives the name shown.
export function pivot(
  rows: HostRow[],
  by: By,
  accounts: Account[] = [],
): { key: string; name: string; rows: HostRow[] }[] {
  const g = new Map<string, { key: string; name: string; rows: HostRow[] }>()
  for (const r of rows) {
    const key =
      by === 'project'
        ? r.project.name
        : by === 'account'
          ? accountKey(r.agent, r.account)
          : by === 'provider'
            ? r.agent
            : r.model
    const name = by === 'account' ? accountLabel(accounts, r.agent, r.account) : key
    const e = g.get(key) ?? g.set(key, { key, name, rows: [] }).get(key)!
    e.rows.push(r)
  }
  return [...g.values()]
}

export const n = (x: number) =>
  x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(x)
// approx: mark an estimate with "≈"; the report's table marks its column once instead.
export function cost(rs: UsageRow[], approx = true) {
  const t = totals(rs)
  return `${approx && rs.some((r) => r.estimated) ? '≈' : ''}${t.unpriced && !t.costUsd ? '—' : usd(t.costUsd)}${t.unpriced && t.costUsd ? '+' : ''}`
}

export function table(m: Merged, o: { by: By }): string {
  const line = (c: string[]) =>
    c.map((v, i) => (i < 2 ? v.padEnd(i ? 24 : 10) : v.padStart(i === 7 ? 9 : 8))).join('  ')
  const cells = (rs: UsageRow[]) => {
    const t = totals(rs)
    return [
      String(t.sessions),
      String(t.messages),
      n(t.tokens.in),
      n(t.tokens.out),
      n(t.tokens.cacheRead + t.tokens.cacheWrite),
      cost(rs),
    ]
  }
  const periods = new Map<string, HostRow[]>()
  for (const r of m.rows) periods.set(r.period, [...(periods.get(r.period) ?? []), r])
  const spend = (rs: UsageRow[]) => totals(rs).costUsd
  const body = [...periods]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([period, rs]) =>
      pivot(rs, o.by, m.accounts)
        .sort((a, b) => spend(b.rows) - spend(a.rows))
        .map((g) => line([period, g.name, ...cells(g.rows)])),
    )
  return [
    line([
      t('report.period'),
      t(`report.${o.by}`),
      ...(['sessions', 'messages', 'in', 'out', 'cache', 'cost'] as const).map((c) => t(`report.col.${c}`)),
    ]),
    ...body,
    line([t('report.total'), '', ...cells(m.rows)]),
  ].join('\n')
}

// The report's notes for stderr: hosts left out, scans still running, transcripts gone.
export const notes = (m: Merged) => [
  ...(m.offline.length ? [t('report.offline', { hosts: m.offline.join(', ') })] : []),
  ...(m.outdated.length ? [t('report.outdated', { hosts: m.outdated.join(', ') })] : []),
  ...(m.scanning.length ? [t('report.scanning', { hosts: m.scanning.join(', ') })] : []),
  ...(m.missing ? [tn('report.missing', m.missing)] : []),
]
