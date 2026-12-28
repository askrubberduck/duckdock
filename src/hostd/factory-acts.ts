import {
  ACTS,
  foremanKind,
  HostError,
  needOf,
  refusalOf,
  type ActId,
  type FactoryAct,
  type FactoryItem,
  type Params,
  placeOf,
  waitOf,
} from '../protocol.ts'
import { wordsIn } from './factory-policy-foreman.ts'
import { adviceOf, type ItemRow } from './factory-store.ts'
import type { Ctx, Deps } from './factory.ts'

// What each of the human's acts does to the row, in the module that owns it (its acts). act has checked the row as it
// is; an effect that awaits checks it again (still) before it writes.
export type Effects = {
  [K in ActId]: (r: ItemRow, a: Extract<FactoryAct, { do: K }>) => void | Promise<void>
}

// The human's acts on an item (factory.act): one check (refusalOf), one effect an act.
export function createActs(cx: Pick<Deps, 'must' | 'store'>, mods: () => Ctx, effects: Effects) {
  const run = <K extends ActId>(r: ItemRow, a: Extract<FactoryAct, { do: K }>, id: K) => effects[id](r, a)
  return {
    // A sync effect answers sync: once.ts then keeps its result with its writes.
    act(p: Params<'factory.act'>): FactoryItem | Promise<FactoryItem> {
      const r = cx.must(p.project, p.key.toUpperCase()),
        now = () => mods().view(cx.must(r.project, r.key))
      const going = p.act.do === 'toPr' ? mods().prGoing(r) : undefined // a repeat To PR joins the one under way
      if (going) return going.then(now)
      const at = mods().view(r)
      // what the human did on the wait that the foreman advised on: its later advice reads it
      const advised = ACTS[p.act.do].on ? cx.store.adviceOn(r) : null,
        shown = () => {
          if (advised && advised.wait === p.wait)
            cx.store.setAdvice(advised.id, {
              did: p.act.do,
              kind: foremanKind(needOf(at)),
              // an answer in other words is not the one advised
              agreed: p.act.do === advised.act && (p.act.do !== 'answer' || !wordsIn(p.act, adviceOf(advised))) ? 1 : 0,
            })
          return now()
        }
      const no = refusalOf(at, p.act, p.wait, p.advice)
      if (no) throw new HostError(no.kind, no.text)
      const done = run(r, p.act, p.act.do),
        kept = () => {
          const i = shown(),
            words = wordsIn(p.act, advised ? adviceOf(advised) : undefined),
            dispute = p.act.do === 'keep' || p.act.do === 'dropCriterion' ? waitOf(at, 'dispute')?.text : undefined
          if (words)
            void mods().keepWords(r, (p.act.do === 'answer' && waitOf(at, 'question')?.text) || dispute || '', words)
          return i
        }
      return done ? done.then(kept) : kept()
    },
  }
}
// After an await: the row moved since r was read (current), or its write batch grew, so the wait that the act answers is
// closed.
export const still = (cx: Pick<Deps, 'must' | 'current'>, r: ItemRow) => {
  const now = cx.current(r)
  if (now?.writes !== r.writes)
    throw new HostError('stale', `${r.key} moved meanwhile: it is at ${placeOf(cx.must(r.project, r.key))}`)
  return now
}
