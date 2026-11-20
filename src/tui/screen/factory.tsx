import { t } from '../../i18n/index.ts'
import { cutCells, frameTitle } from '../items/factory-term.ts'
import { type Cell } from '../items/pop.ts'
import { cut } from '../keys.ts'
import { segsText } from '../popup.tsx'
import { C } from '../views.tsx'

// /factory (items/factory.ts lays it out): the whole screen in a faint frame (red while the line is stopped), its rows
// inside; ? the legend or m the numbers, a panel centred over it (w wide at most).
export function factoryScreen(m: {
  cols: number
  lines: number
  stopped: boolean
  rows: Cell[][]
  panel?: { title: string; lines: Cell[][]; w: number }
  hint: string // its keys, on the last line (tui.factoryKeys; the panel's while one is open)
}) {
  const { cols, lines, panel } = m
  const lw = Math.min(panel?.w ?? 0, cols - 8),
    lh = Math.min(lines - 4, (panel?.lines.length ?? 0) + 3)
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width={cols}
      height={lines - 1}
      zIndex={10}
      border
      borderColor={m.stopped ? C.err : C.faint}
      title={frameTitle(t('factory.title'), '', cols)}
      titleColor={m.stopped ? C.err : C.dim}
      backgroundColor={C.bg}
      flexDirection="column"
      paddingLeft={1}
      paddingRight={1}
    >
      {m.rows.slice(0, lines - 4).map((l, n) => segsText(l, '', n))}
      <box flexGrow={1} />
      <text
        fg={C.dim}
        flexShrink={0}
        wrapMode="none"
      >
        {cut(m.hint, cols - 4)}
      </text>
      {panel && (
        <box
          position="absolute"
          left={Math.floor((cols - lw) / 2)}
          top={Math.max(1, Math.floor((lines - lh) / 2))}
          width={lw}
          height={lh}
          zIndex={11}
          border
          borderColor={C.dim}
          title={frameTitle(panel.title, 'esc', lw)}
          titleColor={C.text}
          backgroundColor={C.panel}
          flexDirection="column"
          paddingLeft={1}
          paddingRight={1}
          paddingTop={1}
        >
          {panel.lines.slice(0, lh - 3).map((l, n) => segsText(cutCells(l, lw - 2), '', n))}
        </box>
      )}
    </box>
  )
}
