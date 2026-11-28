// Shared TUI host load rows (1-to-1 in H host popup and m factory metrics):
// header (■ DD | Overall) + CPU, MEM and optional GPU rows with composite ticks, sparkline, HOT and spec.
import { spark } from '../../client/lane.ts'
import { loadCells, loadHistory, type LoadLevel } from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import type { HostLoad } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell } from './pop.ts'
import { heatColor } from './usage.ts'

const BAR_W = 10
const lvlColor = (lvl: LoadLevel) => (lvl === 'err' ? C.err : lvl === 'warn' ? C.warn : C.text)
const spkColor = (lvl: LoadLevel) => (lvl === 'err' ? C.err : lvl === 'warn' ? C.warn : C.dim)

export function hostLoadLines(hist: readonly HostLoad[]): { left: string; cells: Cell[] }[] {
  const rows = loadHistory(hist)
  if (!rows.length) return []
  const overallHdr = t('procs.overall').toUpperCase()
  const headCells: Cell[] = [
    ['       ', C.faint],
    ['■ ', C.accent],
    ['DD'.padEnd(4), C.dim],
    [overallHdr.padStart(6), C.faint],
  ]
  return [
    { left: `       ■ DD  ${overallHdr}`, cells: headCells },
    ...rows.map((r) => {
      const label = r.key.toUpperCase(),
        hot = r.level === 'err',
        col = lvlColor(r.level),
        cells = loadCells(r.ownShare, r.allShare, BAR_W)
      const sp = r.allSeries.length > 1 ? ` ${spark(r.allSeries, [0, 1])}` : ''
      const ownStr = (r.ownText ?? '—').padStart(5)
      const allStr = r.allText.padStart(5)
      const rowCells: Cell[] = [
        [`  ${label}  `, C.dim],
        [ownStr, r.ownText === null ? C.faint : C.accentText],
        ['  ', C.dim],
        [allStr, col, 'b'],
        ['  ', C.dim],
        ...cells.map(({ c, heat }): Cell => [
          c === 'off' ? '·' : c === 'half' ? '▯' : '▮',
          c === 'own' ? C.accent : c === 'off' ? C.faint : heatColor(heat),
        ]),
        ...(sp ? [[sp, spkColor(r.level)] as Cell] : []),
        hot ? ([' HOT', C.err, 'b'] as Cell) : (['    ', C.faint] as Cell),
        [`  ${r.spec}`, C.faint],
      ]
      return {
        left: `  ${label}  ${ownStr}  ${allStr}${hot ? ' HOT' : ''}  ${r.spec}`,
        cells: rowCells,
      }
    }),
  ]
}
