// What a factory item waits for, and who holds it. Free of zod and node imports: the app bundles it.
import type { AskOption, SessionId } from '../params-schema.ts'
import type { AgentKind } from './base.ts'
import type { FactoryWhy } from './factory-why.ts'
import type { Question, UsageLimit } from './session.ts'

// Who holds a wait: the human; a project's role; the product; a decision model (the watch); the ticket's author; a
// provider; other items; GitHub; the line itself.
export type WaitBy = 'human' | 'role' | 'product' | 'model' | 'ticket' | 'provider' | 'items' | 'forge' | 'line'
// Each kind's own data. Agents' text (a question, a dispute) is untrusted.
export interface WaitData {
  push: object // the human's To PR under way (push, gh pr create): the only wait while it runs
  // the builder's open factory_ask: it stays working, its turns not judged meanwhile. unanswered: the role that gave no
  // answer. by line: its answer is in, on its way to the builder. product: the product was asked in the human's place, its answer in or not.
  question: { since: number; text: string; options?: AskOption[]; unanswered?: string; product?: true }
  // the builder's open factory_dispute of a criterion the latest verdict failed. by line: it is ruled, on its way to the builder
  dispute: { since: number; criterion: string; text: string; why: string; evidence: string }
  approval: { since: number; ask: string; questions: Question[] } // the builder's question in its chat (session.answer takes ask)
  ruling: { since: number; decision: number } // a product decision that waits for the human's confirm (toConfirm)
  // A step that asks: who answers it picks one of its outcomes, the first goes on. question: the project's words, or its
  // step's title (data); none: a delivered document to accept.
  step: { outcomes: string[]; question?: string }
  report: object // accepted by a role+report acceptor, not yet seen by the human
  hold: { why: FactoryWhy | null } // parked at its step
  go: object // the gate's go; by ticket: a fact of its ticket failed (the item's why: notReady), in any state
  watch: { note: string } // the watchdog's note on its running chat ("silent 15m", "turn 60m", "repeats Bash ×5")
  // until: not before it; agent null: none is bound yet. limit: that chat's usage limit. by ticket: the tracker's read.
  outage: { agent: AgentKind | null; session?: SessionId; limit?: UsageLimit }
  blockers: { keys: string[] } // blockedBy, not all cleared yet
  // a [factory.merge] fact (M1–M9) or the merge queue, null: none read yet. sign: the human may accept its sha
  merge: { why: FactoryWhy | null; sign?: true }
  release: { why: FactoryWhy } // a [factory.release] fact (R2–R5)
}
export type WaitKind = keyof WaitData
// The kinds, the first the most important. asks: the human's one marks the item and its builder's chat as asking
// (needOf); the rest count as the human's on the board alone (needsHuman).
export const WAITS = {
  push: { asks: false },
  question: { asks: true },
  dispute: { asks: true },
  approval: { asks: true },
  ruling: { asks: false },
  step: { asks: true },
  report: { asks: true },
  hold: { asks: true },
  go: { asks: false },
  watch: { asks: true },
  outage: { asks: false },
  blockers: { asks: false },
  merge: { asks: false },
  release: { asks: false },
} as const satisfies Record<WaitKind, { asks: boolean }>
// id: the wait the human acts on: a question's and a dispute's time, an approval's ask, a
// ruling's decision, a merge's sha, the sha of a release the human signs, else the item's ver. since, until:
// absent when nothing says it. who: the role's name.
export type WaitOf<K extends WaitKind> = {
  kind: K
  by: WaitBy
  id: string
  since?: number
  until?: number
  who?: string
} & WaitData[K]
export type Wait = { [K in WaitKind]: WaitOf<K> }[WaitKind]
type Waiting = { waits: readonly Wait[] }

export const waitOf = <K extends WaitKind>(i: Waiting, kind: K) =>
  i.waits.find((w): w is Extract<Wait, { kind: K }> => w.kind === kind)
// Waits for the human: what the board and its counts call yours.
export const needsHuman = (i: Waiting) => i.waits.some((w) => w.by === 'human')
// The one its card, its pips and its builder's chat (Session.owes) ask the human for, the first.
export type Need = { [K in WaitKind]: (typeof WAITS)[K]['asks'] extends true ? WaitOf<K> : never }[WaitKind]
export const needOf = (i: Waiting) => i.waits.find((w): w is Need => w.by === 'human' && WAITS[w.kind].asks)
