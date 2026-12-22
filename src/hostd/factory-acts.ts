import {
  ACTS,
  HostError,
  refusalOf,
  type ActId,
  type FactoryAct,
  type FactoryItem,
  type Params,
  placeOf,
} from '../protocol.ts'
import type { ItemRow } from './factory-store.ts'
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
      if (r.race && ACTS[p.act.do].on === 'hold') throw new Error(`${r.key} races ${r.race}: it is never resolved`)
      const going = p.act.do === 'toPr' ? mods().prGoing(r) : undefined // a repeat To PR joins the one under way
      if (going) return going.then(now)
      // what the human did on the park that the foreman advised on: its later advice reads it
      const advised = r.hold && ACTS[p.act.do].on === 'hold' ? cx.store.adviceOn(r) : null,
        shown = () => {
          if (advised && advised.wait === p.wait) cx.store.setAdvice(advised.id, { did: p.act.do })
          return now()
        }
      const no = refusalOf(mods().view(r), p.act, p.wait, p.advice)
      if (no) throw new HostError(no.kind, no.text)
      const done = run(r, p.act, p.act.do)
      return done ? done.then(shown) : shown()
    },
  }
}
// After an await: the row moved since r was read (its ver), or its write batch grew, so the wait that the act answers is closed.
export const still = (cx: Pick<Deps, 'must'>, r: ItemRow) => {
  const now = cx.must(r.project, r.key)
  if (now.ver !== r.ver || now.writes !== r.writes)
    throw new HostError('stale', `${r.key} moved meanwhile: it is at ${placeOf(now)}`)
  return now
}
