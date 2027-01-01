import { frameTitle } from '../items/factory-term.ts'
import { type Cell } from '../items/pop.ts'
import { cut } from '../keys.ts'
import { segsText } from '../popup.tsx'
import { C } from '../views.tsx'

// /factory (items/factory.ts lays it out): the whole screen in a faint frame, red while the factory is stopped.
export function factoryScreen(m: {
  cols: number
  lines: number
  stopped: boolean
  rows: Cell[][]
  title: string
  hint: string // its keys, on the last line
}) {
  const { cols, lines } = m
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
      title={frameTitle(m.title, '', cols)}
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
    </box>
  )
}
