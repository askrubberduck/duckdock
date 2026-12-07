// A chat's children (one rule for hostd's links, the app and the TUI): its checkers (Session.reviewOf, itemReviewOf),
// subchats (Session.parent), asides (/btw) and its agent's subagents (Session.tasks), and which chats get a tab.
import { midTurn, type BgTask, type Session } from '../protocol.ts'
import type { HostState } from './types.ts'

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
// One of the asides of the chat id.
export const isAsideOf = (s: Session, id: string) => !!s.aside && s.parent === id
// A chat's live subchats, oldest first (hostd lists by creation).
export const subchatsOf = (h: Pick<HostState, 'sessions'>, id: string) =>
  h.sessions.filter((s) => s.parent === id && isSubchat(s) && !s.archivedAt)
// The chat's subchats its agent started that still work (Session.child), and whether one waits for the human: an ask, or
// a first task held for Deliver.
export const subchatAsks = (s: Session) => s.status === 'needs-approval' || !!s.pending
export const runningSubs = (h: Pick<HostState, 'sessions'>, id: string) =>
  subchatsOf(h, id).filter((s) => s.child && (midTurn(s.status) || !!s.bg || !!s.pending))
// A chat's live asides (/btw), oldest first: the cards under its transcript.
export const asidesOf = (h: Pick<HostState, 'sessions'>, id: string) =>
  h.sessions.filter((s) => isAsideOf(s, id) && !s.archivedAt)
// A checker's name beside the chat it checks: its title less that chat's (hostd titles it "review r2: <title>").
export const checkTitle = (s: Session, of?: Session) =>
  (of && s.title.endsWith(`: ${of.title}`) ? s.title.slice(0, -of.title.length - 2) : s.title) || s.id
// The ⑂ list's model (app items/subchats.tsx, TUI items/subs.ts): a chat's subchats, its live checkers and, unless the
// human hid them (subagents false), its agent's subagents.
export const childrenOf = (h: Pick<HostState, 'sessions'>, chat: Session, subagents = true) => ({
  subs: subchatsOf(h, chat.id),
  checks: h.sessions.filter((s) => checkOf(s) === chat.id && !s.archivedAt),
  agents: subagents ? (chat.tasks ?? []).filter((x): x is BgTask => x.kind === 'agent') : [],
})
