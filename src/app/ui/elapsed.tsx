/** @jsxImportSource react */
import { useElapsed, useSlowTick, type ElapsedTime } from '../../client/clock.ts'
import { ago } from '../../client/store.ts'
import { reduced } from '../prefs.ts'

// short: in one unit ("6m", "2h"), on the slow tick; for a token's corner.
export function Elapsed({ from, to, short }: ElapsedTime & { short?: boolean }) {
  const long = useElapsed(short ? undefined : from, to, reduced())
  useSlowTick(!!short && to === undefined)
  return <span className="clock">{short ? ago((to ?? Date.now()) - from) : long}</span>
}
