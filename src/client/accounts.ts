// The accounts page's model (app and TUI): every host's agent readings folded to one entry per account.
import { locale, t } from '../i18n/index.ts'
import type { AgentKind, AgentUsage } from '../protocol.ts'
import type { Client } from './types.ts'

export interface Reading {
  host: string
  agent: AgentKind
  u: AgentUsage | null
}
export interface AccountEntry {
  key: string // agent:id, or host/agent for a reading without an account id
  agent: AgentKind
  u: AgentUsage | null // the freshest reading
  hosts: string[] // every host whose login is this account
}

// One entry per agent:id; the freshest reading wins. A reading without an id (no login, an error, loading) stays its
// host's own. Sorted by agent, then by name or email.
export function accountsOf(rs: Reading[]): AccountEntry[] {
  const by = new Map<string, AccountEntry>()
  for (const r of rs) {
    const id = r.u?.account?.id
    const key = id ? `${r.agent}:${id}` : `${r.host}/${r.agent}`
    const e = by.get(key)
    if (!e) by.set(key, { key, agent: r.agent, u: r.u, hosts: [r.host] })
    else {
      e.hosts.push(r.host)
      if (r.u && (!e.u || r.u.fetchedAt > e.u.fetchedAt)) e.u = r.u
    }
  }
  const who = (e: AccountEntry) => e.u?.account?.name ?? e.u?.account?.email ?? e.key
  return [...by.values()].sort((a, b) => a.agent.localeCompare(b.agent) || who(a).localeCompare(who(b)))
}

const day = (ts: number) =>
  new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' })

// The billing line: the next charge (≈ when estimated), else the paid-until date (with when it was checked), else the
// start. null: nothing known.
export function billingText(b: NonNullable<NonNullable<AgentUsage['account']>['billing']>): string | null {
  if (b.next !== undefined) return t(b.estimated ? 'accounts.nextEstimated' : 'accounts.next', { date: day(b.next) })
  if (b.until !== undefined)
    return (
      t('accounts.until', { date: day(b.until) })
      + (b.checkedAt !== undefined ? ` · ${t('accounts.checked', { date: day(b.checkedAt) })}` : '')
    )
  if (b.since !== undefined) return t('accounts.since', { date: day(b.since) })
  return null
}

// "default_claude_max_20x" → "claude max 20x".
export const tierText = (tier: string) => tier.replace(/^default_/, '').replaceAll('_', ' ')

// The human's charge day of an account (key agent:id) on every connected host, as account names are; "" drops it.
export const setCharge = (client: Pick<Client, 'hosts' | 'call'>, key: string, charge: string) =>
  Promise.allSettled(
    client
      .hosts()
      .filter((h) => h.connected)
      .map((h) =>
        client.call(h.name, 'settings.setHost', { patch: { accounts: { [key]: { charge: charge || null } } } }),
      ),
  )
// A local date as YYYY-MM-DD (a date input's value).
export const ymd = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
