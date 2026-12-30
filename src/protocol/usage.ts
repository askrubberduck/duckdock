// Tokens, accounts, plans and usage reports. Free of zod and node imports: the app bundles it.
import type { ProjectId } from '../schema/params/params.ts'
import type { AgentId } from './base.ts'

// chat: the conversation; mcp: MCP tools; system: the agent's prompt and own tools; memory: its memory files; skills:
// skills and custom agents.
export type ContextPart = 'chat' | 'mcp' | 'system' | 'memory' | 'skills'
// What fills the agent's context window, in tokens. compactAt: where the agent compacts on its own, when it says.
export interface ContextUsage {
  used: number
  window: number
  compactAt?: number
  parts?: { id: ContextPart; tokens: number }[] // what fills it, by the agent's own estimate, when it says
}

// cacheWrite is 0 where the agent does not report it.
export interface TokenCounts {
  in: number
  out: number
  cacheRead: number
  cacheWrite: number
}
export interface TurnUsage {
  model: string
  tokens: TokenCounts
  long?: TokenCounts // the part of tokens from requests over the model's long-context threshold (lib/prices.ts)
  cache1h?: number // the part of tokens.cacheWrite written with the 1-hour TTL (claude)
  long1h?: number // the part of cache1h in long's requests
  webSearches?: number // claude's server-side web searches
  costUsd?: number
} // costUsd: the agent's own (opencode)
// A usage row's maker: an agent, or TypeSafe (a gate model's calls, never a chat).
export type UsageAgent = AgentId | 'typesafe'
export interface Account extends AccountPlan {
  id: string
  agent: UsageAgent
  kind: 'subscription' | 'apiKey' | 'other'
  label?: string
  email?: string
  name?: string
} // label: the plan or key provider; name: the human's, from HostSettings.accounts
// A subscription's facts as the agent's login caches them. tier: the rate-limit tier ("default_claude_max_20x");
// billing: epoch ms; next: the next charge, estimated when only the start is known (a monthly anniversary).
export interface AccountPlan {
  tier?: string
  org?: string
  role?: string
  billing?: { type?: string; since?: number; until?: number; next?: number; estimated?: boolean }
}
// since itself or its first monthly anniversary after now; a day past the month's end falls on its last day.
export function nextMonthly(since: number, now: number): number {
  const s = new Date(since)
  for (let k = 0; ; k++) {
    const y = s.getUTCFullYear(),
      m = s.getUTCMonth() + k
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
    const t = Date.UTC(y, m, Math.min(s.getUTCDate(), last), s.getUTCHours(), s.getUTCMinutes(), s.getUTCSeconds())
    if (t > now) return t
  }
}
// An account's billing with the human's charge day (HostSettings.accounts): it beats an estimate, never a date the
// login tells. hostd's agent.usage and the mock's. The day at noon UTC: the same date wherever it is shown.
export function withCharge(b: AccountPlan['billing'], charge: string | undefined, now: number): AccountPlan['billing'] {
  return charge && (!b?.next || b.estimated)
    ? { ...b, next: nextMonthly(Date.parse(`${charge}T12:00:00Z`), now), estimated: false }
    : b
}
// A live usage row's account while its adapter's is still resolving; hostd's settleAccount sets it.
export const PENDING_ACCOUNT = 'pending'
export type UsageState = 'live' | 'archived' | 'removed' | 'external'
export interface UsageRow {
  period: string // YYYY-MM-DD: the day, or the week's Monday, in the asked tz
  project: { id: ProjectId | null; name: string; path: string | null }
  agent: UsageAgent
  account: string
  model: string
  state: UsageState // the session's
  projectState: 'live' | 'removed' | 'external' // the project's own: external, no duckdock project; removed, one gone
  // sessionIds: the group's distinct agent sessions (sessions is their count), so totals over groups count each once.
  // messages: turns whose primary model (most output tokens) is this row's, so a turn is one message in one row.
  sessions: number
  sessionIds: string[]
  messages: number
  tokens: TokenCounts
  costUsd: number
  unpriced: boolean // costUsd: the priced rows' sum; unpriced: some row of the group had no price
  estimated: boolean
  assumed: boolean
}
export interface UsageReport {
  rows: UsageRow[]
  accounts: Account[]
  missing: number
  scanning: boolean
}

// One model an agent offers on this host. id is what model settings take (opencode: provider/model).
export interface ModelInfo {
  id: string
  name: string
  provider?: string // opencode: the provider's name
  efforts: string[] // empty: the model takes no effort
  defaultEffort?: string
  isDefault?: boolean // what the agent runs when no model is set
  fast?: string // the model has a fast mode (claude: "fast"; codex: the service tier that is it)
}
// A setting the agent advertises beside its models (claude: agent, outputStyle; opencode: agent). default: the value
// it runs with when the chat sets none, where the agent says.
export interface AgentOption {
  id: string
  name: string
  values: { id: string; name: string; description?: string }[]
  default?: string
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
// The last tz's formatter: making one costs about 40 µs, a report formats each row in one tz. One kept, so a caller's
// tz strings cannot grow it. An unknown tz throws and is not kept.
let format: { tz: string; f: Intl.DateTimeFormat } | undefined
// Local day, or the Monday of the local week (UTC arithmetic on the local date, so DST shifts cannot move it).
export function periodOf(ts: number, by: 'day' | 'week', tz: string): string {
  let f = format?.tz === tz ? format.f : undefined
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    })
    format = { tz, f }
  }
  const p = Object.fromEntries(f.formatToParts(ts).map((x) => [x.type, x.value]))
  const d = new Date(Date.UTC(+p.year!, +p.month! - 1, +p.day!))
  if (by === 'week') d.setUTCDate(d.getUTCDate() - DAYS.indexOf(p.weekday!))
  return d.toISOString().slice(0, 10)
}
