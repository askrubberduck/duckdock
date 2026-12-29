// A tab dragged to a group (layout/split.tsx Drop) or to a place in a tab row (panes/bar.tsx): which pane, where it may
// drop, and the drop (usePanes).
import { useEffect, useState } from 'react'

import type { WsLayout } from '../../client/domains/layout.ts'
import { groupOf, move, moveAt, place, strands, type Side } from '../../client/layout.ts'
import { reveal } from './panes-area.ts'

export function usePaneDrag(cur: { current: WsLayout }, focusOn: (next: WsLayout, p: string) => void) {
  const [dragged, drag] = useState<string | null>(null) // a tab's pane on its way to a group (layout/split.tsx Drop)
  const [over, setOver] = useState<{ to: string; after: boolean } | null>(null) // the tab it would drop beside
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
    if (!dragged) return void (over && setOver(null))
    if (!groupOf(cur.current.tree, dragged)) return drag(null)
    const end = () => drag(null)
    addEventListener('dragend', end, true)
    addEventListener('drop', end)
    return () => (removeEventListener('dragend', end, true), removeEventListener('drop', end))
  })
  const putTab = (pane: string, to: string, after: boolean) => {
    const t = cur.current.tree
    if (!strands(t, pane, to)) focusOn(reveal(cur.current, moveAt(t, pane, to, after), pane), pane)
  }
  return {
    dragged,
    drag,
    putTab, // a pane's tab before or after another's: a drop, or its menu's Move left and right
    canDrop: (to: string, at: Side | 'centre') => !!dragged && !!dropped(dragged, to, at),
    dropAt(to: string, at: Side | 'centre') {
      drag(null) // its tab may be gone by now (moved), so it never sees its dragend
      const tree = dragged && dropped(dragged, to, at)
      if (tree) focusOn(reveal(cur.current, tree, dragged), dragged)
    },
    over,
    // over a tab of a row: the dragged pane would go before it, or after it
    overTab: (to: string, after: boolean) =>
      dragged && (over?.to !== to || over.after !== after) && setOver({ to, after }),
    dropTab(to: string, after: boolean) {
      drag(null)
      if (dragged) putTab(dragged, to, after)
    },
  }
}
