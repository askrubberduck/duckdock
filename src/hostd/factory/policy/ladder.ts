// What the line does by itself with a task that stopped, without I/O: one ladder for every cause.
import { Duration } from '../../../lib/time.ts'
import { FACTORY_LOOP, type FactoryWhy, type FactoryWhyCode, isFault } from '../../../protocol.ts'

// again: the step that broke, once more. rework: the same builder, told what stopped it. swap: another builder on the same
// branch. present: the work as it is, for the human's accept. aside: put off, with why.
export type Rung = 'again' | 'rework' | 'swap' | 'present' | 'aside'

// A step broke for a reason outside the work.
const BROKE: readonly FactoryWhyCode[] = ['chatRemoved', 'workspaceGone', 'late', 'stepOut', 'stepTree', 'dirty']
// The work did not get there.
const FELL: readonly FactoryWhyCode[] = [
  'reviewFailed',
  'reviewRepeat',
  'rounds',
  'sameWork',
  'checkFailed',
  'stepFailed',
  'defect',
  'turns',
  'usd',
  'stall',
]
// A repeat waits: what broke (a network, a full disk) may need the time.
const WAITS = [0, 5, 30]

export interface Stop {
  why: FactoryWhy | null
  judged: boolean // it stands at a step that judges its work, not at its build
  work: boolean // there is work that a human can read: a claimed commit, a document
  agains: readonly number[] // when a step was repeated since the human's last word, and since another builder came
  reworks: number // those sent back to the same builder by the ladder, as agains
  swaps: number // the builders after the first, as agains
  room: boolean // the week's dollars take one more builder
}
// The rungs left, the first one the one to take; one that turns out not to be open gives way to the next. None: the stop
// is the human's: they stopped it, a setting of theirs is missing, or an approval waits. at: not before it.
export function ladderOf(x: Stop): { rungs: readonly Rung[]; at: number } {
  const { why } = x,
    now = (...rungs: Rung[]) => ({ rungs, at: 0 }),
    end: Rung[] = x.work ? ['present', 'aside'] : ['aside']
  if (!why) return now()
  if (why.code === 'blocked') return now('aside')
  if (why.code === 'rejected' || why.code === 'rejectedNote') return now('rework')
  // past a limit while its work is judged: no builder is at fault, and its review takes fresh limits once
  const spent = x.judged && (why.code === 'turns' || why.code === 'usd')
  if (spent) return x.agains.length ? now(...end) : now('again', ...end)
  if (FELL.includes(why.code))
    return now(
      ...(why.code === 'stall' && !x.reworks ? (['rework'] as const) : []),
      ...(x.room && x.swaps < FACTORY_LOOP.swaps ? (['swap'] as const) : []),
      ...end,
    )
  if (BROKE.includes(why.code) || isFault(why) || (why.code === 'chat' && why.args.status === 'error')) {
    const n = x.agains.length
    return n < WAITS.length
      ? { rungs: ['again', ...end], at: n ? x.agains.at(-1)! + WAITS[n]! * Duration.Minute : 0 }
      : now(...end)
  }
  return now()
}
