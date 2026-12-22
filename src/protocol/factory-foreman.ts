// The foreman's advice on an item that stopped (hostd's factory-foreman.ts): a model without tools names one act and
// why; only the human's button acts. Free of zod and node imports: the app bundles it.
import type { ActId } from './factory-acts.ts'

// What it may advise: never the item's end, which has no way back.
export const ADVISED = ['rework', 'reviewAgain', 'toPr', 'requeue'] as const satisfies readonly ActId[]
export type AdvisedAct = (typeof ADVISED)[number]

// A fact that the advice rests on, in the words of the one who gave it (untrusted): the model names it by its number,
// hostd quotes it from its own records. id: a criterion's.
export interface Quote {
  from: 'review' | 'builder' | 'role' | 'human' | 'line'
  round?: number
  id?: string
  text: string
}
// state: asked, the model reads the case; ready; none, why says it. act: what it advises, null: none fits, missing says
// what it lacks. note: its draft of the words to the builder (rework's).
export interface Advice {
  id: number
  state: 'asked' | 'ready' | 'none'
  why?: 'limit' | 'failed'
  act: AdvisedAct | null
  reason: string
  missing?: string
  note?: string
  quotes: Quote[]
}
// Its dollars a day in a project, when factory.foreman.maxUsd is unset.
export const FOREMAN_USD = 5
