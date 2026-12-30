// The foreman's advice on an item that stopped (hostd's factory/foreman.ts): a model without tools names one act and
// why. The human's button acts, or hostd itself where a rule lets it (RULED). Free of zod and node imports: the app bundles it.
import { Duration } from '../../lib/time.ts'
import type { ProjectId } from '../../schema/params/params.ts'
import type { FactorySettings } from '../../schema/settings.ts'
import type { HelperId } from '../helper.ts'
import type { NoteKind } from '../notes.ts'
import type { ActId, FactoryAct } from './acts.ts'
import { takesWip, type Place } from './steps.ts'
import type { Need } from './waits.ts'
import { isReviewFail, type FactoryWhy, type FactoryWhyCode } from './why.ts'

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

// A remembered answer (hostd's keptText) in its parts: the question, which a builder may have asked, and the human's words.
export const answerParts = (note: string): { asked?: string; words: string } => {
  const [, asked, words] = /^"([^"]+)" (.+)$/s.exec(note) ?? []
  return asked && words ? { asked, words } : { words: note }
}

// The human's way back from an act of the foreman's on an item at a place; none: a repeated step is over already.
export const didUndo = (kind: RuledKind, at: Place) =>
  (kind === 'twin'
    ? at === 'deferred' && 'return'
    : kind === 'question'
      ? at === 'build' && 'answer'
      : kind !== 'fault' && takesWip(at) && 'stop') || undefined

// A fact that the advice rests on, in the words of the one who gave it (untrusted): the model names it by its number,
// hostd quotes it from its own records. id: a criterion's;
// a script's name.
export interface Quote {
  from: 'review' | 'builder' | 'human' | 'line' | 'ticket' | 'memory' | 'script'
  note?: NoteKind // memory's: what the note is
  round?: number
  id?: string
  text: string
  // what hostd saw in the line (hostd/factory/policy/signals.ts), for the screens to say in the human's language; text is the
  // model's. of: the task off the line; tasks: those that wait, the first ones by title; more: how many are left out.
  signal?: { code: 'heldBy' | 'holds'; of?: string; tasks: string[]; more: number }
}
// What one of the human's helpers thinks of the case (hostd's hostd/factory/roles.ts): the act that it would take, null: none
// fits, and why. It acts on nothing. No text: it gave no opinion. usd: its own dollars.
export interface Opinion {
  helper: HelperId
  name: string // as it was then
  act?: AdvisedAct | null
  text?: string
  usd?: number
}
export const MAX_ADVISERS = 3 // asked on one case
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
  // the one fact that settles it alone: for answer, the human's own earlier words; for defer, the open task that does the
  // same work (id: its key). A rule acts on these two only with it.
  proof?: Quote
  usd?: number // what the advice cost
  say?: {
    question: string
    label?: string
    other?: { act: AdvisedAct; label: string; note?: string }
    answers?: { label: string; act?: AnswerAct }[]
  }
  at?: number
  opinions?: Opinion[] // asked before it advised, once a wait
  quotes: Quote[]
}
// What may go ahead with the human's answer to its question: an act that needs no words, and that a later one undoes.
const ANSWER_ACTS = [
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
export const REMIND_MS = Duration.Day
// The kinds of decision that it may advise on, in the order that the settings show, each with the human's level for it
// (factory.foreman.levels): human, no advice is asked; advise; rule, hostd takes RULED's act by itself where its facts
// allow it, and the rest is advised. The other decisions of the line have no level: they are never the foreman's.
export const FOREMAN_KINDS = ['review', 'question', 'fault', 'twin', 'gate', 'dispute', 'hold'] as const
export type ForemanKind = (typeof FOREMAN_KINDS)[number]
// A stop that says nothing of the work: its reviewer or its agent broke off, or hostd's own act failed.
const FAULTS: readonly FactoryWhyCode[] = [
  'noVerdict',
  'worktreeMoved',
  'reviewerRemoved',
  'reviewerChat',
  'stuck',
  'factory',
]
export const isFault = (w: FactoryWhy | null | undefined) =>
  !!w && FAULTS.includes(w.code) && !(w.code === 'reviewerChat' && w.args.status !== 'error') // it waits for an approval
// The kind that a wait of the human's is: twin, a ticket that the foreman finds on the line already; gate, any other
// ticket's go; review, a park after a failed review; fault; hold, any other park. Null: none of its.
export const foremanKind = (n: Need | undefined): ForemanKind | null =>
  n?.kind === 'hold'
    ? isReviewFail(n.why)
      ? 'review'
      : isFault(n.why)
        ? 'fault'
        : 'hold'
    : n?.kind === 'go'
      ? n.advice?.act === 'defer' && n.advice.proof
        ? 'twin'
        : 'gate'
      : n?.kind === 'question' || n?.kind === 'dispute'
        ? n.kind
        : null
const FOREMAN_LEVELS = ['human', 'advise', 'rule'] as const
export type ForemanLevel = (typeof FOREMAN_LEVELS)[number]
// A kind's level, and the one it has unset: a failed review goes back by the rule (the human, 2026-12-24), unless the
// foreman has no model; the rest is advised on. A twin is a ticket at the gate and a fault a stop: where the human takes
// all of those, unset, they take these too.
export const foremanLevel = (f: FactorySettings['foreman'], kind: ForemanKind): ForemanLevel =>
  f?.levels?.[kind]
  ?? (kind === 'review' && f?.model !== false
    ? 'rule'
    : (kind === 'twin' && f?.levels?.gate === 'human') || (kind === 'fault' && f?.levels?.hold === 'human')
      ? 'human'
      : 'advise')
// The acts that a rule may take on a kind: each goes on with the same work under the same criteria. A dispute's is
// hostd's own, and so is a fault's; a failed review's is the one that the foreman's model picks of them (rework: its note
// goes with it). A question's and a twin's rest on the advice's proof. A kind without one has no such level: a ticket's go
// is the human's, and the rest changes what the human asked for.
export const RULED = {
  review: ['rework', 'swap'],
  question: ['answer'],
  fault: ['reviewAgain', 'rework', 'requeue'],
  twin: ['defer'],
  dispute: ['keep'],
} as const satisfies Partial<Record<ForemanKind, readonly AdvisedAct[]>>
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
// What a rule did without the human, as the screens show it. result: whether it helped, null: not known yet. words: what the
// builder got (an answer, a note). proof: Advice's; of: a twin's other task by its title. stop: a fault's. undo: what the
// human may still do about it (factory.foreman_undo): answer the builder in other words, bring the ticket back to the
// gate, or stop the task.
export interface ForemanDid {
  id: number
  project: ProjectId
  key: string
  title: string
  kind: RuledKind
  act: AdvisedAct
  ts: number
  result: 'good' | 'bad' | null
  words?: string
  proof?: Quote
  of?: string
  stop?: FactoryWhy
  undo?: 'answer' | 'return' | 'stop'
  undone?: true
}
// How it went with a kind of decision in the last FOREMAN_PAST_DAYS: the human's choices on its advice (of), those that
// took it as it was (agreed); its own acts (did), those that helped, those that the human undid. rests: till when its rule
// rests.
export const FOREMAN_PAST_DAYS = 30
export interface ForemanPast {
  agreed: number
  of: number
  did: number
  helped: number
  undone: number
  rests?: number
}
// A script of factory.foreman.facts whose last run gave the foreman nothing. late: it did not end in time.
export interface FactFail {
  name: string
  late: boolean
}
// Its dollars a day in a project, when factory.foreman.maxUsd is unset.
export const FOREMAN_USD = 5
