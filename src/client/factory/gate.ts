// The human's verdict on a proposal at the gate, as the forms send it: the picks (domains/answers.ts) and the note in one
// act.
import type { FactoryAct, FactoryItem, FactoryWrite, GateVerdict } from '../../protocol.ts'
import type { GatePicks } from '../domains/answers.ts'

// A row's flip from its default, as the human set it against its changed mark: n, or -n-1 while changed. A row that
// turns changed or back loses the flip, so a write the human unchecked is never checked by the mark.
export const flipId = (w: Pick<FactoryWrite, 'changed'>, n: number) => (w.changed ? -n - 1 : n)
// The rows that Apply sends: those not changed since the proposal, but for the flipped ones.
export const checkedRows = (i: FactoryItem, off: readonly number[] = []) =>
  (i.writes ?? []).flatMap((w, n) => (!w.changed !== off.includes(flipId(w, n)) ? [n] : []))

// typed: the human's own words, undefined: not touched.
export function gateAct(i: FactoryItem, v: GateVerdict, picks: GatePicks, typed: string | undefined): FactoryAct {
  const note = typed?.trim() ? { note: typed } : {},
    kind = picks.kind && picks.kind !== i.kind ? { kind: picks.kind } : {}
  if (v === 'go') return { do: v, ...note, ...kind, ...(i.writes && { rows: checkedRows(i, picks.off) }) }
  return v === 'defer' ? { do: v, ...note, ...kind } : { do: v, ...note }
}
