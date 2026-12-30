// Shared TUI host load rows (1-to-1 in H host popup and m factory metrics):
// header (■ DD | Overall) + CPU, MEM and optional GPU rows with composite ticks, sparkline, HOT and spec, then a row a
// disk (no spark) and the disk I/O and network rates (no ticks).
import { spark } from '../../client/factory/lane.ts'
import { DISK_AT, diskRows, flowRows, loadCells, loadHistory, type LoadLevel } from '../../client/system.ts'
import { t } from '../../i18n/index.ts'
import type { HostLoad } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Cell } from './pop.ts'
import { heatColor } from './usage.ts'

const BAR_W = 10
const lvlColor = (lvl: LoadLevel) => (lvl === 'err' ? C.err : lvl === 'warn' ? C.warn : C.text)
const spkColor = (lvl: LoadLevel) => (lvl === 'err' ? C.err : lvl === 'warn' ? C.warn : C.dim)

const bar = (cells: ReturnType<typeof loadCells>) =>
  cells.map(({ c, heat }): Cell => [
    c === 'off' ? '·' : c === 'half' ? '▯' : '▮',
    c === 'own' ? C.accent : c === 'off' ? C.faint : heatColor(heat),
  ])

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
        ...bar(cells),
        ...(sp ? [[sp, spkColor(r.level)] as Cell] : []),
        hot ? ([' HOT', C.err, 'b'] as Cell) : (['    ', C.faint] as Cell),
        [`  ${r.spec}`, C.faint],
      ]
      return {
        left: `  ${label}  ${ownStr}  ${allStr}${hot ? ' HOT' : ''}  ${r.spec}`,
        cells: rowCells,
      }
    }),
    // DISK is a letter longer than CPU: its own column gives the letter back
    ...diskRows(hist.at(-1)!).map((r) => {
      const hot = r.level === 'err',
        all = r.allText.padStart(5),
        spec = `${r.mount} · ${r.spec}`
      return {
        left: `  DISK ${'—'.padStart(5)}  ${all}${hot ? ' HOT' : ''}  ${spec}`,
        cells: [
          ['  DISK ', C.dim],
          ['—'.padStart(5), C.faint],
          ['  ', C.dim],
          [all, lvlColor(r.level), 'b'],
          ['  ', C.dim],
          ...bar(loadCells(0, r.allShare, BAR_W, DISK_AT)),
          hot ? [' HOT', C.err, 'b'] : ['    ', C.faint],
          [`  ${spec}`, C.faint],
        ] satisfies Cell[],
      }
    }),
    ...flowRows(hist).map((r) => {
      const label = `  ${r.key.toUpperCase().padEnd(5)}`
      const sp = r.series.length > 1 ? `  ${spark(r.series, [0, 1])}` : ''
      return {
        left: label + r.facts.map((f) => `${f.label} ${f.value}`).join('  '),
        cells: [
          [label, C.dim],
          ...r.facts.flatMap((f, i): Cell[] => [
            [`${i ? '  ' : ''}${f.label.padEnd(6)} `, C.faint],
            [f.value.padStart(7), C.text, 'b'],
          ]),
          ...(sp ? [[sp, C.dim] satisfies Cell] : []),
        ] satisfies Cell[],
      }
    }),
  ]
}
