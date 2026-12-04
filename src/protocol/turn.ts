// A chat's turn state: the status words and the rules on them that hostd, the mock and agents.ts share. Free of zod and node imports: the app bundles it.
import type { Session } from './session.ts'

export type LiveKind = 'text' | 'thinking'
export type SessionStatus = 'working' | 'needs-approval' | 'idle' | 'error' | 'released'
// A turn runs (waiting on an approval included); settled: none runs and the chat is not released.
export const midTurn = (status: SessionStatus) => status === 'working' || status === 'needs-approval'
export const settled = (status: SessionStatus) => status === 'idle' || status === 'error'
// The human's send goes to the chat's queue (Session.queue): a turn runs, or messages wait before it. hostd and the mock.
export const queueHolds = (q: { status: SessionStatus; queued: number }) => midTurn(q.status) || q.queued > 0
// The queue's head goes to the agent now: settled, not paused, no usage limit holds it, none on its way already.
export const canDrain = (q: {
  status: SessionStatus
  queued: number
  paused: boolean
  limited: boolean
  delivering: boolean
}) => settled(q.status) && q.queued > 0 && !q.paused && !q.limited && !q.delivering
// A chat a hostd restart would cut short: a turn at work, background work, or a wait on the human that the restart
// would not keep (Session.restartCuts). A wait it keeps (hostd's openAsks) does not count: the update and a hostd
// replace go on past it.
export const atWork = (s: Pick<Session, 'status' | 'bg' | 'restartCuts'>) =>
  s.status === 'working' || !!s.bg || !!s.restartCuts
// A chat archived itself (session.archive) or in an archived workspace: its agent is off, and it takes no send, tag,
// wake, peer or Remote Control till restored.
export const shelved = (s: { archivedAt?: number; workspace: { archivedAt?: number } }) =>
  !!s.archivedAt || !!s.workspace.archivedAt
