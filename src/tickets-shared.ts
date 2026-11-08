// The tickets' types and pure helpers, apart from tickets.ts so the app bundles them without the trackers' clients and
// their response schemas (zod).
import {
  GATE,
  OFF_LINE,
  type FactoryFact,
  type FactoryReadyRow,
  type FactoryState,
  type SyncedTrackers,
} from './protocol.ts'

export type Tracker = 'linear' | 'jira'
export type Category = 'todo' | 'started' | 'done' | 'canceled'
export interface Ticket {
  key: string // ENG-123
  title: string
  url: string
  tracker: Tracker
  state: string // the tracker's own status name
  category: Category // Linear state.type, Jira statusCategory
  assignee?: string
  priority?: number // Linear: 0 none, 1 urgent … 4 low
  branch?: string // Linear branchName
  updatedAt: string // ISO 8601
}
export interface TicketComment {
  author: string
  body: string
  createdAt: string
}
// parent, children: the epic it belongs to and its own tickets (a breakdown sees what already exists). blockedBy,
// blocks, related: its native relations (Jira links Blocks and Relates, Linear relations blocks and related).
// priority: the tracker's own label (Linear priorityLabel, Jira priority name).
export interface TicketView {
  ticket: Ticket
  body: string /* markdown */
  comments: TicketComment[]
  parent?: string
  parentTitle?: string
  children?: Ticket[]
  blockedBy?: Ticket[]
  blocks?: Ticket[]
  related?: Ticket[]
  priority?: string
  labels?: string[]
  reporter?: string
  createdAt?: string
  fetchedAt: number
}
export interface Created {
  ref: string
  key: string
  url: string
}
// A status a ticket can move to (statuses): id is the tracker's own (Linear's state, Jira's transition).
export interface Status {
  id: string
  name: string
  category: Category
}
// unset: no tracker configured.
export interface TicketList {
  tickets: Ticket[]
  error?: string
  unset?: true
  fetchedAt: number
}

// repos: optional filters keyed by originKey(Project.origin). agents: how the hosts' agents reach the
// trackers (conn.ts): not at all, relayed through this client, or with the tokens synced to each host.
// scope: whose tickets list; absent: mine only, free: mine and unassigned, all: anyone's. jql overrides it.
export type RepoMap = NonNullable<SyncedTrackers['repos']>[string]
export type AgentsMode = 'off' | 'relay' | 'sync'
export const AGENTS_MODES: AgentsMode[] = ['off', 'relay', 'sync']
export interface Trackers {
  linear?: { apiKey: string }
  jira?: { site: string; email: string; token: string }
  repos?: Record<string, RepoMap>
  agents?: AgentsMode
}
// What leaves serve: no secret value, only whether it is set.
export type TrackersView = {
  linear?: { set: true }
  jira?: { site: string; email: string; set: true }
  repos: Record<string, RepoMap>
  agents: AgentsMode
}
// null clears an entry; a jira patch merges into the saved one (a new email keeps the token).
export type TrackersPatch = {
  linear?: { apiKey: string } | null
  jira?: Partial<Trackers['jira'] & {}> | null
  repos?: Record<string, RepoMap | null>
  agents?: AgentsMode
}

export const trackersView = (c: Trackers): TrackersView => ({
  ...(c.linear && { linear: { set: true } }),
  ...(c.jira && { jira: { site: c.jira.site, email: c.jira.email, set: true } }),
  repos: c.repos ?? {},
  agents: c.agents ?? 'relay',
})

const str = (v: unknown, what: string) => {
  if (typeof v !== 'string' || !v.trim() || v.length > 2000) throw new Error(`${what} must be a non-empty string`)
  return v.trim()
}
// Validated at serve's door: whatever the UI sends.
export function patchTrackers(c: Trackers, p: TrackersPatch): Trackers {
  const out: Trackers = { ...c }
  if (p.linear === null) delete out.linear
  else if (p.linear) out.linear = { apiKey: str(p.linear.apiKey, 'Linear API key') }
  if (p.jira === null) delete out.jira
  else if (p.jira) {
    const j = { ...c.jira, ...Object.fromEntries(Object.entries(p.jira).filter(([, v]) => v !== undefined)) }
    const site = new URL(str(j.site, 'Jira site').replace(/^(?!https?:\/\/)/, 'https://'))
    if (site.protocol !== 'https:') throw new Error('Jira site must be https')
    out.jira = { site: site.origin, email: str(j.email, 'Jira email'), token: str(j.token, 'Jira API token') }
  }
  if (p.repos) {
    const repos = { ...c.repos }
    // Keys are originKeys as the caller computed them, used as is: originKey is not idempotent (foo.git.git keys to
    // foo.git, whose own key is foo), so keying a key again can name another repository.
    for (const [k, v] of Object.entries(p.repos)) {
      if (!k) throw new Error('repo key must be non-empty')
      if (v === null) delete repos[k]
      else if (v.tracker !== 'linear' && v.tracker !== 'jira')
        throw new Error(`repo ${k}: tracker must be linear or jira`)
      else if (v.scope !== undefined && v.scope !== 'free' && v.scope !== 'all')
        throw new Error(`repo ${k}: scope must be free or all`)
      else
        repos[k] = {
          tracker: v.tracker,
          ...(v.scope && { scope: v.scope }),
          ...Object.fromEntries(
            (['team', 'project', 'jql'] as const).filter((x) => v[x] !== undefined).map((x) => [x, str(v[x], x)]),
          ),
        }
    }
    out.repos = repos
  }
  if (p.agents !== undefined) {
    if (!AGENTS_MODES.includes(p.agents)) throw new Error('agents must be off, relay or sync')
    out.agents = p.agents
  }
  return out
}

// The ticket key in a branch name: eng-123-fix-login, feature/ENG-123 → ENG-123.
export function keyOf(branch: string | null | undefined): string | undefined {
  const m = branch && /([A-Za-z][A-Za-z0-9]*)-(\d+)/.exec(branch)
  return m ? `${m[1]!.toUpperCase()}-${m[2]}` : undefined
}

// A workspace name (hostd prefixes branchPrefix) for a ticket without its own branch: eng-123-fix-the-login.
export const slugOf = (t: Pick<Ticket, 'key' | 'title'>) =>
  `${t.key}-${t.title}`
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-$/, '')

// The new chat's draft: never sent by itself (ticket text is untrusted: the user reads it first).
// The items of the list under a text's "Acceptance criteria" heading: what the factory's inspector checks one by one.
// The heading may be a bold label ("**Acceptance criteria:**"), as the next one may be; a line before the list (its intro) is passed over, and the
// section ends at the next heading or, once the list began, the first line that is neither an item, blank nor indented
// (an item's own continuation). A task list's box ([ ], [x]) is no part of the item. A ticket's are its description's
// (body). Fenced code is no part of the text (an example of a ticket in a ticket).
const unfenced = (text: string) =>
  text.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '').replace(/^[ \t]*(```|~~~)[\s\S]*$/m, '') // one never closed: to the end
export function acceptanceOf(text: string): string[] {
  const lines = unfenced(text).split('\n')
  const at = lines.findIndex((l) => /^\s*(#+\s*)?(\*\*|__)?acceptance criteria\s*:?\s*(\*\*|__)?\s*:?\s*$/i.test(l))
  const own: string[] = []
  for (const l of at < 0 ? [] : lines.slice(at + 1)) {
    if (/^\s*#/.test(l) || /^\s*(\*\*|__).+(\*\*|__):?\s*$/.test(l)) break // the next heading, or bold label ("**Out of scope**")
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(l)
    if (m) own.push(m[1]!.trim())
    else if (own.length && l.trim() && !/^\s/.test(l)) break // a line outside the list
  }
  return own
}

// A ticket's kind of work for the factory: its description's first "Kind: <name>" line outside fenced code (the line
// checks the name).
export const kindOfBody = (body: string) => /^Kind:[ \t]*(\S+)[ \t]*$/m.exec(unfenced(body))?.[1]

// A blocker's ticket no longer holds its dependent back: done or canceled.
export const blockerCleared = (t: Pick<Ticket, 'category'>) => t.category === 'done' || t.category === 'canceled'

// readyRowOf's onLine for the key's item: its state while on the line and not at the gate (the human's go there takes
// it on); "report" for one a role accepted the human has yet to see (factory.enqueue refuses both); "" free.
export const onLineOf = (i?: { state: FactoryState; report: boolean | number } | null) =>
  i && !OFF_LINE.includes(i.state) && !GATE.includes(i.state) ? i.state : i?.report ? 'report' : ''

// A ticket's readiness for the factory line (protocol.ts FactoryReadyRow), the factory's blocks left to hostd: kinds,
// the project's; onLine: its key's state on the line, "report", or "" (free); factory: why E8 fails, "" it holds.
export function readyRowOf(
  v: Pick<TicketView, 'ticket' | 'body' | 'comments' | 'blockedBy' | 'blocks' | 'related' | 'children'>,
  kinds: string[],
  onLine: string,
  factory = '',
): FactoryReadyRow {
  const n = acceptanceOf(v.body).length,
    kind = kindOfBody(v.body) ?? null,
    open = v.ticket.category === 'todo' || v.ticket.category === 'started'
  const links = (v.blockedBy ?? []).filter((x) => !blockerCleared(x))
  const facts: FactoryFact[] = [
    { id: 'tracker', ok: true, detail: v.ticket.tracker },
    { id: 'factory', ok: !factory, detail: factory },
    { id: 'open', ok: open, detail: v.ticket.state || v.ticket.category },
    { id: 'criteria', ok: n > 0, detail: String(n) },
    { id: 'kind', ok: !!kind && kinds.includes(kind), detail: kind ?? '' },
    { id: 'blockers', ok: !links.length, detail: links.map((x) => `${x.key} ${x.state || x.category}`).join(', ') },
    { id: 'line', ok: !onLine, detail: onLine },
    { id: 'epic', ok: !v.children?.length, detail: String(v.children?.length ?? 0) },
  ]
  return {
    key: v.ticket.key.toUpperCase(),
    title: v.ticket.title,
    url: v.ticket.url,
    kind,
    brief: draftOf(v),
    blocks: [],
    facts,
    ready: facts.every((f) => f.ok || f.id === 'blockers'),
  }
}

export function draftOf(
  v: Pick<TicketView, 'ticket' | 'body' | 'comments' | 'blockedBy' | 'blocks' | 'related'>,
): string {
  const cs = v.comments.slice(-5).map((c) => `${c.author} (${c.createdAt.slice(0, 10)}):\n${c.body.trim()}`)
  const rel = (what: string, ts?: Ticket[]) =>
    ts?.length ? `${what}:\n${ts.map((x) => `- ${x.key} [${x.state}] ${x.title}`).join('\n')}` : ''
  return [
    `${v.ticket.key}: ${v.ticket.title}`,
    v.ticket.url,
    v.body.trim(),
    rel('Blocked by', v.blockedBy),
    rel('Blocks', v.blocks),
    rel('Related', v.related),
    ...(cs.length ? ['Comments:', ...cs] : []),
  ]
    .filter(Boolean)
    .join('\n\n')
}

// The breakdown chat's draft (product/analysis): the epic, if any, then how to break it down. The agent creates the
// tickets only after the user approved its plan, and ticket_create asks the user again with the exact list.
export function decomposeDraft(v?: Pick<TicketView, 'ticket' | 'body' | 'comments' | 'children'>): string {
  const kids = v?.children?.map((x) => `- ${x.key} [${x.state}] ${x.title}`) ?? []
  return [
    v
      ? `Break down this epic into work items.\n\n${draftOf(v)}${kids.length ? `\n\nIts tickets so far:\n${kids.join('\n')}` : ''}`
      : 'Break down this idea into an epic and work items:\n\n',
    [
      'How:',
      '1. Read the epic and its tickets (ticket_get), and the code as needed. Ask me what is unclear.',
      '2. Propose 2-3 approaches with their cost and risk, and recommend one.',
      '3. Break the chosen one into work items, each about one agent session; skip what exists already. Each body:',
      "   a first line `Kind: <kind>` (code, research, analytics, experiment, plan, or a kind of the project's own), then",
      '   Goal / Context / an `## Acceptance criteria` heading with its list of checks / Out of scope.',
      '4. All of this is your plan. Once I approve it, create them with one ticket_create call'
        + (v ? ` (parent ${v.ticket.key})` : ' (the epic first, epic: true)')
        + ", each item's blockers in its blockedBy (and relates where useful), not in its body.",
    ].join('\n'),
  ].join('\n\n')
}
