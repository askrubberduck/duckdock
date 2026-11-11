import type { InspectRow, InspectSection } from '../../client/inspect.ts'
import { t } from '../../i18n/index.ts'
import { cut, width } from '../keys.ts'
import { C } from '../views.tsx'
import { FACT_FG, segW, stageSegs } from './factory-term.ts'
import type { Cell } from './pop.ts'

// The inspector (client/inspect.ts) as coloured lines w wide: a section's label in its column, its rows beside it,
// one a line (a scale of facts as many on a line as fit); the path's matter under its steps, as a gate row's line 2.
const LW = 11
export function inspectLines(x: InspectSection[], w: number): Cell[][] {
  const fg = (r: InspectRow) => (r.tone ? C[r.tone] : C.text)
  const row = (r: InspectRow, room: number): Cell[] => {
    const head = `${r.mark ? `${r.mark} ` : ''}${r.label ? `${r.label} ` : ''}`
    return [
      ...(r.mark ? [[`${r.mark} `, fg(r)] satisfies Cell] : []),
      ...(r.label ? [[`${r.label} `, C.dim] satisfies Cell] : []),
      [cut(r.text, Math.max(4, room - width(head) - (r.agent ? width(r.agent) + 1 : 0))), fg(r)],
      ...(r.agent ? [[` ${r.agent}`, C[`agent-${r.agent}`]] satisfies Cell] : []),
    ]
  }
  const room = Math.max(8, w - LW)
  // a scale's facts, each "✓ M1" in factCells' colours (its tone a factRole; the current one bold), two spaces apart,
  // wrapped at room
  const isFact = (x: InspectRow['tone']): x is keyof typeof FACT_FG => !!x && x in FACT_FG
  const wrap = (rs: InspectRow[]) =>
    rs.reduce<Cell[][]>((ls, r) => {
      const f = isFact(r.tone) ? FACT_FG[r.tone] : fg(r),
        c: Cell[] = [
          r.tone === 'accent' || r.tone === 'err' ? [`${r.mark} `, f, 'b'] : [`${r.mark} `, f],
          [r.label ?? '', C.dim],
        ],
        last = ls.at(-1)
      if (last && segW(last) + 2 + segW(c) <= room) last.push(['  ', C.dim], ...c)
      else ls.push(c)
      return ls
    }, [])
  return x.flatMap((s) => {
    const label: Cell = [cut(t(`factory.insp.${s.id}`), LW - 1).padEnd(LW), C.dim]
    const pad: Cell = [' '.repeat(LW), C.dim]
    const lines: Cell[][] = [
      ...(s.note ? [[[cut(s.note, room), C.text] satisfies Cell]] : []),
      ...(s.inline ? wrap(s.rows) : s.rows.map((r) => row(r, room))),
      ...(s.stages ? [stageSegs(s.stages.s, s.stages.config, room)] : []),
    ]
    return lines.map((l, n) => [n ? pad : label, ...l])
  })
}
