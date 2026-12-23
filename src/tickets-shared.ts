// The tickets' types and pure helpers, apart from tickets.ts so the app bundles them without the trackers' clients and
// their response schemas (zod).
import {
  type Session,
  type FactoryFact,
  type FactoryReadyRow,
  type SyncedTrackers,
  type Trackers,
  type TrackersPatch,
  type Wait,
  waitOf,
  placeOf,
  atGate,
  isOffLine,
  type Standing,
} from './protocol.ts'

export const TRACKERS = ['linear', 'jira', 'github', 'gitlab'] as const
export type Tracker = (typeof TRACKERS)[number]
export type Category = 'todo' | 'started' | 'done' | 'canceled'
export interface Ticket {
  key: string // ENG-123; an issue's number is its repo's alone: GH-12 names a ticket only with repo
  repo?: string // an issue tracker's (ISSUE_PREFIX): its repo's originKey
  title: string
  url: string
  tracker: Tracker
  state: string // the tracker's own status name
  category: Category // Linear state.type, Jira statusCategory
  assignee?: string
  priority?: number // 1 urgent … 5 lowest (Jira's Lowest; Linear's 4 low), 0 or absent: none; seeds an item's rank
  branch?: string // Linear branchName
  updatedAt: string // ISO 8601
  createdAt?: string // ISO 8601
}
// A new factory item's rank (FactoryItem.rank): its ticket's priority, none last (5).
export const rankOf = (t: Pick<Ticket, 'priority'>) => t.priority || 5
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
  parentUrl?: string // another repo's issue (otherRepo)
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
// Trackers (the file) and TrackersPatch (trackers.set's) are settings-schema.ts's.
export type RepoMap = NonNullable<SyncedTrackers['repos']>[string]
export const AGENTS_MODES = ['off', 'relay', 'sync'] as const
type AgentsMode = (typeof AGENTS_MODES)[number]
export type { Trackers, TrackersPatch }
// host: the one whose gh or glab login it goes through; absent: a token.
type IssueView = { site: string; host?: string; set: true }
// What leaves serve: no secret value, only whether it is set.
export type TrackersView = {
  linear?: { set: true }
  jira?: { site: string; email: string; set: true }
  github?: IssueView
  gitlab?: IssueView
  repos: Record<string, RepoMap>
  agents: AgentsMode
}

const siteView = (x: { site: string; host?: string }) => ({
  site: x.site,
  ...(x.host !== undefined && { host: x.host }),
})
export const trackersView = (c: Trackers): TrackersView => ({
  ...(c.linear && { linear: { set: true } }),
  ...(c.jira && { jira: { site: c.jira.site, email: c.jira.email, set: true } }),
  ...(c.github && { github: { ...siteView(c.github), set: true } }),
  ...(c.gitlab && { gitlab: { ...siteView(c.gitlab), set: true } }),
  repos: c.repos ?? {},
  agents: c.agents ?? 'relay',
})

export const hasTracker = (c: Trackers | SyncedTrackers) => TRACKERS.some((x) => c[x])
const loginAt = (x: { site: string; host?: string }, name: string) => {
  const v = siteView(x)
  if (v.host === name) return { ...v, host: '' }
  return v.host === '' ? { ...v, host: 'the hub' } : v // a hub's own login, as its member is told: not the member's
}
// The host whose login a tracker goes through ('': this one); undefined: its own key or token.
export const loginHost = (c: Trackers | SyncedTrackers, x: Tracker): string | undefined => {
  const t = c[x]
  return t && 'host' in t ? t.host : undefined
}
export const signsIn = (c: Trackers | SyncedTrackers, x: Tracker) => loginHost(c, x) !== undefined
// What a host keeps of the client's trackers (tracker.sync): no token. tokenOf's go apart, as secrets (TRACKER_SECRETS).
// name: the host's; one that signs in there has host '' (its own login), one that signs in elsewhere that host's name.
export const syncedOf = (c: Trackers, name: string): SyncedTrackers => ({
  ...(c.linear && { linear: {} }),
  ...(c.jira && { jira: { site: c.jira.site, email: c.jira.email } }),
  ...(c.github && { github: loginAt(c.github, name) }),
  ...(c.gitlab && { gitlab: loginAt(c.gitlab, name) }),
  ...(c.repos && Object.keys(c.repos).length && { repos: c.repos }),
})
// before 0.13.0: c for a hostd without the issue trackers; undefined: it has none.
export const withoutIssues = (c: Trackers): Trackers | undefined => {
  const { github, gitlab, repos, ...rest } = c,
    own = Object.entries(repos ?? {}),
    kept = own.filter(([, m]) => !ISSUE_PREFIX[m.tracker])
  return github || gitlab || kept.length < own.length ? { ...rest, repos: Object.fromEntries(kept) } : undefined
}
export const tokenOf = (c: Trackers): Record<Tracker, string | undefined> => ({
  linear: c.linear?.apiKey,
  jira: c.jira?.token,
  github: c.github?.token,
  gitlab: c.gitlab?.token,
})
// The two back in one, on the host: a tracker without its token is left out.
export const withTokens = (t: SyncedTrackers, token: (x: Tracker) => string | undefined): Trackers => {
  const of = (x: Tracker) => (t[x] ? token(x) : undefined),
    [linear, jira, github, gitlab] = [of('linear'), of('jira'), of('github'), of('gitlab')]
  return {
    ...(linear && { linear: { apiKey: linear } }),
    ...(t.jira && jira && { jira: { ...t.jira, token: jira } }),
    ...(t.github
      && (t.github.host !== undefined ? { github: t.github } : github && { github: { ...t.github, token: github } })),
    ...(t.gitlab
      && (t.gitlab.host !== undefined ? { gitlab: t.gitlab } : gitlab && { gitlab: { ...t.gitlab, token: gitlab } })),
    ...(t.repos && { repos: t.repos }),
  }
}
export const TRACKER_NAME: Record<Tracker, string> = {
  linear: 'Linear',
  jira: 'Jira',
  github: 'GitHub Issues',
  gitlab: 'GitLab Issues',
}
// The field of a repo's map that names its tracker's part: a Linear team, a Jira project.
// An issue tracker's part is the repo itself: none.
export const TRACKER_SCOPE: Partial<Record<Tracker, 'team' | 'project'>> = { linear: 'team', jira: 'project' }

// The key prefixes the trackers use (ENG of ENG-12, not patch-1, SHA-256 or UTF-8): a listed ticket's, or a mapped
// Linear team's or Jira project's (a done ticket is no longer listed).
export const prefixOf = (key: string) => key.split('-')[0]!
// A tracker whose issues are numbered in each repo: the prefix duckdock gives their keys. The others' keys are unique.
export const ISSUE_TRACKERS = ['github', 'gitlab'] as const satisfies readonly Tracker[]
export type IssueTracker = (typeof ISSUE_TRACKERS)[number]
export const ISSUE_PREFIX: Partial<Record<Tracker, string>> = { github: 'GH', gitlab: 'GL' }
// The site each is on unless the human names another.
export const ISSUE_SITE: Record<IssueTracker, string> = { github: 'https://github.com', gitlab: 'https://gitlab.com' }
// Another repo's issue as a relation names it (owner/repo#5): shown and opened at its url, never read or written here.
export const otherRepo = (key: string) => key.includes('#')
// The key prefix of a mapped repo's tickets, upper case; undefined: the mapping names no team or project.
export const prefixOfMap = (m: RepoMap) => {
  const f = TRACKER_SCOPE[m.tracker]
  return ISSUE_PREFIX[m.tracker] ?? (f && m[f]?.toUpperCase())
}
// The issue tracker whose keys have key's prefix.
export const issueTracker = (key: string) => TRACKERS.find((x) => ISSUE_PREFIX[x] === prefixOf(key))
// A key with the repo it needs, and the two as one id: what tells tickets apart wherever several repos' meet.
export type TicketAt = Pick<Ticket, 'key' | 'repo'>
export const ticketId = (t: TicketAt) => (t.repo ? `${t.repo}#${t.key}` : t.key)
export const parseTicketId = (id: string): TicketAt => {
  const at = id.lastIndexOf('#')
  return at < 0 ? { key: id } : { repo: id.slice(0, at), key: id.slice(at + 1) }
}
export const ticketAt = (key: string, tracker: Tracker | undefined, repo: string | null | undefined): TicketAt =>
  tracker && ISSUE_PREFIX[tracker] && repo ? { key, repo } : { key }
// A key as a repo's text, branch or factory item names it: its listed ticket's, else its tracker's by the map or prefix.
export const ticketIn = (
  key: string,
  repo: string | null | undefined,
  listed: readonly Ticket[] = [],
  map?: RepoMap,
): TicketAt => {
  const own = listed.find((x) => x.key === key)
  if (own) return { key, ...(own.repo && { repo: own.repo }) }
  // a Linear team or a Jira project may be named GH or GL: its listed tickets say so
  const team = listed.some((x) => !x.repo && prefixOf(x.key) === prefixOf(key))
  return ticketAt(key, map?.tracker ?? (team ? undefined : issueTracker(key)), repo)
}
export const ticketPrefixes = (tickets: Iterable<Pick<Ticket, 'key'>>, repos: Record<string, RepoMap> = {}) =>
  new Set([...[...tickets].map((x) => prefixOf(x.key)), ...Object.values(repos).flatMap((m) => prefixOfMap(m) ?? [])])

// Before 0.9.0 factory chats kept the run key only in their branch.
export function sessionTicket(
  s: Pick<Session, 'workspace' | 'factoryKey'> & Partial<Pick<Session, 'kind' | 'reviewOf'>>,
) {
  return (
    s.factoryKey
    ?? (s.kind === 'role' || s.kind === 'builder' || (s.kind === 'reviewer' && !s.reviewOf)
      ? keyOf(s.workspace.branch)
      : s.workspace.ticket?.key)
  )
}

export function sessionTracker(s: Parameters<typeof sessionTicket>[0], key = sessionTicket(s)) {
  const link = s.workspace.ticket
  return !s.factoryKey && link && link.key === key?.toUpperCase() ? link.tracker : undefined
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
// The items of the list under a text's "Acceptance criteria" heading: what the factory's reviewer checks one by one.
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

// A ticket's kind of work for the factory: its description's first "Kind: <name>" line outside fenced code. None is needed:
// the foreman says it (factory-foreman.ts), else it is code.
export const kindOfBody = (body: string) => /^Kind:[ \t]*(\S+)[ \t]*$/m.exec(unfenced(body))?.[1]

// A blocker's ticket no longer holds its dependent back: done or canceled.
export const blockerCleared = (t: Pick<Ticket, 'category'>) => t.category === 'done' || t.category === 'canceled'
export const ticketOpen = (t: Pick<Ticket, 'category'>) => t.category === 'todo' || t.category === 'started' // to do or under way

// readyRowOf's onLine for the key's item: its place while on the line and not at the gate (the human's go there takes
// it on); "report" for one a role accepted the human has yet to see (factory.enqueue refuses both); "" free.
export const onLineOf = (
  i?: (Standing & { hold?: unknown } & ({ report: boolean | number } | { waits: readonly Wait[] })) | null,
) =>
  i && !isOffLine(placeOf(i)) && !atGate(placeOf(i))
    ? placeOf(i)
    : i && ('report' in i ? i.report : waitOf(i, 'report'))
      ? 'report'
      : ''

// A red fact that keeps a ticket off the line. Blockers are waited for, a kind is found, and the foreman writes criteria.
export const stopsReady = (f: FactoryFact) => f.id !== 'blockers' && f.id !== 'kind' && !f.writes
// A ticket's readiness for the factory line (protocol.ts FactoryReadyRow), the factory's blocks left to hostd: kinds,
// the project's; onLine: its key's place on the line, "report", or "" (free); factory: why E8 fails, "" it holds;
// writes: the project's foreman has a model, which writes the criteria that a ticket lacks.
export function readyRowOf(
  v: Pick<TicketView, 'ticket' | 'body' | 'comments' | 'blockedBy' | 'blocks' | 'related' | 'children'>,
  kinds: string[],
  onLine: string,
  factory = '',
  writes = true,
): FactoryReadyRow {
  const n = acceptanceOf(v.body).length,
    kind = kindOfBody(v.body) ?? null,
    open = ticketOpen(v.ticket)
  const links = (v.blockedBy ?? []).filter((x) => !blockerCleared(x))
  const facts: FactoryFact[] = [
    { id: 'tracker', ok: true, detail: v.ticket.tracker },
    { id: 'factory', ok: !factory, detail: factory },
    { id: 'open', ok: open, detail: v.ticket.state || v.ticket.category },
    { id: 'criteria', ok: n > 0, detail: String(n), ...(!n && writes && { writes: true as const }) },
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
    ready: facts.every((f) => f.ok || !stopsReady(f)),
  }
}

// The first line of the factory's status comment on a ticket (statusText): the brief leaves that comment out.
export const STATUS_HEAD = (key: string) => `duckdock factory: ${key}'s status (this comment is edited as it goes)`

export function draftOf(
  v: Pick<TicketView, 'ticket' | 'body' | 'comments' | 'blockedBy' | 'blocks' | 'related'>,
): string {
  const head = STATUS_HEAD(v.ticket.key)
  const cs = v.comments
    .filter((c) => !c.body.trimStart().startsWith(head))
    .slice(-5)
    .map((c) => `${c.author} (${c.createdAt.slice(0, 10)}):\n${c.body.trim()}`)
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
      '   Goal / Context / an `## Acceptance criteria` heading with its list of checks / Out of scope.',
      '4. All of this is your plan. Once I approve it, create them with one ticket_create call'
        + (v ? ` (parent ${v.ticket.key})` : ' (the epic first, epic: true)')
        + ", each item's blockers in its blockedBy (and relates where useful), not in its body.",
    ].join('\n'),
  ].join('\n\n')
}
