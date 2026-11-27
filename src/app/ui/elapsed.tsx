/** @jsxImportSource react */
import { useElapsed, type ElapsedTime } from '../../client/clock.ts'
import { reduced } from '../prefs.ts'

export function Elapsed({ from, to }: ElapsedTime) {
  return <span className="clock">{useElapsed(from, to, reduced())}</span>
}
