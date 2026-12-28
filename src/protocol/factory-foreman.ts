// The foreman's advice on an item that stopped (hostd's factory-foreman.ts): a model without tools names one act and
// why. The human's button acts, or hostd itself where a rule lets it (RULED). Free of zod and node imports: the app bundles it.
import type { FactorySettings } from '../settings-schema.ts'
import type { ActId, FactoryAct } from './factory-acts.ts'
import type { Need } from './factory-waits.ts'
import { isReviewFail } from './factory-why.ts'
import type { NoteKind } from './notes.ts'

// What it may advise. drop: the human's button alone does it, never a rule (RULED).
export const ADVISED = [
  'rework',
  'swap',
  'reviewAgain',
  'amend',
  'toPr',
  'requeue',
  'rerun',
  'skip',
  'answer',
  'keep',
  'dropCriterion',
  'go',
  'clarify',
  'defer',
  'research',
  'split',
  'drop',
] as const satisfies readonly ActId[]
export type AdvisedAct = (typeof ADVISED)[number]

// A fact that the advice rests on, in the words of the one who gave it (untrusted): the model names it by its number,
// hostd quotes it from its own records. id: a criterion's.
export interface Quote {
  from: 'review' | 'builder' | 'human' | 'line' | 'ticket' | 'memory'
  note?: NoteKind // memory's: what the note is
  round?: number
  id?: string
  text: string
  // what hostd saw in the line (factory-policy-signals.ts), for the screens to say in the human's language; text is the
  // model's. of: the task off the line; tasks: those that wait, the first ones by title; more: how many are left out.
  signal?: { code: 'heldBy' | 'holds'; of?: string; tasks: string[]; more: number }
}
// state: asked, the model reads the case; ready; none, why says it. act: what it advises, null: none fits. missing: what
// the human must settle first, or check on their own (amend's). note: its draft of the words to the builder (rework's),
// of the answer to its question, of what the ticket's author must clarify, or of the
// task that split makes (its title, an empty line, its text).
// amend: the criterion it would change, by its text shown, and the new words. ask: what the human said to it, which this
// advice answers in answer. say: the same as one plain question to the human, with the main button's words (label) and the
// next best act (other; note: as note); none: the model left it out. answers: with no act advised, the likely answers to
// its question, which hostd remembers; act: what goes ahead with one, none: the foreman advises again. at: when it was asked for. ready with a why: it gave no answer, and the advice is the one before.
export interface Advice {
  id: number
  state: 'asked' | 'ready' | 'none'
  why?: 'limit' | 'failed'
  act: AdvisedAct | null
  reason: string
  missing?: string
  note?: string
  amend?: { id: string; from: string; to: string }
  ask?: string
  answer?: string
  usd?: number // what the advice cost
  say?: {
    question: string
    label?: string
    other?: { act: AdvisedAct; label: string; note?: string }
    answers?: { label: string; act?: AnswerAct }[]
  }
  at?: number
  quotes: Quote[]
}
// What may go ahead with the human's answer to its question: an act that needs no words, and that a later one undoes.
export const ANSWER_ACTS = [
  'go',
  'defer',
  'research',
  'requeue',
  'rerun',
  'rework',
  'swap',
  'reviewAgain',
] as const satisfies readonly AdvisedAct[]
export type AnswerAct = (typeof ANSWER_ACTS)[number]
export const isAnswerAct = (a: string): a is AnswerAct => ANSWER_ACTS.some((x) => x === a)
// The question that the foreman asks the human by the advice, if it asks one.
export const askedBy = (a: Advice | undefined) => (a?.state === 'ready' && !a.act ? a.say : undefined)
// The act that goes ahead with an answer. A builder reads no memory: it gets the question and the answer as its note.
export const actOfAnswer = (question: string, x: { label: string; act: AnswerAct }): FactoryAct =>
  x.act === 'rework' || x.act === 'swap' ? { do: x.act, note: `${question} ${x.label}` } : { do: x.act }
// A question with no answer is pushed once more after this.
export const REMIND_MS = 24 * 3_600_000
// The kinds of decision that it may advise on, each with the human's level for it (factory.foreman.levels): human, no
// advice is asked; advise; rule, hostd takes RULED's act by itself where its facts allow it, and the rest is
// advised. The other decisions of the line have no level: they are never the foreman's.
export const FOREMAN_KINDS = ['gate', 'question', 'dispute', 'review', 'hold'] as const
export type ForemanKind = (typeof FOREMAN_KINDS)[number]
// The kind that a wait of the human's is: gate, a ticket's go; review, a park after a failed review; hold, any other park. Null: none of its.
export const foremanKind = (n: Need | undefined): ForemanKind | null =>
  n?.kind === 'hold'
    ? isReviewFail(n.why)
      ? 'review'
      : 'hold'
    : n?.kind === 'go'
      ? 'gate'
      : n?.kind === 'question' || n?.kind === 'dispute'
        ? n.kind
        : null
const FOREMAN_LEVELS = ['human', 'advise', 'rule'] as const
export type ForemanLevel = (typeof FOREMAN_LEVELS)[number]
// A kind's level, and the one it has unset: a failed review goes back by the rule (the human, 2026-12-24), unless the
// foreman has no model; the rest is advised on.
export const foremanLevel = (f: FactorySettings['foreman'], kind: ForemanKind): ForemanLevel =>
  f?.levels?.[kind] ?? (kind === 'review' && f?.model !== false ? 'rule' : 'advise')
// The acts that a rule may take on a kind: each goes on with the same work under the same criteria. A dispute's is
// hostd's own; a failed review's is the one that the foreman's model picks of them (rework: its note goes with it). A kind
// without one has no such level: a ticket's go is the human's, and the rest changes what the human
// asked for.
export const RULED = { dispute: ['keep'], review: ['rework', 'swap'] } as const satisfies Partial<
  Record<ForemanKind, readonly AdvisedAct[]>
>
export type RuledKind = keyof typeof RULED
// Who a rule's act is by, in the journal and the thread.
export const FOREMAN_BY = 'foreman'
export const isRuled = (k: ForemanKind): k is RuledKind => k in RULED
export const levelsOf = (k: ForemanKind): ForemanLevel[] => FOREMAN_LEVELS.filter((l) => l !== 'rule' || isRuled(k))
// A rule rests for days after bad of its acts in a row that did not help.
export const RULE_REST = { bad: 2, days: 7 }
// Whether it advises on a kind: a foreman without a model advises on none.
export const advisesOn = (f: FactorySettings['foreman'], kind: ForemanKind) =>
  f?.model !== false && foremanLevel(f, kind) !== 'human'
// Whether hostd acts by a rule on a kind; it asks no model.
export const actsOn = (f: FactorySettings['foreman'], kind: ForemanKind): kind is RuledKind =>
  isRuled(kind) && foremanLevel(f, kind) === 'rule'
// Its dollars a day in a project, when factory.foreman.maxUsd is unset.
export const FOREMAN_USD = 5
