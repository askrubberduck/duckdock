// The sidebar's model: projects across hosts (one repo on several hosts is one project), what waits on each host.
import { originKey, type Project, type Session, type Workspace } from '../protocol.ts'
import { isSubchat, ofBot, parentOf, rowless, tabbed, withChecks } from './chat/children.ts'
import type { Space } from './spaces.ts'
import { chatMark, key, lastActive, type Mark, MARKS } from './store.ts'
import type { Client, HostState } from './types.ts'

// The projects of these hosts with origin's repo (project.match), by host; a host that fails has none.
export const matchOn = (call: Client['call'], hosts: string[], origin: string) =>
  Promise.all(
    hosts.map((host) =>
      call(host, 'project.match', { origin }).then(
        (ps) => ps.map((p) => ({ host, p })),
        () => [],
      ),
    ),
  ).then((hs) => hs.flat())

export interface Group {
  key: string
  name: string
  on: { h: HostState; p: Project }[]
}

// A git project is its approved origin (else git's); a repo without one and a plain folder are never merged across hosts.
function groupKey(host: string, p: Project) {
  const at = p.approvedOrigin ?? p.origin,
    o = p.git && at && originKey(at)
  return o ? `o:${o}` : `f:${host}:${p.path}`
}

// A git project group's originKey; null: a folder's (or a repo without an origin), never merged across hosts.
export const originOf = (g: Group) => (g.key.startsWith('o:') ? g.key.slice(2) : null)

// A host's projects as the human dragged them (Project.rank), the rest after in the host's order: the app's sidebar,
// its settings, the phone and the TUI all list them so. A folder that duckdock made for a bot or an automation is no
// project of the human's.
export const hostProjects = (h: Pick<HostState, 'projects'>) =>
  h.projects.filter((p) => !p.auto).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity))

// In host order (local first), each project where it first appears, each host's in hostProjects' order; only: just
// that host's, where each clone of one origin is a project of its own: the lowest id keeps the origin's key, the others
// take their folder's (an id never changes, so a key stays with its project when the human reorders them).
export function groups(hosts: HostState[], only?: string | null): Group[] {
  const m = new Map<string, Group>()
  for (const h of hosts) {
    if (only && h.name !== only) continue
    const keeper = new Map<string, string>()
    for (const p of only ? h.projects : []) {
      const k = groupKey(h.name, p),
        id = keeper.get(k)
      if (id === undefined || p.id < id) keeper.set(k, p.id)
    }
    for (const p of hostProjects(h)) {
      let k = groupKey(h.name, p)
      if (only && keeper.get(k) !== p.id) k = `f:${h.name}:${p.path}`
      if (!m.has(k)) m.set(k, { key: k, name: p.name, on: [] })
      m.get(k)!.on.push({ h, p })
    }
  }
  return [...m.values()]
}

// A project's workspaces on one host: the ones the human dragged by their rank (workspace.order), then the folder
// workspace (its main), then oldest first (sort is stable: hostd lists them by creation). Activity never changes it, so
// ⌘1…9 keep their targets.
export const wsOrder = (a: Workspace, b: Workspace) =>
  (a.rank ?? Infinity) - (b.rank ?? Infinity) || +(b.mode === 'folder') - +(a.mode === 'folder')

// Every chat of a live workspace is put away (Session.away): the workspace leaves the lists with them. A child goes with
// the chat it belongs to; one that asks shows in Needs you.
export const putAwayWs = (h: Pick<HostState, 'sessions'>, w: Workspace) => {
  const ss = w.archivedAt ? [] : h.sessions.filter((s) => s.workspace.id === w.id && !s.archivedAt && !parentOf(s))
  return ss.length > 0 && ss.every((s) => s.away)
}
// A group's workspaces from every host, in host order, each host's in wsOrder; groupWss: those with a row (rowless,
// putAwayWs).
const allWss = (g: Group) =>
  g.on.flatMap(({ h, p }) =>
    h.workspaces
      .filter((w) => w.projectId === p.id)
      .sort(wsOrder)
      .map((w) => ({ h, p, w })),
  )
export const groupWss = (g: Group) => allWss(g).filter(({ h, w }) => !rowless(h, w) && !putAwayWs(h, w))

// Quiet: nothing in the group but its folder workspaces, none of their chats marked (an archived one counts as nothing);
// a group in the chats layout (groupLayout on host, the current one): none of its chats marked. The sidebar folds a
// quiet project till the human opens it.
export const quiet = (g: Group, host: string | undefined, mark = chatMark) => {
  const chats = groupLayout(g, host) === 'chats'
  return (chats ? allWss : groupWss)(g).every(
    ({ h, w }) =>
      !!w.archivedAt
      || ((chats || w.mode === 'folder')
        && h.sessions.every((s) => s.workspace.id !== w.id || !!s.archivedAt || !mark(h.name, s))),
  )
}

// A group's layout (Project.layout) where its copies differ: the current host's copy's, else its first copy's (the
// human's 2026-11-18).
export const groupLayout = (g: Group, host: string | undefined) =>
  (g.on.find((x) => x.h.name === host) ?? g.on[0]!).p.layout

// A group's rows in the chats layout: every live chat of its live workspaces on every host, the pinned (pins:
// Shelf.chatPins) first, then the latest active; a checker only while it is the open chat (open: its key), right after the chat it
// checks, as in the tab bar. folder: the chat runs in its project's folder workspace (no branch label). A project with
// subchats on (Project.subchats) lists each live subchat (not an aside) right after its parent, as a checker is. It goes with a parent put away, unless it asks.
export function chatRows(g: Group, pins: string[] = [], open?: string | null, at = lastActive, mark = chatMark) {
  const rows = g.on.flatMap(({ h, p }) =>
    h.sessions.flatMap((s) => {
      const w = h.workspaces.find((x) => x.id === s.workspace.id) ?? s.workspace,
        k = key(h.name, s.id)
      return w.projectId === p.id
        && !w.archivedAt
        && !s.archivedAt
        && !s.away
        && !(isSubchat(s) && k !== open && !needs(mark(h.name, s)) && h.sessions.find((x) => x.id === s.parent)?.away)
        && (tabbed(s, k === open, pins.includes(k)) || (!!p.subchats && isSubchat(s) && !ofBot(h, s)))
        ? [{ h, p, w, s, key: k, folder: w.mode === 'folder' }]
        : []
    }),
  )
  const pinned = (r: (typeof rows)[number]) => +pins.includes(r.key)
  return withChecks(
    rows.sort((a, b) => pinned(b) - pinned(a) || at(b.h.name, b.s) - at(a.h.name, a.s)),
    (r) => r.s,
    (r) => r.key,
    (r) => {
      const of = parentOf(r.s)
      return of && key(r.h.name, of)
    },
  )
}

// The sidebar's shared "Archived" section: every group's archived workspaces and the archived chats (s) of its live
// workspaces, in one list, latest archived first; a chat in an archived workspace goes with its workspace. A group in
// the chats layout (chats) keeps its archived chats in its chat history instead (workspace.history).
export interface ArchivedRow {
  h: HostState
  p: Project
  w: Workspace
  at: number
  s?: Session
}
export const archivedRows = (gs: Group[], chats: (g: Group) => boolean = () => false): ArchivedRow[] =>
  gs
    .flatMap((g): ArchivedRow[] => [
      ...groupWss(g).flatMap((x) => (x.w.archivedAt ? [{ ...x, at: x.w.archivedAt }] : [])),
      ...(chats(g) ? [] : g.on).flatMap(({ h, p }) =>
        h.sessions.flatMap((s) => {
          const w = h.workspaces.find((x) => x.id === s.workspace.id) ?? s.workspace
          return s.archivedAt && w.projectId === p.id && !w.archivedAt ? [{ h, p, w, s, at: s.archivedAt }] : []
        }),
      ),
    ])
    .sort((a, b) => b.at - a.at)

// "Needs you": every chat asking or failed, in that order (MARKS'), latest activity first within, then those back at
// their term (Session.back), the latest first; only: just that host's.
// An unread reply is not a need: its workspace's row goes bold instead. A bot's asks show on its own row (bots/helpers.ts).
const needs = (m?: Mark) => m === 'input' || m === 'error'
const NEEDS = MARKS.filter(needs)
export function chatsNeedYou(hosts: HostState[], only?: string | null, mark = chatMark, at = lastActive) {
  const all = hosts
    .filter((h) => !only || h.name === only)
    .flatMap((h) => h.sessions.filter((s) => !ofBot(h, s)).map((s) => ({ h, s, m: mark(h.name, s), t: at(h.name, s) })))
  const asking = NEEDS.flatMap((m) => all.filter((x) => x.m === m).sort((a, b) => b.t - a.t)),
    back = all.filter((x) => x.s.back && !asking.includes(x)).sort((a, b) => b.s.back! - a.s.back!)
  return [...asking, ...back.map((x) => ({ ...x, m: 'back' as const }))].flatMap(({ h, s, m }) => {
    const w = h.workspaces.find((x) => x.id === s.workspace.id) ?? s.workspace,
      p = h.projects.find((x) => x.id === w.projectId)
    return p && !w.archivedAt && !s.archivedAt ? [{ h, p, w, s, m: m! }] : []
  })
}

// The chats that the human put away on the host: snoozed ones by their time, those that wait for an event after them;
// done ones, the latest first. One in an archived workspace is in the archive.
export function putAwayRows(h: HostState | undefined) {
  const all = (h?.sessions ?? []).flatMap((s) => {
    const w = h!.workspaces.find((x) => x.id === s.workspace.id) ?? s.workspace,
      p = h!.projects.find((x) => x.id === w.projectId)
    return s.away && p && !w.archivedAt && !s.archivedAt ? [{ h: h!, p, w, s, away: s.away }] : []
  })
  const at = ({ until }: (typeof all)[number]['away']) => (typeof until === 'number' ? until : Infinity)
  return {
    later: all
      .filter((x) => x.away.until !== undefined)
      .sort((a, b) => (at(a.away) === at(b.away) ? a.away.at - b.away.at : at(a.away) - at(b.away))),
    done: all.filter((x) => x.away.until === undefined).sort((a, b) => b.away.at - a.away.at),
  }
}
export type AwayRow = ReturnType<typeof putAwayRows>['later'][number]

// A workspace's hover card's chat: its most urgent (MARKS' order), else its latest.
export function urgentChat(host: string, ss: Session[]) {
  const rank = (s: Session) => {
    const m = chatMark(host, s)
    return m ? MARKS.indexOf(m) : MARKS.length
  }
  return [...ss].sort((a, b) => rank(a) - rank(b) || lastActive(host, b) - lastActive(host, a))[0]
}

// The host's chats in Needs you, asking first (chatsNeedYou's order): the switcher's counts; the first is the one to open.
export const waitingOf = (h: HostState, mark = chatMark, at = lastActive) => chatsNeedYou([h], null, mark, at)

// The current host: the open workspace's (however it was opened, a restore too), else the pref's while configured, else local, else
// (local off) the first.
export const currentHost = (hosts: HostState[], open: string | undefined, pref: string | undefined) =>
  hosts.find((h) => h.name === open)
  ?? hosts.find((h) => h.name === pref)
  ?? hosts.find((h) => h.name === 'local')
  ?? hosts[0]

// Switching to h opens its first waiting chat (an asking one first), else its last workspace, else its first, else
// nothing; never a workspace without a row (rowless).
export function landing(h: HostState, last: string | undefined, mark = chatMark, at = lastActive) {
  const x = waitingOf(h, mark, at)[0]
  if (x) return { ws: x.w.id, chat: x.s }
  const ws = h.workspaces.filter((w) => !w.archivedAt && !rowless(h, w))
  return { ws: (ws.find((w) => w.id === last) ?? ws[0])?.id }
}

// The group as it is on every host (g may be one host's view of it, or its second clone's row): where "Add to host"
// need not offer.
export const everywhere = (hosts: HostState[], g: Group) =>
  groups(hosts).find((x) => x.on.some((y) => y.h.name === g.on[0]!.h.name && y.p.id === g.on[0]!.p.id)) ?? g

// Where "Add to host…" clones, as the move dialog does.
export const cloneDir = (name: string) => `~/code/${name}`

// Set the group's project up on host: a clone of its origin into path (default: cloneDir of its name), or null when
// there is none to clone (the caller asks for a folder there instead).
export function addToHost(call: Client['call'], g: Group, host: string, path?: string): Promise<Project> | null {
  const src = g.on.find((x) => x.p.git && x.p.approvedOrigin)?.p // the repository approved, not an agent's set-url
  return src ? call(host, 'project.clone', { url: src.approvedOrigin!, path: path ?? cloneDir(src.name) }) : null
}

// The user's groups and pins (state.db, global across hosts): members are "host/workspaceId" keys. A workspace sits
// in one place: pinned, one group, or (in neither) its project. chatOrder: "host/workspaceId" -> its chat keys as
// dragged in the app's tab bar (new chats go last); chatPins: pinned chats' keys, first in their tab bar.
export interface UserGroup {
  id: string
  name: string
  color: number
  members: string[]
  collapsed?: boolean
} // color: --tag-1…6
export interface Shelf {
  groups: UserGroup[]
  pins: string[]
  chatOrder: Record<string, string[]>
  chatPins: string[]
  spaces: Space[] // the sidebar's terminals (spaces.ts), in order
}
export const NO_SHELF: Shelf = { groups: [], pins: [], chatOrder: {}, chatPins: [], spaces: [] }
export type Place = 'pin' | string | null // a group's id; null: its project
export const placeOf = (s: Shelf, k: string): Place =>
  s.pins.includes(k) ? 'pin' : (s.groups.find((g) => g.members.includes(k))?.id ?? null)
// k moved to one place, out of every other (a drop, Pin, Add to group, back to its project); at: its index there,
// else the end.
const put = (ms: string[], k: string, here: boolean, at?: number) => (
  (ms = ms.filter((m) => m !== k)),
  here ? ms.toSpliced(at ?? ms.length, 0, k) : ms
)
export const place = (s: Shelf, k: string, to: Place, at?: number): Shelf => ({
  ...s,
  groups: s.groups.map((g) => ({ ...g, members: put(g.members, k, g.id === to, at) })),
  pins: put(s.pins, k, to === 'pin', at),
})
// A move to another host keeps the workspace's place under its new key.
export const rekey = (s: Shelf, from: string, to: string): Shelf => ({
  ...s,
  groups: s.groups.map((g) => ({ ...g, members: g.members.map((m) => (m === from ? to : m)) })),
  pins: s.pins.map((m) => (m === from ? to : m)),
})
// A key that still names a live workspace; one on a host that is offline (its list unknown) counts as live.
export const liveKey = (hosts: HostState[]) => (k: string) => {
  const i = k.lastIndexOf('/'),
    h = hosts.find((x) => x.name === k.slice(0, i))
  return !!h && (!h.connected || h.workspaces.some((w) => w.id === k.slice(i + 1) && !w.archivedAt))
}
// The shelf without workspaces a connected host no longer has (archived ones it still has); an offline or unknown
// host's keys stay, its list is not known. null: nothing to drop.
export function prune(s: Shelf, hosts: HostState[]): Shelf | null {
  const keep = (k: string) => {
    const i = k.lastIndexOf('/'),
      h = hosts.find((x) => x.name === k.slice(0, i))
    return !h?.connected || h.workspaces.some((w) => w.id === k.slice(i + 1))
  }
  const n = {
    ...s,
    groups: s.groups.map((g) => ({ ...g, members: g.members.filter(keep) })),
    pins: s.pins.filter(keep),
  }
  return n.pins.length < s.pins.length || n.groups.some((g, i) => g.members.length < s.groups[i]!.members.length)
    ? n
    : null
}
// A group's live members on host, and how many live ones are on other hosts.
export function membersOn(g: UserGroup, host: string, live: (k: string) => boolean) {
  const all = g.members.filter(live),
    here = all.filter((m) => m.startsWith(`${host}/`))
  return { here, elsewhere: all.length - here.length }
}
