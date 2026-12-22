// What a factory item waits for, and who holds it. Free of zod and node imports: the app bundles it.
import type { AskOption, SessionId } from '../params-schema.ts'
import type { AgentKind } from './base.ts'
import type { Advice } from './factory-foreman.ts'
import type { FactoryWhy } from './factory-why.ts'
import type { Question, UsageLimit } from './session.ts'

// Who holds a wait: the human; a project's role; the product; a decision model (the watch); the ticket's author; a
// provider; other items; GitHub; the line itself.
export type WaitBy = 'human' | 'role' | 'product' | 'model' | 'ticket' | 'provider' | 'items' | 'forge' | 'line'
// Each kind's own data. Agents' text (a question, a dispute) is untrusted. advice: the foreman's on this very wait.
interface WaitData {
  push: object // the human's To PR under way (push, gh pr create): the only wait while it runs
  // the builder's open factory_ask: it stays working, its turns not judged meanwhile. unanswered: the role that gave no
  // answer. by line: its answer is in, on its way to the builder. product: the product was asked in the human's place, its answer in or not.
  question: { since: number; text: string; options?: AskOption[]; unanswered?: string; product?: true; advice?: Advice }
  // the builder's open factory_dispute of a criterion the latest verdict failed. by line: it is ruled, on its way to the builder
  dispute: { since: number; criterion: string; text: string; why: string; evidence: string; advice?: Advice }
  approval: { since: number; ask: string; questions: Question[] } // the builder's question in its chat (session.answer takes ask)
  ruling: { since: number; decision: number } // a product decision that waits for the human's confirm (toConfirm)
  // A step that asks: who answers it picks one of its outcomes, the first goes on. question: the project's words, or its
  // step's title (data); none: a delivered document to accept.
  step: { outcomes: string[]; question?: string }
  report: object // accepted by a role+report acceptor, not yet seen by the human
  // parked at its step. criteria: after a failed review, the task's own that the
  // human may change (the act amend)
  hold: { why: FactoryWhy | null; advice?: Advice; criteria?: { id: string; text: string }[] }
  go: { advice?: Advice } // the gate's go; by ticket: a fact of its ticket failed (the item's why: notReady), in any state
  watch: { note: string } // the watchdog's note on its running chat ("silent 15m", "turn 60m", "repeats Bash ×5")
  // until: not before it; agent null: none is bound yet. limit: that chat's usage limit. by ticket: the tracker's read.
  outage: { agent: AgentKind | null; session?: SessionId; limit?: UsageLimit }
  blockers: { keys: string[] } // blockedBy, not all cleared yet
  // a [factory.merge] fact (M1–M9) or the merge queue, null: none read yet. sign: the human may accept its sha
  merge: { why: FactoryWhy | null; sign?: true }
  // a later commit of the base changed lines that its landed work wrote, and may repair a mistake of it. subject: that
  // commit's (untrusted). lines: how many of its lines went
  defect: { fix: string; subject: string; lines: number }
  release: { why: FactoryWhy } // a [factory.release] fact (R2–R5)
}
// The kinds, the first the most important: an item's waits stand in this order, and its first one of the human's is what
// each screen says and asks (needOf).
export const WAITS = [
  'push',
  'outage',
  'question',
  'dispute',
  'approval',
  'ruling',
  'step',
  'report',
  'hold',
  'go',
  'watch',
  'blockers',
  'merge',
  'defect',
  'release',
] as const
export type WaitKind = (typeof WAITS)[number]
// Never the human's. A release's sign-off is its project's (LineProject.signoff), not a ticket's.
type Others = 'push' | 'outage' | 'blockers' | 'release'
// id: the wait the human acts on: a question's and a dispute's time, an approval's ask, a
// ruling's decision, a merge's sha, a defect's fix, else the item's ver. since, until:
// absent when nothing says it. who: the role's name.
export type WaitOf<K extends WaitKind> = {
  kind: K
  by: K extends Others ? Exclude<WaitBy, 'human'> : WaitBy
  id: string
  since?: number
  until?: number
  who?: string
} & WaitData[K]
export type Wait = { [K in WaitKind]: WaitOf<K> }[WaitKind]
type Waiting = { waits: readonly Wait[] }

export const waitOf = <K extends WaitKind>(i: Waiting, kind: K) =>
  i.waits.find((w): w is Extract<Wait, { kind: K }> => w.kind === kind)
// What an item waits for the human for, the first in WAITS' order: its words, its form and its buttons are this one's on
// every screen. Its pips, its builder's chat (Session.owes), the counts and the board's YOU ask only whether it has one.
export type Need = { [K in WaitKind]: K extends Others ? never : WaitOf<K> }[WaitKind]
export type NeedKind = Need['kind']
export const needOf = (i: Waiting) => i.waits.find((w): w is Need => w.by === 'human')
export const needsHuman = (i: Waiting) => !!needOf(i)
// A table by kind, read for one wait.
export const perKind = <K extends WaitKind, R>(table: { [P in K]: (w: WaitOf<P>) => R }, w: WaitOf<K>): R =>
  table[w.kind](w)
