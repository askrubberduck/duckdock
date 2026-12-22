// The foreman's advice on an item that stopped (hostd's factory-foreman.ts): a model without tools names one act and
// why; only the human's button acts. Free of zod and node imports: the app bundles it.
import type { ActId } from './factory-acts.ts'

// What it may advise: never the item's end, which has no way back.
export const ADVISED = ['rework', 'reviewAgain', 'amend', 'toPr', 'requeue'] as const satisfies readonly ActId[]
export type AdvisedAct = (typeof ADVISED)[number]

// A fact that the advice rests on, in the words of the one who gave it (untrusted): the model names it by its number,
// hostd quotes it from its own records. id: a criterion's.
export interface Quote {
  from: 'review' | 'builder' | 'role' | 'human' | 'line'
  round?: number
  id?: string
  text: string
}
// state: asked, the model reads the case; ready; none, why says it. act: what it advises, null: none fits. missing: what
// the human must settle first, or check on their own (amend's). note: its draft of the words to the builder (rework's).
// amend: the criterion it would change, by its text shown, and the new words. ask: what the human said to it, which this
// advice answers in answer. ready with a why: it gave no answer, and the advice is the one before.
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
  quotes: Quote[]
}
// Its dollars a day in a project, when factory.foreman.maxUsd is unset.
export const FOREMAN_USD = 5
