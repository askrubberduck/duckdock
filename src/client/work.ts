import { originKey, type PullRequest, type Result, type Session, type Workspace } from '../protocol.ts'
// The Work board's model: one card per work item across every host and project, derived from what the client already
// polls (workspaces and chats, pr.list per project, ticket listings per origin) plus usage.byBranch. A work item is a
// ticket key: its ticket, the workspaces linked to it and their PRs. A workspace or PR naming no key is a card
// of its own (unlinked). No manual status: the column follows the data.
import {
  keyOf,
  prefixOf,
  ticketAt,
  ticketId,
  ticketIn,
  ticketPrefixes,
  type RepoEntry,
  type Ticket,
  type TicketAt,
  type TicketList,
} from '../tickets-shared.ts'
import { prOf } from './prs.ts'
import { peekLists } from './scope.ts'
import { groups, originOf, type Group } from './sidebar.ts'
import { waits } from './store.ts'
import type { HostState } from './types.ts'

// In order: a card stands in the furthest one any of its workspaces or PRs reached.
export const COLUMNS = ['backlog', 'progress', 'needs', 'review', 'merged'] as const
export type Column = (typeof COLUMNS)[number]
// How the project was found. fixed: a workspace's (or a PR's repo, an issue's own); suggested: the one mapped project (Trackers.repos
// has its origin) whose listing has the ticket; ambiguous: several do; none: no mapped one does. An unmapped project
// lists every ticket of mine, so its listing proves nothing.
type Rule = 'fixed' | 'suggested' | 'ambiguous' | 'none'
export interface WorkWs {
  host: HostState
  ws: Workspace
  sessions: Session[]
  pr?: PullRequest
}
export interface Card extends TicketAt {
  id: string // ticketId: two repos' GH-12 are two cards, two trackers' ENG-1 too; unlinked: its key
  key: string // the ticket key; unlinked: "ws:host/id" or "pr:group#number"
  ticket?: Ticket
  rule: Rule
  projects: Group[] // fixed, suggested: its one (a fixed card's workspaces may span several); ambiguous: the candidates
  workspaces: WorkWs[]
  prs: PullRequest[] // open first, then merged, newest first
  column: Column
  // usage.byBranch over every branch naming the key, every host; undefined: none recorded, or an issue's or a key of
  // two cards (a row names neither repo nor tracker)
  costUsd?: number
  turns?: number
  estimated?: boolean // some turn priced from the table
  unpriced?: boolean // some turn without a price: costUsd is a lower bound
}
type ByBranch = Result<'usage.byBranch'>
// The host a card's PR and ticket links go through: its first workspace's, else a connected one of its project's.
export const cardHost = (c: Card) =>
  c.workspaces[0]?.host.name ?? c.projects.flatMap((g) => g.on).find(({ h }) => h.connected)?.h.name

const rank = (c: Column) => COLUMNS.indexOf(c)
// A live workspace without its PR in review: a chat waiting for the human (waits) or failed, or every chat done with commits on the branch
// (uncommitted edits alone are not done) → needs you; else in progress. Archived: none.
function wsColumn(w: WorkWs): Column | undefined {
  if (w.ws.archivedAt) return undefined
  if (w.sessions.some((s) => waits(s) || s.status === 'error')) return 'needs'
  return !w.pr && (w.ws.diff?.ahead ?? 0) > 0 && w.sessions.every((s) => s.status === 'idle') ? 'needs' : 'progress'
}

// prs: the lists domain's ("host/projectId"); tickets: its tickets (by origin); repos: Trackers.repos (by originKey, as
// the lists domain's repos, as ticketOf and ticket-links.ts read it); usage:
// every host's usage.byBranch rows.
export function workCards(
  hosts: HostState[],
  prs: Record<string, Result<'pr.list'>>,
  tickets: Record<string, TicketList>,
  repos: Record<string, RepoEntry> = peekLists().repos,
  usage: ByBranch = [],
): Card[] {
  const gs = groups(hosts),
    groupOf = new Map(gs.flatMap((g) => g.on.map(({ h, p }) => [`${h.name}/${p.id}`, g] as const)))
  // A repo on two hosts lists its PRs twice: one list per project, by number.
  const prsOf = new Map(
    gs.map((g) => [
      g,
      [...new Map(g.on.flatMap(({ h, p }) => prs[`${h.name}/${p.id}`]?.prs ?? []).map((x) => [x.number, x])).values()],
    ]),
  )
  const cards = new Map<string, Card>()
  const card = (at: TicketAt) => {
    const id = ticketId(at)
    return (
      cards.get(id)
      ?? cards.set(id, { ...at, id, rule: 'none', projects: [], workspaces: [], prs: [], column: 'backlog' }).get(id)!
    )
  }
  const fix = (c: Card, g: Group) => ((c.rule = 'fixed'), c.projects.includes(g) || c.projects.push(g))
  const all = new Map<string, Ticket>()
  for (const l of Object.values(tickets)) for (const x of l.tickets) if (!all.has(ticketId(x))) all.set(ticketId(x), x)
  // A key counts with a prefix the trackers use (ticketPrefixes), so a branch of a done ticket still links.
  const prefixes = ticketPrefixes(all.values(), repos)
  const listedIn = (g: Group) => g.on.flatMap(({ p }) => (p.approvedOrigin && tickets[p.approvedOrigin]?.tickets) || [])
  const keyIn = (branch: string | null, g: Group) => {
    const k = keyOf(branch),
      repo = originOf(g)
    return k && prefixes.has(prefixOf(k)) ? ticketIn(k, repo, repos, listedIn(g), all.values()) : undefined
  }
  const used = new Set<PullRequest>()
  for (const h of hosts)
    for (const ws of h.workspaces) {
      const g = groupOf.get(`${h.name}/${ws.projectId}`)
      if (!g) continue
      const pr = prOf(prsOf.get(g)!, ws.branch, ws.createdAt),
        of = h.workspaces.find((w) => w.id === ws.parent) ?? ws, // a task's worktree: its PR is on the task's card
        at = groupOf.get(`${h.name}/${of.projectId}`) ?? g
      const c = card(
        of.ticket ? ticketAt(of.ticket.key, of.ticket.tracker, originOf(at)) : { key: `ws:${h.name}/${of.id}` },
      )
      fix(c, g)
      if (of === ws)
        c.workspaces.push({
          host: h,
          ws,
          sessions: h.sessions.filter((s) => s.workspace.id === ws.id),
          ...(pr && { pr }),
        })
      if (pr && !used.has(pr)) (used.add(pr), c.prs.push(pr))
    }
  // PRs no workspace has (closed ones are no work): their key's card, else their own.
  for (const g of gs)
    for (const pr of prsOf.get(g)!) {
      if (used.has(pr) || pr.state === 'closed') continue
      const c = card(keyIn(pr.head, g) ?? { key: `pr:${g.key}#${pr.number}` })
      fix(c, g)
      c.prs.push(pr)
    }
  for (const x of all.values()) card(ticketAt(x.key, x.tracker, x.repo)).ticket = x
  // The mapped projects listing each ticket.
  const listing = (g: Group) =>
    new Set(
      g.on.flatMap(({ p }) =>
        p.approvedOrigin && repos[originKey(p.approvedOrigin) ?? '']
          ? (tickets[p.approvedOrigin]?.tickets.map(ticketId) ?? [])
          : [],
      ),
    )
  const lists = gs.map((g) => [g, listing(g)] as const).filter(([, s]) => s.size)
  const cost = new Map<string, { costUsd: number; turns: number; estimated: boolean; unpriced: boolean }>()
  for (const r of usage) {
    const k = keyOf(r.branch)
    if (!k) continue
    const x = cost.get(k) ?? cost.set(k, { costUsd: 0, turns: 0, estimated: false, unpriced: false }).get(k)!
    x.costUsd += r.costUsd
    x.turns += r.turns
    x.estimated ||= r.estimated
    x.unpriced ||= r.unpriced
  }
  const cardsOf = new Map<string, number>()
  for (const c of cards.values()) cardsOf.set(c.key, (cardsOf.get(c.key) ?? 0) + 1)
  for (const c of cards.values()) {
    if (c.rule !== 'fixed' && c.repo) for (const g of gs) if (originOf(g) === c.repo) fix(c, g)
    if (c.rule !== 'fixed' && c.ticket) {
      c.projects = lists.filter(([, s]) => s.has(c.id)).map(([g]) => g)
      c.rule = c.projects.length === 1 ? 'suggested' : c.projects.length ? 'ambiguous' : 'none'
    }
    c.prs.sort(
      (a, b) =>
        Number(b.state === 'open') - Number(a.state === 'open')
        || (b.mergedAt ?? b.updatedAt).localeCompare(a.mergedAt ?? a.updatedAt),
    )
    const cols = [
      ...c.workspaces.map(wsColumn),
      ...c.prs.map((p): Column => (p.state === 'merged' ? 'merged' : 'review')),
    ].filter((x) => x !== undefined)
    c.column = cols.reduce((a, b) => (rank(b) > rank(a) ? b : a), 'backlog')
    if (!c.repo && cardsOf.get(c.key) === 1) Object.assign(c, cost.get(c.key))
  }
  // Only archived workspaces, no listed ticket, no PR: done, nothing to show.
  return [...cards.values()].filter((c) => c.ticket || c.prs.length || c.workspaces.some((w) => !w.ws.archivedAt))
}

// A card dropped on a column: the action that makes the data put it there (the column still follows the data).
export function dropAct(c: Card, to: Column): 'start' | 'merge' | 'archive' | undefined {
  if (c.column === 'backlog' && to === 'progress' && c.ticket) return 'start'
  const open = c.prs.filter((p) => p.state === 'open')
  if (c.column === 'review' && to === 'merged' && open.length === 1 && !open[0]!.draft) return 'merge' // a draft can't merge
  if (
    (c.column === 'progress' || c.column === 'needs')
    && to === 'backlog'
    && c.workspaces.some((w) => !w.ws.archivedAt)
  )
    return 'archive'
}

// Off the board (its page still has it): a done or canceled ticket with no live workspace and no PR. An open one whose
// workspaces are all archived stays, in Backlog.
export const closed = (c: Card) =>
  !c.prs.length
  && !c.workspaces.some((w) => !w.ws.archivedAt)
  && (c.ticket?.category === 'done' || c.ticket?.category === 'canceled')

// The text filter: key, title, branches, #PR.
export const matches = (c: Card, q: string) => {
  q = q.trim().toLowerCase()
  return (
    !q
    || [
      c.key,
      c.ticket?.title,
      ...c.workspaces.flatMap((w) => [w.ws.branch, w.ws.label, w.ws.name, ...w.sessions.map((s) => s.title)]),
      ...c.prs.flatMap((p) => [`#${p.number}`, p.title, p.head]),
    ].some((x) => x?.toLowerCase().includes(q))
  )
}
