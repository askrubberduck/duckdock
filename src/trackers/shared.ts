// The tickets' types and pure helpers, apart from trackers/tickets.ts so the app bundles them without the trackers' clients and
// their response schemas (zod).
import {
  type Session,
  type FactoryFact,
  type FactoryReadyRow,
  type SyncedTrackers,
  type Trackers,
  type TrackersPatch,
  placeOf,
  atGate,
  isOffLine,
  originKey,
  type Standing,
} from '../protocol.ts'

export const TRACKERS = ['linear', 'jira', 'github', 'gitlab'] as const
export type TrackerKind = (typeof TRACKERS)[number]
// A connected tracker by its id, which names its kind: several of one kind may be set up. jira-x7k2ab is one the human
// added; the bare kind is the only one of it that a client before 0.17.0 could set. An id is never given twice: a
// repo's map or a linked ticket of a removed one must not reach another account.
export type Tracker = TrackerKind | `${TrackerKind}-${string}`
const TRACKER_ID = new RegExp(`^(${TRACKERS.join('|')})(-[a-z0-9]{1,16})?$`)
export const isTracker = (v: unknown): v is Tracker => typeof v === 'string' && TRACKER_ID.test(v)
export const kindOf = (x: Tracker) => x.split('-')[0] as TrackerKind
export const newTracker = (kind: TrackerKind): Tracker => `${kind}-${crypto.randomUUID().slice(0, 8)}`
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
// A tracker's teams or projects: a repo's map names one by its key.
export type TicketParts = { key: string; name: string }[]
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
// The parent of a create's items that is none of them: a ticket there already.
export const outerParent = (items: { ref: string; parent?: string }[]) =>
  items.map((x) => x.parent).find((x) => x && !items.some((y) => y.ref === x))
// A status a ticket can move to (statuses): id is the tracker's own (Linear's state, Jira's transition).
export interface Status {
  id: string
  name: string
  category: Category
}
// unset: no tracker is set up; unmapped: there are, and the repo names none of them.
export interface TicketList {
  tickets: Ticket[]
  error?: string
  unset?: true
  unmapped?: true
  fetchedAt: number
}

// repos: optional filters keyed by originKey(Project.origin). agents: how the hosts' agents reach the
// trackers (client/hosts/conn.ts): not at all, relayed through this client, or with the tokens synced to each host.
// name: the human's for a tracker, its id aside; absent: its own (trackerName).
// scope: whose tickets list; absent: mine only, free: mine and unassigned, all: anyone's. jql overrides it.
// Trackers (the file) and TrackersPatch (trackers.set's) are schema/settings.ts's.
export type RepoEntry = NonNullable<SyncedTrackers['repos']>[string]
type OneMap<T> = T extends readonly (infer M)[] ? M : T
export type RepoMap = OneMap<RepoEntry>
// A saved mapping: one tracker as an object, several as a list. Callers read maps, never the stored shape.
export const mapsOf = (e?: RepoEntry | null): RepoMap[] => (!e ? [] : Array.isArray(e) ? e : [e])
// The maps of the repo at origin (Project.origin).
export const mapsAt = (repos: Record<string, RepoEntry> | undefined, origin: string | null | undefined) =>
  mapsOf(repos?.[originKey(origin ?? '') ?? ''])
export const entryOf = (ms: readonly RepoMap[]): RepoEntry | null =>
  !ms.length ? null : ms.length === 1 ? ms[0]! : [...ms]
export const AGENTS_MODES = ['off', 'relay', 'sync'] as const
export type { Trackers, TrackersPatch }
// What a table by tracker holds for each: its kind's.
export type ByTracker<T> = T & { [K in keyof T & TrackerKind as `${K}-${string}`]?: T[K] }
type Shown<T> = Omit<T, 'apiKey' | 'token'> & { set: true }
// What leaves serve: no secret value, only whether it is set.
export type TrackersView = ByTracker<{ [K in TrackerKind]?: Shown<NonNullable<Trackers[K]>> }>
  & Required<Pick<Trackers, 'repos' | 'agents'>>

// The trackers that are set, in their kinds' order.
export const configured = (c: object) =>
  Object.keys(c)
    .filter(isTracker)
    .sort((a, b) => TRACKERS.indexOf(kindOf(a)) - TRACKERS.indexOf(kindOf(b)))

export const TRACKER_NAME: Record<TrackerKind, string> = {
  linear: 'Linear',
  jira: 'Jira',
  github: 'GitHub Issues',
  gitlab: 'GitLab Issues',
}
// What the human calls a tracker: its name, else its kind, a Jira with its site's.
export const trackerName = (
  c: ByTracker<Partial<Record<TrackerKind, { name?: string; site?: string }>>>,
  x: Tracker,
): string => {
  const own = c[x],
    kind = TRACKER_NAME[kindOf(x)]
  const at = kindOf(x) === 'jira' && own?.site && URL.parse(own.site)?.hostname.split('.')[0]
  return own?.name ?? (at ? `${kind} · ${at}` : kind)
}
// The field of a repo's map that names its tracker's part: a Linear team, a Jira project.
// An issue tracker's part is the repo itself: none.
export const TRACKER_SCOPE: Partial<Record<TrackerKind, 'team' | 'project'>> = { linear: 'team', jira: 'project' }

type Parted = { tracker: Tracker; team?: string; project?: string }
// The team or project a map names.
export const partOf = (m: Parted) => {
  const f = TRACKER_SCOPE[kindOf(m.tracker)]
  return f && m[f]
}

// The key prefixes the trackers use (ENG of ENG-12, not patch-1, SHA-256 or UTF-8): a listed ticket's, or a mapped
// Linear team's or Jira project's (a done ticket is no longer listed).
export const prefixOf = (key: string) => key.split('-')[0]!
// A tracker whose issues are numbered in each repo: the prefix duckdock gives their keys. The others' keys are unique.
export const ISSUE_TRACKERS = ['github', 'gitlab'] as const satisfies readonly TrackerKind[]
export type IssueTracker = (typeof ISSUE_TRACKERS)[number]
type IssueId = IssueTracker | `${IssueTracker}-${string}`
export const isIssueTracker = (x: Tracker): x is IssueId => ISSUE_TRACKERS.some((y) => y === kindOf(x))
export const ISSUE_PREFIX: Partial<Record<TrackerKind, string>> = { github: 'GH', gitlab: 'GL' }
// The site each is on unless the human names another.
export const ISSUE_SITE: Record<IssueTracker, string> = { github: 'https://github.com', gitlab: 'https://gitlab.com' }
// Another repo's issue as a relation names it (owner/repo#5): shown and opened at its url, never read or written here.
export const otherRepo = (key: string) => key.includes('#')
// The key prefix of a mapped repo's tickets, upper case; undefined: the mapping names no team or project.
export const prefixOfMap = (m: Parted) =>
  ISSUE_PREFIX[kindOf(m.tracker)] ?? (partOf(m)?.trim().toUpperCase() || undefined)
// Maps that own this key: an exact prefix wins. A map without a prefix owns any key only when none has that prefix.
export const mapsForKey = (ms: readonly RepoMap[], key: string) => {
  const exact = ms.filter((m) => prefixOfMap(m) === prefixOf(key))
  return exact.length ? exact : ms.filter((m) => !prefixOfMap(m))
}
// The trackers a key at repo can be on: those the repo maps for it; else the one that some repo maps by the key's own team
// or project (a key named in another repo's text or chat); else the repo's others: another project of the same Jira. An
// issue tracker has its own keys alone, and an issue's number is its repo's: no other repo's map says whose it is.
export const ownersOf = (
  repos: Record<string, RepoEntry> | undefined,
  repo: string | null | undefined,
  key: string,
): Tracker[] => {
  const ms = mapsOf(repos?.[repo ?? '']),
    hits = mapsForKey(ms, key),
    issue = issueTracker(key)
  if (hits.length) return hits.map((m) => m.tracker)
  const far = new Set(
    (issue ? [] : Object.values(repos ?? {}))
      .flatMap(mapsOf)
      .flatMap((m) => (prefixOfMap(m) === prefixOf(key) ? [m.tracker] : [])),
  )
  if (far.size === 1) return [...far]
  return ms.map((m) => m.tracker).filter((x) => !isIssueTracker(x) || kindOf(x) === issue)
}
// The issue tracker whose keys have key's prefix.
export const issueTracker = (key: string) => ISSUE_TRACKERS.find((x) => ISSUE_PREFIX[x] === prefixOf(key))
// What tells a ticket from every other: an issue's number is its repo's, another key its tracker's. Neither: nothing
// says whose the key is.
export type TicketAt = Pick<Ticket, 'key' | 'repo'> & { tracker?: Tracker }
export const ticketId = ({ key, repo, tracker }: TicketAt) => [repo ?? tracker ?? [], key].flat().join('#')
export const parseTicketId = (id: string): TicketAt => {
  const at = id.lastIndexOf('#'),
    where = id.slice(0, Math.max(at, 0)),
    key = id.slice(at + 1)
  return { key, ...(isTracker(where) ? { tracker: where } : where && { repo: where }) }
}
export const ticketAt = (key: string, tracker: Tracker | undefined, repo: string | null | undefined): TicketAt =>
  !tracker ? { key } : !isIssueTracker(tracker) ? { key, tracker } : repo ? { key, repo, tracker } : { key }
// A key as a repo's text, branch or factory item names it. listed: the repo's own tickets; all: every repo's. Its
// tracker is the listed ticket's, else its prefix's in the repo's listing, else the one that the maps, the issues'
// prefix or, last, the other listings leave.
export const ticketIn = (
  key: string,
  repo: string | null | undefined,
  repos: Record<string, RepoEntry>,
  listed: readonly Ticket[] = [],
  all: Iterable<Ticket> = [],
): TicketAt => {
  const like = (x: Ticket) => prefixOf(x.key) === prefixOf(key),
    near = listed.find((x) => x.key === key) ?? listed.find(like)
  if (near) return ticketAt(key, near.tracker, repo)
  const only = (xs: Iterable<Tracker>) => ((s) => (s.size === 1 ? [...s][0] : undefined))(new Set(xs))
  return ticketAt(
    key,
    only(ownersOf(repos, repo, key))
      ?? issueTracker(key)
      ?? only([...all].flatMap((x) => (!x.repo && like(x) ? [x.tracker] : []))),
    repo,
  )
}
// Every listed ticket by its ticketId, the first listing's.
export const ticketsById = (lists: Iterable<Pick<TicketList, 'tickets'>>) => {
  const by = new Map<string, Ticket>()
  for (const l of lists) for (const x of l.tickets) if (!by.has(ticketId(x))) by.set(ticketId(x), x)
  return by
}
export const ticketPrefixes = (tickets: Iterable<Pick<Ticket, 'key'>>, repos: Record<string, RepoEntry> = {}) =>
  new Set([
    ...[...tickets].map((x) => prefixOf(x.key)),
    ...Object.values(repos).flatMap((e) => mapsOf(e).flatMap((m) => prefixOfMap(m) ?? [])),
  ])

export const sessionTicket = (s: Pick<Session, 'workspace' | 'factoryKey'>) => s.factoryKey ?? s.workspace.ticket?.key
// The workspace's link, where it is the chat's: a line chat's ticket is its item's.
export const sessionLink = (s: Parameters<typeof sessionTicket>[0]) =>
  (!s.factoryKey && s.workspace.ticket) || undefined
export function sessionTracker(s: Parameters<typeof sessionTicket>[0], key = sessionTicket(s)) {
  const link = sessionLink(s)
  return link && link.key === key?.toUpperCase() ? link.tracker : undefined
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

const CRITERIA_HEAD = /^\s*(#+\s*)?(\*\*|__)?acceptance criteria\s*:?\s*(\*\*|__)?\s*:?\s*$/i
const nextHead = (l: string) => /^\s*#/.test(l) || /^\s*(\*\*|__).+(\*\*|__):?\s*$/.test(l) // or a bold label ("**Out of scope**")
// The items of the list under a text's "Acceptance criteria" heading: what the factory's reviewer checks one by one.
// The heading may be a bold label ("**Acceptance criteria:**"), as the next one may be; a line before the list (its intro) is passed over, and the
// section ends at the next heading or, once the list began, the first line that is neither an item, blank nor indented
// (an item's own continuation). A task list's box ([ ], [x]) is no part of the item. A ticket's are its description's
// (body). Fenced code is no part of the text (an example of a ticket in a ticket).
const unfenced = (text: string) =>
  text.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '').replace(/^[ \t]*(```|~~~)[\s\S]*$/m, '') // one never closed: to the end
export function acceptanceOf(text: string): string[] {
  const lines = unfenced(text).split('\n')
  const at = lines.findIndex((l) => CRITERIA_HEAD.test(l))
  const own: string[] = []
  for (const l of at < 0 ? [] : lines.slice(at + 1)) {
    if (nextHead(l)) break
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(l)
    if (m) own.push(m[1]!.trim())
    else if (own.length && l.trim() && !/^\s/.test(l)) break // a line outside the list
  }
  return own
}

// A ticket's kind of work for the factory: its description's first "Kind: <name>" line outside fenced code. None is needed:
// the foreman says it (hostd/factory/foreman.ts), else it is code. One that is no kind of the project (Kind: owner) is no work
// for the line: the ticket stays off it (readOf).
export const kindOfBody = (body: string) => /^Kind:[ \t]*(\S+)[ \t]*$/m.exec(unfenced(body))?.[1]

// A description's lines, its first Kind line (kindAt) and its criteria section ([at, end): the heading to its list's
// end as acceptanceOf reads it, blank lines after it not its own), outside fenced code both; -1: none.
export function sectionsOf(body: string) {
  const lines = body.split('\n')
  let fence = '',
    kindAt = -1,
    at = -1,
    end = -1
  for (const [i, l] of lines.entries()) {
    const f = /^[ \t]*(```|~~~)/.exec(l)?.[1]
    if (f && (!fence || fence === f)) {
      fence = fence ? '' : f
      continue
    }
    if (fence) continue
    if (kindAt < 0 && /^Kind:[ \t]*\S+[ \t]*$/.test(l)) kindAt = i
    if (at < 0 && CRITERIA_HEAD.test(l)) at = i
  }
  if (at >= 0) {
    let items = 0
    for (end = at + 1; end < lines.length; end++) {
      const l = lines[end]!
      if (nextHead(l)) break
      if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(l)) items++
      else if (items && l.trim() && !/^\s/.test(l)) break
    }
    while (end > at + 1 && !lines[end - 1]!.trim()) end--
  }
  return { lines, kindAt, at, end }
}

// A blocker's ticket no longer holds its dependent back: done or canceled.
export const blockerCleared = (t: Pick<Ticket, 'category'>) => t.category === 'done' || t.category === 'canceled'
export const ticketOpen = (t: Pick<Ticket, 'category'>) => t.category === 'todo' || t.category === 'started' // to do or under way

// readyRowOf's onLine for the key's item: its place while on the line and not at the gate (the human's go there takes
// it on); "" free.
export const onLineOf = (i?: (Standing & { hold?: unknown; waits?: unknown }) | null) =>
  i && !isOffLine(placeOf(i)) && !atGate(placeOf(i)) ? placeOf(i) : ''

// A red fact that keeps a ticket off the line. Blockers are waited for, and the foreman writes what the ticket lacks.
export const stopsReady = (f: FactoryFact) => f.id !== 'blockers' && !f.writes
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
    { id: 'kind', ok: !!kind && kinds.includes(kind), detail: kind ?? '', ...(!kind && { writes: true as const }) },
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

// The new chat's draft: never sent by itself (ticket text is untrusted: the human reads it first).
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
