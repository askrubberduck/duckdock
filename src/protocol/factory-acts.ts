// What the human can do with a factory item: the one table of the acts, what opens each, and why one is refused. Free
// of zod and node imports: the app bundles it.
import { builderOf, type FactoryItem } from './factory-item.ts'
import { rankable } from './factory-line.ts'
import {
  atGate,
  hasPr,
  hasWindow,
  isOffLine,
  placeOf,
  type Place,
  type Standing,
  standsFast,
  takesWip,
} from './factory-steps.ts'
import { waitOf, type WaitBy, type WaitKind } from './factory-waits.ts'
import { isReviewFail } from './factory-why.ts'
import type { ErrorKind, Params } from './rpc.ts'

export type FactoryAct = Params<'factory.act'>['act']
export type ActId = FactoryAct['do']

// An item of a run held still: merged, in its window. A kept one is past it.
export const inWindow = (i: Standing & Pick<FactoryItem, 'heldUntil'>, now: number) =>
  hasWindow(placeOf(i)) && !!i.heldUntil && i.heldUntil > now
const by = (i: FactoryItem, kind: WaitKind): WaitBy | undefined => waitOf(i, kind)?.by
const isDone = (i: FactoryItem) => i.why?.code === 'already'

// on: the wait that the act answers: the call names its id. from: the places that open the act with no such wait; only:
// the refusal's words in any other. when: the act is refused unless it holds. offer: the screens leave the act out
// unless it holds; hostd still takes it, or says why not from what it alone can read (git, the chat, an older run).
interface ActRow {
  on?: WaitKind
  from?: (p: Place) => boolean
  only?: string
  when?: (i: FactoryItem) => boolean
  offer?: (i: FactoryItem, now: number) => boolean
}
// The question or the dispute waits for the human; not one answered.
const asksHuman = (kind: 'question' | 'dispute') => (i: FactoryItem) => by(i, kind) === 'human'
// A go wait is open in other places too (a ticket's fact failed): only the gate takes a verdict.
const gate = { on: 'go', from: atGate, only: 'only a proposed or deferred item is at the gate' } as const
const gated = (i: FactoryItem) => atGate(placeOf(i))
const isProposed = (i: FactoryItem) => i.phase === 'proposed'
// A parked item's. A project's step past the PR that waits for the human has two of its own: its work is not built again.
const parked = { on: 'hold', when: (i: FactoryItem) => placeOf(i) === 'hold' } as const
const fast = { on: 'hold', when: (i: FactoryItem) => standsFast(placeOf(i)) } as const
// In the order that a card shows them.
export const ACTS: Record<ActId, ActRow> = {
  answer: { on: 'question', when: asksHuman('question'), offer: (i) => by(i, 'question') === 'human' },
  keep: { on: 'dispute', when: asksHuman('dispute'), offer: (i) => by(i, 'dispute') === 'human' },
  dropCriterion: { on: 'dispute', when: asksHuman('dispute'), offer: (i) => by(i, 'dispute') === 'human' },
  choose: { on: 'step' },
  go: { ...gate, offer: gated },
  kill: { ...gate, offer: gated },
  defer: { ...gate, offer: isProposed },
  clarify: { ...gate, offer: isProposed },
  research: { ...gate, offer: (i) => gated(i) && !i.writes }, // a write batch never runs
  // a task that needs what only the human has: its part that an agent can do becomes one of its own
  split: { ...gate, when: (i) => isProposed(i) && i.why?.code === 'owner' },
  sign: { on: 'merge', when: (i) => !!waitOf(i, 'merge')?.sign },
  rerun: fast, // the step again
  skip: fast, // on past it, as if it had passed
  // its builder chat still there, not failed for good (its park says so)
  rework: {
    ...parked,
    offer: (i) => !!builderOf(i)?.session && !(i.why?.code === 'chat' && i.why.args.status === 'error'),
  },
  // after a failed review: another builder goes on, on the same branch
  swap: { ...parked, when: (i) => parked.when(i) && isReviewFail(i.why), offer: (i) => !!i.workspace },
  already: { ...parked, offer: isDone }, // its builder's claim that no reviewer judged
  // in its workspace: its document handed in, or its branch's commits (sha: its last claim's); a done-already claim's
  // sha is the base's
  reviewAgain: { ...parked, offer: (i) => !!i.workspace && !!(i.doc ? i.result : i.sha) && !isDone(i) },
  // a criterion of the task's own after a failed review: the same work judged by the new words, a document too
  amend: {
    ...parked,
    when: (i) => parked.when(i) && !!waitOf(i, 'hold')?.criteria?.length,
    offer: (i) => !!i.workspace && !!(i.doc ? i.result : i.sha),
  },
  requeue: parked,
  toPr: { ...parked, offer: (i) => !!i.workspace && !i.doc && !isDone(i) },
  // hasPr: its PR taken over outside the line. Not offered during a dispute (the human, 2026-12-07).
  drop: {
    on: 'hold',
    from: (p) => p === 'queued' || hasPr(p),
    // queued: it waits for another task and goes with it (client/held-by.ts). No screen offers it by itself.
    when: (i) => parked.when(i) || hasPr(placeOf(i)) || !!waitOf(i, 'blockers'),
    only: 'only a parked item, a blocked one or one with an open PR is dropped',
    offer: (i) => hasPr(placeOf(i)) || (parked.when(i) && !waitOf(i, 'dispute')),
  },
  stop: { from: takesWip, only: 'only an item between its start and its PR is stopped' },
  // an escaped or a held run may be an older one of the key: hostd finds it
  settle: { offer: (i) => !!i.unsettled },
  escape: { offer: (i, now) => !i.unsettled && inWindow(i, now) },
  class: { from: (p) => !isOffLine(p), only: 'its class is settled', offer: (i) => !i.writes },
  rank: { from: (p) => p === 'queued', only: 'only a queued item is ordered', when: rankable },
}
const IDS = Object.keys(ACTS) as ActId[]

// The id of the wait that the act answers, as this item shows it: what its call carries. None: its state opens it.
export const waitIdOf = (i: FactoryItem, act: ActId) => {
  const on = ACTS[act].on
  return on && waitOf(i, on)?.id
}
// The id of the foreman's advice that the act carries out on this item, if it advises it.
export const adviceFor = (i: FactoryItem, act: ActId) => {
  const on = ACTS[act].on,
    w = on && waitOf(i, on),
    a = w && 'advice' in w ? w.advice : undefined
  return a?.state === 'ready' && a.act === act ? a.id : undefined
}
type Refusal = { kind: Extract<ErrorKind, 'stale' | 'refused'>; text: string }
// Why the item as it is now does not take the act, wait the id that its call carries; null: it does. stale: what the
// human saw is closed, or another one is open in its place.
// advice: the foreman's one that the human's button carries out: still the one shown, for this very act.
export function refusalOf(i: FactoryItem, act: FactoryAct, wait: string | undefined, advice?: number): Refusal | null {
  const { on, from, only, when } = ACTS[act.do],
    open = waitIdOf(i, act.do)
  const stale = (): Refusal => ({
    kind: 'stale',
    text: waitOf(i, 'push')
      ? `${i.key} is going to PR`
      : `${i.key} is at ${placeOf(i)}: what this answers is closed or has changed`,
  })
  if (on && (open !== wait || (open === undefined && !from))) return stale()
  if (open === undefined && from && !from(placeOf(i)))
    return { kind: 'refused', text: `${i.key} is at ${placeOf(i)}: ${only}` }
  // a queued item out of the order waits on its blockers
  if (when && !when(i)) return on ? stale() : { kind: 'refused', text: `${i.key} is blocked: ${only}` }
  if (advice !== undefined && adviceFor(i, act.do) !== advice) return stale()
  if (act.do === 'amend' && !waitOf(i, 'hold')!.criteria!.some((x) => x.id === act.criterion)) return stale()
  if (act.do === 'choose' && !waitOf(i, 'step')!.outcomes.includes(act.outcome))
    return { kind: 'refused', text: `outcome must be one of ${waitOf(i, 'step')!.outcomes.join(', ')}` }
  return null
}
// The acts that a screen offers on the item, in the table's order.
export const actsOf = (i: FactoryItem, now: number): ActId[] =>
  IDS.filter((id) => {
    const { on, from, when, offer } = ACTS[id]
    const open = on ? waitIdOf(i, id) !== undefined : !from
    return (open || !!from?.(placeOf(i))) && (!when || when(i)) && (!offer || offer(i, now))
  })
