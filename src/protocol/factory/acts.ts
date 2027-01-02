// What the human can do with a factory item: the one table of the acts, what opens each, and why one is refused. Free
// of zod and node imports: the app bundles it.
import type { ErrorKind, Params } from '../rpc/rpc.ts'
import type { FactoryItem } from './item.ts'
import { rankable } from './line.ts'
import { atGate, hasPr, hasWindow, placeOf, type Place, type Standing, standsFast, takesWip } from './steps.ts'
import { waitOf, type WaitKind } from './waits.ts'

export type FactoryAct = Params<'factory.act'>['act']
export type ActId = FactoryAct['do']

// An item of a run held still: merged, in its window. A kept one is past it.
export const inWindow = (i: Standing & Pick<FactoryItem, 'heldUntil'>, now: number) =>
  hasWindow(placeOf(i)) && !!i.heldUntil && i.heldUntil > now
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
// The builder's question waits for the human; not one answered.
const asksHuman = (i: FactoryItem) => waitOf(i, 'question')?.by === 'human'
// A go wait is open in other places too (a ticket's fact failed): only the gate takes a verdict.
const gate = { on: 'go', from: atGate, only: 'only a proposed or deferred item is at the gate' } as const
const gated = (i: FactoryItem) => atGate(placeOf(i))
// Queued, at work or parked.
const beforePr = (p: Place) => p === 'queued' || p === 'hold' || takesWip(p)
const parked = (i: FactoryItem) => placeOf(i) === 'hold'
// In the order that a card shows them.
export const ACTS: Record<ActId, ActRow> = {
  answer: { on: 'question', when: asksHuman, offer: asksHuman },
  choose: { on: 'step' },
  // back to its builder with the human's note: a document that its review's pass accepted, or a PR that waits for their accept
  return: {
    from: (p) => p === 'accepted' || p === 'merge',
    only: 'only an accepted document or a PR that waits for your accept is returned',
    when: (i) => placeOf(i) === 'accepted' || !!waitOf(i, 'merge')?.sign,
  },
  go: { ...gate, offer: gated },
  kill: { ...gate, offer: gated },
  // put off for later, whatever it does before its PR: its chats stop
  defer: {
    ...gate,
    from: (p) => atGate(p) || beforePr(p),
    only: 'only an item before its PR is put off',
    when: (i) => !waitOf(i, 'push'),
    offer: (i) => i.phase !== 'deferred',
  },
  sign: { on: 'merge', when: (i) => !!waitOf(i, 'merge')?.sign },
  // the merge test once more on the same commit, after it ran out of time
  retest: { on: 'merge', when: (i) => waitOf(i, 'merge')?.why?.code === 'M3timeout' },
  // The work as it stands, over what stopped it: the PR of its branch, the end of a task that was done already, or on past
  // a project's step. Offered where a claim stands.
  accept: { on: 'hold', offer: (i) => standsFast(placeOf(i)) || isDone(i) || (!!i.workspace && !!i.sha && !i.doc) },
  // Once more: from the queue, in its builder's chat where it lives; a project's step past the PR by itself.
  requeue: { on: 'hold', from: takesWip, only: 'only an item at work or a parked one starts once more' },
  // hasPr: its PR taken over outside the line.
  drop: {
    on: 'hold',
    from: (p) => p === 'queued' || takesWip(p) || hasPr(p),
    // queued: it waits for another task. No screen offers it by itself.
    when: (i) => parked(i) || takesWip(placeOf(i)) || hasPr(placeOf(i)) || !!waitOf(i, 'blockers'),
    only: 'only an item at work, a parked one, a blocked one or one with an open PR is dropped',
    offer: (i) => takesWip(placeOf(i)) || hasPr(placeOf(i)) || parked(i),
  },
  stop: { from: takesWip, only: 'only an item between its start and its PR is stopped' },
  // an escaped or a held run may be an older one of the key: hostd finds it
  settle: { offer: (i) => !!i.unsettled },
  escape: { offer: (i, now) => !i.unsettled && inWindow(i, now) },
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
