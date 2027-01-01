// The foreman's advice on a builder's question or a ticket's (hostd's factory/foreman.ts), and what the line did by
// itself. Free of zod and node imports: the app bundles it.
import { Duration } from '../../lib/time.ts'
import type { ProjectId } from '../../schema/params/params.ts'
import type { NoteKind } from '../notes.ts'
import type { FactoryAct } from './acts.ts'
import { takesWip, type Place } from './steps.ts'
import type { FactoryWhy, FactoryWhyCode } from './why.ts'

// A remembered answer (hostd's keptText) in its parts: the question, which a builder may have asked, and the human's words.
export const answerParts = (note: string): { asked?: string; words: string } => {
  const [, asked, words] = /^"([^"]+)" (.+)$/s.exec(note) ?? []
  return asked && words ? { asked, words } : { words: note }
}

// A fact that the advice rests on, in the words of the one who gave it (untrusted): the model names it by its number,
// hostd quotes it from its own records. id: a criterion's.
export interface Quote {
  from: 'review' | 'builder' | 'human' | 'line' | 'ticket' | 'memory'
  note?: NoteKind // memory's: what the note is
  round?: number
  id?: string
  text: string
}
// state: asked, the model reads the case; ready; none, why says it. act: answer, its note is the draft of the answer to
// the builder; null: it lacks a fact, and asks the human. ask: what the human said to it, which this advice answers in
// answer. say: the same as one plain question to the human, with the main button's words (label) and another answer
// (other); none: the model left it out. answers: with no act, the likely answers to its question, which hostd remembers;
// act: what goes ahead with one, none: the foreman advises again. at: when it was asked for. ready with a why: it gave no
// answer, and the advice is the one before.
export interface Advice {
  id: number
  state: 'asked' | 'ready' | 'none'
  why?: 'limit' | 'failed'
  act: 'answer' | null
  reason: string
  note?: string
  ask?: string
  answer?: string
  proof?: Quote // the human's own earlier words, which settle the question alone: the foreman answers by itself only with them
  usd?: number // what the advice cost
  say?: {
    question: string
    label?: string
    other?: { label: string; note: string }
    answers?: { label: string; act?: 'go' }[]
  }
  at?: number
  quotes: Quote[]
}
// The question that the foreman asks the human by the advice, if it asks one.
export const askedBy = (a: Advice | undefined) => (a?.state === 'ready' && !a.act ? a.say : undefined)
// The go of a ticket with the answer to its question: a builder reads no memory, so it gets both with its work.
export const goWith = (question: string, label: string): FactoryAct => ({ do: 'go', note: `${question} ${label}` })
// A question with no answer is pushed once more after this.
export const REMIND_MS = Duration.Day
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
// Who the line's own act is by, in the journal and the thread.
export const FOREMAN_BY = 'foreman'
// What the line did without the human, as the screens show it. question: an answer to a builder; review: one more try after a
// review or a check failed the work; fault: a broken step once more. words: what the builder got. proof: Advice's. stop: a fault's. undo: what the human may still do about it
// (factory.foreman_undo): answer the builder in other words, or stop the task.
export interface ForemanDid {
  id: number
  project: ProjectId
  key: string
  title: string
  kind: 'question' | 'review' | 'fault'
  act: 'answer' | 'rework' | 'swap' | 'reviewAgain' | 'requeue'
  ts: number
  words?: string
  proof?: Quote
  stop?: FactoryWhy
  undo?: 'answer' | 'stop'
  undone?: true
}
// The human's way back from an act at a place; none: a repeated step is over already.
export const didUndo = (kind: ForemanDid['kind'], at: Place): ForemanDid['undo'] =>
  kind === 'question' ? (at === 'build' ? 'answer' : undefined) : kind === 'review' && takesWip(at) ? 'stop' : undefined
export const FOREMAN_PAST_DAYS = 30 // how far back the merges without the human are counted
// Its dollars a day in a project, when factory.foreman.maxUsd is unset.
export const FOREMAN_USD = 5
