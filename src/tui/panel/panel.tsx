// The TUI's panels: here the bordered list that a side panel is, and a changed file's line. tabs.tsx, info.tsx and
// ws.tsx draw the right panel of the open workspace.
import type { ChangedFile } from '../../client/changes.ts'
import { FILE_ROLE } from '../../client/look.ts'
import { cut, cutStart, width as cols, windowStart } from '../keys.ts'
import { C, type Row, Click, TextLine } from '../views.tsx'

// A changed file's line, width columns: its status (coloured), name, dir (dim, its start cut), +N -M at the right.
export function FileLine({
  f,
  width: w,
  indent = '',
  dir,
  sel,
}: {
  f: ChangedFile
  width: number
  indent?: string
  dir: boolean
  sel: boolean
}) {
  const stat = `+${f.added} −${f.removed}`,
    room = Math.max(1, w - cols(indent) - 2 - cols(stat) - 1)
  const name = cut(f.name, room),
    left = room - cols(name) - 1
  const d = dir && f.dir && left > 2 ? cutStart(f.dir, left) : ''
  return (
    <TextLine>
      {indent}
      <span fg={C[FILE_ROLE[f.status]]}>{f.status}</span>{' '}
      <span fg={sel ? C.bright : C.text}>
        <b>{name}</b>
      </span>
      {d && <span fg={C.dim}> {d}</span>}
      {' '.repeat(Math.max(0, room - cols(name) - (d ? cols(d) + 1 : 0)))} <span fg={C.ok}>+{f.added}</span>{' '}
      <span fg={C.err}>−{f.removed}</span>
    </TextLine>
  )
}

// A side panel: a bordered list with an "N of M" footer at the bottom border's right, a faint note at its left (this
// client's version) while both fit.
export function Panel({
  title,
  focused,
  height,
  width,
  rows,
  sel,
  pick,
  note = '',
}: {
  title: string
  focused: boolean
  height: number
  width: number
  rows: Row[]
  sel: string | undefined
  pick: (id: string) => void
  note?: string
}) {
  const head = `${focused ? '» ' : ''}${title}`
  const inner = Math.max(1, height - 2)
  const i = rows.findIndex((r) => r.id !== undefined && r.id === sel)
  const ids = rows.filter((r) => r.id !== undefined)
  const start = windowStart(Math.max(i, 0), rows.length, inner)
  const at = ids.findIndex((r) => r.id === sel)
  // The bottom border is drawn here: a box's bottomTitle takes its title's colour, and the counter is dim.
  const line = focused ? C.accent : C.dim,
    n = ids.length ? cut(` ${at + 1}/${ids.length} `, width - 4) : ''
  const fits = (s: string) => !!s && cols(s) + 7 + cols(n) <= width // its spaces and a ─ each side
  const v = fits(note) ? ` ${note} ` : ''
  return (
    <box
      height={height}
      flexShrink={0}
      flexDirection="column"
    >
      <box
        border={['top', 'left', 'right']}
        borderColor={line}
        title={cut(head, width - 4)}
        titleColor={focused ? C.accentText : C.text}
        flexGrow={1}
        flexDirection="column"
      >
        {rows.slice(start, start + inner).map((r) =>
          r.id === undefined ? (
            r.node(false, focused)
          ) : (
            <Click
              key={r.id}
              flexDirection="column"
              click={() => pick(r.id!)}
            >
              {r.node(r.id === sel, focused)}
            </Click>
          ),
        )}
      </box>
      <TextLine fg={line}>
        └
        {v && (
          <>
            ─<span fg={C.faint}>{v}</span>
          </>
        )}
        {'─'.repeat(Math.max(0, width - 3 - cols(n) - (v ? cols(v) + 1 : 0)))}
        <span fg={C.dim}>{n}</span>─┘
      </TextLine>
    </box>
  )
}
