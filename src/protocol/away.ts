// A chat that the human put away (Session.away): snoozed until a term, or done until the chat has news. hostd keeps it
// and brings the chat back (hostd/away.ts), the mock by the same rule. Free of zod and node imports: the app bundles it.
import type { ProjectId } from '../schema/params/params.ts'
import type { Session } from './session.ts'
import { settled, shelved } from './turn.ts'

// A term: a time, the end of the chat's turn, or the end of a pull request's checks.
export type Until = number | 'turn' | { pr: number; project: ProjectId }
// at: when it was put away; seq: the chat's last event then, so what it asked before brings nothing back. No until: done.
export type Away = { at: number; seq: number; until?: Until }
export const AWAY_MAX = 200 // chats in one call: a workspace's

// Nothing of the chat's own work is left: no turn, no agent or wait in the background, no queued message on its way. A
// server that it left running does not count, nor a queue that a usage limit holds. A released chat works in its CLI.
export const resting = (s: Pick<Session, 'status' | 'alarm' | 'tasks' | 'queue' | 'queuePaused' | 'limit'>) =>
  (settled(s.status) || s.status === 'released')
  && !s.alarm
  && !s.tasks?.some((x) => x.kind === 'agent' && x.status === 'running')
  && (!s.queue?.length || !!s.queuePaused || (!!s.limit && !s.limit.resuming))

// A factory chat is the line's, and a bot's talk has its own page.
export const canPutAway = (s: Pick<Session, 'kind' | 'talk' | 'archivedAt' | 'workspace'>) =>
  s.kind === 'chat' && !s.talk && !shelved(s)

// Why hostd refuses to put the chat away; undefined: it does not.
export function awayRefusal(s: Session, until: Until | undefined, now: number) {
  if (!canPutAway(s)) return `chat ${s.title} cannot be put away`
  if (until === 'turn' && resting(s)) return `chat ${s.title} has no turn to wait for`
  if (typeof until === 'number' && until <= now) return 'until must be in the future'
}

// What brings the chat back now. news: it asks the human or its turn failed; a done one also by a reply. term: its time
// or its turn's end came. The checks are hostd's to read.
export function backBy(s: Session, now: number): 'news' | 'term' | undefined {
  const a = s.away
  if (!a || shelved(s)) return
  const fresh = (seq = 0) => seq > a.seq
  if (fresh(s.approval?.seq) || fresh(s.question?.seq) || (s.status === 'error' && fresh(s.replySeq))) return 'news'
  if (a.until === undefined) return fresh(s.replySeq) && (resting(s) || !!s.pending) ? 'news' : undefined
  return (a.until === 'turn' ? resting(s) : typeof a.until === 'number' && now >= a.until) ? 'term' : undefined
}
