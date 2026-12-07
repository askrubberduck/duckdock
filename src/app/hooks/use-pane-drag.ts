// A tab dragged to a group (layout/split.tsx Drop): which pane, where it may drop, and the drop (usePanes).
import { useEffect, useState } from 'react'

import type { WsLayout } from '../../client/layout-domain.ts'
import { groupOf, move, place, strands, type Side } from '../../client/layout.ts'
import { reveal } from './panes-area.ts'

export function usePaneDrag(cur: { current: WsLayout }, focusOn: (next: WsLayout, p: string) => void) {
  const [dragged, drag] = useState<string | null>(null) // a tab's pane on its way to a group (layout/split.tsx Drop)
  // The tree after the dragged pane drops on the group of to (its edge: a new group there; its centre: into it); null:
  // the same tree or a stranded main area (layout.ts strands), so no drop there.
  const dropped = (p: string, to: string, at: Side | 'centre') => {
    const t = cur.current.tree
    if (strands(t, p, to)) return null
    const n = at === 'centre' ? move(t, p, to) : place(t, p, to, at)
    return JSON.stringify(n) === JSON.stringify(t) ? null : n
  }
  // A drag whose tab went away (its terminal ended, its child removed) never sees its dragend: any drag's end or drop
  // ends it, and so does its pane gone. The drop's listener bubbles: in capture, its render would unmount the Drop under
  // the pointer before React gives that Drop the drop.
  useEffect(() => {
    if (!dragged) return
    if (!groupOf(cur.current.tree, dragged)) return drag(null)
    const end = () => drag(null)
    addEventListener('dragend', end, true)
    addEventListener('drop', end)
    return () => (removeEventListener('dragend', end, true), removeEventListener('drop', end))
  })
  return {
    dragged,
    drag,
    canDrop: (to: string, at: Side | 'centre') => !!dragged && !!dropped(dragged, to, at),
    dropAt(to: string, at: Side | 'centre') {
      drag(null) // its tab may be gone by now (moved), so it never sees its dragend
      const tree = dragged && dropped(dragged, to, at)
      if (tree) focusOn(reveal(cur.current, tree, dragged), dragged)
    },
  }
}
