// What the human can do with a factory item: the one table of the acts, what opens each, and why one is refused. Free
// of zod and node imports: the app bundles it.
import { builderOf, type FactoryItem } from './factory-item.ts'
import { rankable } from './factory-line.ts'
import { GATE, HELD, OFF_LINE, RUNNING, STATES, type FactoryState } from './factory-stages.ts'
import { waitOf, type WaitBy, type WaitKind } from './factory-waits.ts'
import type { ErrorKind, Params } from './rpc.ts'

export type FactoryAct = Params<'factory.act'>['act']
export type ActId = FactoryAct['do']

// An item of a run held still: merged, or a document a role accepted, in its window. A kept one is past it.
export const inWindow = (i: Pick<FactoryItem, 'state' | 'heldUntil'>, now: number) =>
  HELD.includes(i.state) && !!i.heldUntil && i.heldUntil > now
const by = (i: FactoryItem, kind: WaitKind): WaitBy | undefined => waitOf(i, kind)?.by
const isDone = (i: FactoryItem) => i.why?.code === 'already'

// on: the wait that the act answers: the call names its id. from: the states that open the act with no such wait; only:
// the refusal's words in any other. when: the act is refused unless it holds. offer: the screens leave the act out
// unless it holds; hostd still takes it, or says why not from what it alone can read (git, the chat, an older run).
interface ActRow {
  on?: WaitKind
  from?: readonly FactoryState[]
  only?: string
  when?: (i: FactoryItem) => boolean
  offer?: (i: FactoryItem, now: number) => boolean
}
const onLine = (Object.keys(STATES) as FactoryState[]).filter((s) => !OFF_LINE.includes(s))
// The question is the human's, or the product's in the human's place; not a role's, nor one answered.
const asksHuman = (i: FactoryItem) => ['human', 'product'].includes(by(i, 'question') ?? '')
// A go wait is open in other states too (a ticket's fact failed): only the gate takes a verdict.
const gate = { on: 'go', from: GATE, only: 'only a proposed or deferred item is at the gate' } as const
const atGate = (i: FactoryItem) => GATE.includes(i.state)
const isProposed = (i: FactoryItem) => i.state === 'proposed'
// In the order that a card shows them.
export const ACTS: Record<ActId, ActRow> = {
  answer: { on: 'question', when: asksHuman, offer: (i) => by(i, 'question') === 'human' },
  keep: { on: 'dispute', offer: (i) => by(i, 'dispute') === 'human' },
  dropCriterion: { on: 'dispute', offer: (i) => by(i, 'dispute') === 'human' },
  choose: { on: 'step', offer: (i) => by(i, 'step') === 'human' },
  seen: { on: 'report' },
  go: { ...gate, offer: atGate },
  kill: { ...gate, offer: atGate },
  defer: { ...gate, offer: isProposed },
  clarify: { ...gate, offer: isProposed },
  research: { ...gate, offer: (i) => atGate(i) && !i.writes }, // a write batch never runs
  sign: { on: 'merge', when: (i) => !!waitOf(i, 'merge')?.sign },
  // its builder chat still there, not failed for good (its park says so)
  rework: {
    on: 'hold',
    offer: (i) => !!builderOf(i)?.session && !(i.why?.code === 'chat' && i.why.args.status === 'error'),
  },
  already: { on: 'hold', offer: isDone }, // its builder's claim that no reviewer judged
  // in its workspace: its document handed in, or its branch's commits (sha: its last claim's); a done-already claim's
  // sha is the base's
  reviewAgain: { on: 'hold', offer: (i) => !!i.workspace && !!(i.doc ? i.result : i.sha) && !isDone(i) },
  requeue: { on: 'hold' },
  toPr: { on: 'hold', offer: (i) => !!i.workspace && !i.doc && !isDone(i) },
  // pr: its PR taken over outside the line. Not offered during a dispute (the human, 2026-12-07).
  drop: {
    on: 'hold',
    from: ['pr'],
    only: 'only a waiting-human item or a pr one is dropped',
    offer: (i) => i.state === 'pr' || !waitOf(i, 'dispute'),
  },
  stop: { from: RUNNING, only: 'only a planning, working, claimed or reviewing item is stopped' },
  // an escaped or a held run may be an older one of the key: hostd finds it
  settle: { offer: (i) => !!i.unsettled },
  escape: { offer: (i, now) => !i.unsettled && inWindow(i, now) },
  class: { from: onLine, only: 'its class is settled', offer: (i) => !i.writes },
  rank: { from: ['queued'], only: 'only a queued item is ordered', when: rankable },
}
const IDS = Object.keys(ACTS) as ActId[]

// The id of the wait that the act answers, as this item shows it: what its call carries. None: its state opens it.
export const waitIdOf = (i: FactoryItem, act: ActId) => {
  const on = ACTS[act].on
  return on && waitOf(i, on)?.id
}
export type Refusal = { kind: Extract<ErrorKind, 'stale' | 'refused'>; text: string }
// Why the item as it is now does not take the act, wait the id that its call carries; null: it does. stale: what the
// human saw is closed, or another one is open in its place.
export function refusalOf(i: FactoryItem, act: FactoryAct, wait: string | undefined): Refusal | null {
  const { on, from, only, when } = ACTS[act.do],
    open = waitIdOf(i, act.do)
  const stale = (): Refusal => ({
    kind: 'stale',
    text: waitOf(i, 'push')
      ? `${i.key} is going to PR`
      : `${i.key} is ${i.state}: what this answers is closed or has changed`,
  })
  if (on && (open !== wait || (open === undefined && !from))) return stale()
  if (open === undefined && from && !from.includes(i.state))
    return { kind: 'refused', text: `${i.key} is ${i.state}: ${only}` }
  // a queued item out of the order waits on its blockers
  if (when && !when(i)) return on ? stale() : { kind: 'refused', text: `${i.key} is blocked: ${only}` }
  if (act.do === 'choose' && !waitOf(i, 'step')!.outcomes.includes(act.outcome))
    return { kind: 'refused', text: `outcome must be one of ${waitOf(i, 'step')!.outcomes.join(', ')}` }
  return null
}
// The acts that a screen offers on the item, in the table's order.
export const actsOf = (i: FactoryItem, now: number): ActId[] =>
  IDS.filter((id) => {
    const { on, from, when, offer } = ACTS[id]
    const open = on ? waitIdOf(i, id) !== undefined : !from
    return (open || !!from?.includes(i.state)) && (!when || when(i)) && (!offer || offer(i, now))
  })
