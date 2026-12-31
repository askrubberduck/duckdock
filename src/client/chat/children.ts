// A chat's children (one rule for hostd's links, the app and the TUI): its checkers (Session.reviewOf, itemReviewOf),
// subchats (Session.parent), asides (/btw) and its agent's subagents (Session.tasks), and which chats get a tab.
import { goesOn, midTurn, type ProjectId, type Session, type Workspace } from '../../protocol.ts'
import type { HostState } from '../types.ts'

// A checker: a review's reviewer chat or the factory's reviewer; checkOf names the chat it checks.
export const checkOf = (s: Session) => s.reviewOf ?? s.itemReviewOf
// Chats in their order, each one's checkers right after it (in theirs); a checker of a chat not among them keeps its place.
// k, of: a chat's key and the key of the chat it checks; a list across hosts keys them by host too (ids are per hostd).
export function withChecks<T>(
  xs: T[],
  s: (x: T) => Session,
  k: (x: T) => string = (x) => s(x).id,
  of: (x: T) => string | undefined = (x) => checkOf(s(x)),
): T[] {
  const ids = new Set<string>(xs.map(k))
  return xs.filter((x) => !ids.has(of(x) ?? '')).flatMap((x) => [x, ...xs.filter((y) => of(y) === k(x))])
}
// A chat with a tab: the human's own, not archived; any other only while it is the open one. A child (a checker, a
// subchat: Session.parent) opens beside the chat it belongs to and has no tab, unless the human pinned it (pinned): then
// its tab follows that chat's. A checker's verdict shows in that chat's lane (lane.tsx).
export const tabbed = (s: Session, open: boolean, pinned = false) => ((pinned || !parentOf(s)) && !s.archivedAt) || open
// The chat a child belongs to: the one a checker checks, or a subchat's parent.
export const parentOf = (s: Session) => checkOf(s) ?? s.parent
// The chat a review of s reviews: the one s checks as a reviewer, else s.
export const reviewedOf = (s: Session) => s.reviewOf ?? s.id
// A subchat; an aside (Session.aside, /btw) is not one: its card shows it.
export const isSubchat = (s: Session) => !!s.parent && !s.aside
// A bot's conversation, or a task of it: a subchat that works on its own, not beside the conversation.
export const ofBot = (h: Pick<HostState, 'sessions'>, s: Session) =>
  !!s.talk || (!!s.parent && !!s.helper && !!h.sessions.find((x) => x.id === s.parent)?.talk)
// One of the asides of the chat id.
export const isAsideOf = (s: Session, id: string) => !!s.aside && s.parent === id
// A chat's live subchats, oldest first (hostd lists by creation).
export const subchatsOf = (h: Pick<HostState, 'sessions'>, id: string) =>
  h.sessions.filter((s) => s.parent === id && isSubchat(s) && !s.archivedAt)
// The lists of workspaces leave it out: a task's worktree (Workspace.parent: the task shows it), or a live worktree or
// task that holds only subchats (and their checkers), each opened from its parent, a live chat of another workspace. A parent
// archived or gone: listed, else nothing leads to its changes. A bot's or an automation's own folder is on no list.
export function rowless(h: Pick<HostState, 'sessions' | 'workspaces' | 'projects'>, w: Workspace) {
  if (w.parent || h.projects.find((p) => p.id === w.projectId)?.auto) return true
  if (w.mode === 'folder' || w.archivedAt) return false
  const all = h.sessions.filter((s) => s.workspace.id === w.id)
  return (
    all.length > 0
    && all.every((s) => {
      const of = checkOf(s),
        sub = of ? all.find((x) => x.id === of) : s,
        p = sub && isSubchat(sub) && h.sessions.find((x) => x.id === sub.parent)
      if (!p || p.archivedAt || p.workspace.id === w.id) return false
      return !(h.workspaces.find((x) => x.id === p.workspace.id) ?? p.workspace).archivedAt
    })
  )
}
// The projects a workspace's chats work in: a task's repositories (each its own worktree), else its own project.
export function workProjects(h: Pick<HostState, 'workspaces'>, w: Pick<Workspace, 'id' | 'projectId'>): ProjectId[] {
  const nested = h.workspaces.filter((x) => x.parent === w.id)
  return nested.length ? nested.map((x) => x.projectId) : [w.projectId]
}
// The chat's subchats its agent started that still work (Session.child), and whether one waits for the human: an ask, or
// a first task held for Deliver.
export const subchatAsks = (s: Session) => s.status === 'needs-approval' || !!s.pending
export const runningSubs = (h: Pick<HostState, 'sessions'>, id: string) =>
  subchatsOf(h, id).filter((s) => s.child && (midTurn(s.status) || goesOn(s) || !!s.pending))
// A chat's live asides (/btw), oldest first: the cards under its transcript.
export const asidesOf = (h: Pick<HostState, 'sessions'>, id: string) =>
  h.sessions.filter((s) => isAsideOf(s, id) && !s.archivedAt)
// A checker's name with its round: "reviewer 2 r8".
export const withRound = (name: string, s: Session) => (s.check ? `${name} r${s.check.round}` : name)
// A checker's name beside the chat it checks: its title less that chat's (hostd titles it "reviewer 2: <title>"), and
// its round.
export const checkTitle = (s: Session, of?: Session) =>
  withRound((of && s.title.endsWith(`: ${of.title}`) ? s.title.slice(0, -of.title.length - 2) : s.title) || s.id, s)
// A chat's checkers of the latest round. The factory's reviewers and a review's count their rounds apart.
export function lastRound(checkers: readonly Session[]) {
  const round = (s: Session) => s.check?.round ?? 0
  return checkers.filter((s) => checkers.every((x) => !x.reviewOf !== !s.reviewOf || round(x) <= round(s)))
}
