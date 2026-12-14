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
  spent?: AgentUsage['spent'] // an API key's spend summed over its hosts (each host counts its own turns)
  hidden?: true // the human hid it on any of its hosts: a host that missed the hide must not bring it back
}

type Spent = NonNullable<AgentUsage['spent']>
const addSpent = (a: Spent | undefined, b: Spent | undefined): Spent | undefined =>
  a && b ? { day: a.day + b.day, month: a.month + b.month, unpriced: a.unpriced || b.unpriced } : (a ?? b)

// One entry per agent:id; the freshest reading wins, the spend adds up, a hide on any host holds. A reading without an id (no login, an error,
// loading) stays its host's own. Sorted by agent, then by name or email.
export function accountsOf(rs: Reading[]): AccountEntry[] {
  const by = new Map<string, AccountEntry>()
  for (const r of rs) {
    const id = r.u?.account?.id
    const key = id ? `${r.agent}:${id}` : `${r.host}/${r.agent}`
    const e = by.get(key)
    if (!e)
      by.set(key, {
        key,
        agent: r.agent,
        u: r.u,
        hosts: [r.host],
        spent: r.u?.spent,
        ...(r.u?.account?.hidden && { hidden: true as const }),
      })
    else {
      e.hosts.push(r.host)
      if (r.u?.account?.hidden) e.hidden = true
      e.spent = addSpent(e.spent, r.u?.spent)
      if (r.u && (!e.u || r.u.fetchedAt > e.u.fetchedAt)) e.u = r.u
    }
  }
  const who = (e: AccountEntry) => e.u?.account?.name ?? e.u?.account?.email ?? e.key
  return [...by.values()].sort((a, b) => a.agent.localeCompare(b.agent) || who(a).localeCompare(who(b)))
}

const day = (ts: number) =>
  new Date(ts).toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' })

type Billing = NonNullable<NonNullable<AgentUsage['account']>['billing']>
interface BillingParts {
  label: string
  date: string // "≈ 25 Nov 2026" when estimated
}

// The billing fact: the next charge (≈ when estimated), else the paid-until date, else the start. A paid-until date
// already past is a stale login token (codex keeps its subscription claims from an old check): the charge, unknown.
// null: nothing known.
export function billingParts(b: Billing, now: number): BillingParts | null {
  if (b.next !== undefined) return { label: t('accounts.charge'), date: (b.estimated ? '≈ ' : '') + day(b.next) }
  if (b.until !== undefined)
    return b.until < now
      ? { label: t('accounts.charge'), date: t('accounts.unknown') }
      : { label: t('accounts.until'), date: day(b.until) }
  if (b.since !== undefined) return { label: t('accounts.since'), date: day(b.since) }
  return null
}

// The billing fact as one line (the TUI).
export const billingText = (p: BillingParts) => `${p.label} ${p.date}`

// "default_claude_max_20x" → "claude max 20x".
export const tierText = (tier: string) => tier.replace(/^default_/, '').replaceAll('_', ' ')

// The human's facts of an account (key agent:id) on every connected host, as account names are; null drops one.
const setAccount = (
  client: Pick<Client, 'hosts' | 'call'>,
  key: string,
  patch: { charge?: string | null; hidden?: true | null },
) =>
  Promise.allSettled(
    client
      .hosts()
      .filter((h) => h.connected)
      .map((h) => client.call(h.name, 'settings.setHost', { patch: { accounts: { [key]: patch } } })),
  )
// The charge day; "" drops it (the estimate again).
export const setCharge = (client: Pick<Client, 'hosts' | 'call'>, key: string, charge: string) =>
  setAccount(client, key, { charge: charge || null })
// Hide an account on the accounts page, or show it again.
export const setHidden = (client: Pick<Client, 'hosts' | 'call'>, key: string, hidden: boolean) =>
  setAccount(client, key, { hidden: hidden || null })
// An account the page offers to hide: one it knows by id (its key is agent:id, as the host's settings).
export const hideable = (e: AccountEntry) => !!e.u?.account?.id && e.key === `${e.agent}:${e.u.account.id}`
// A local date as YYYY-MM-DD (a date input's value).
export const ymd = (ts: number) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
