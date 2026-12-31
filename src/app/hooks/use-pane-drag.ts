// A tab dragged to a group (layout/split.tsx Drop) or to a place in a tab row (panes/bar.tsx): which pane, where it may
// drop, and the drop (usePanes).
import { useEffect, useState } from 'react'

import type { WsLayout } from '../../client/domains/layout.ts'
import { groupOf, move, moveAt, place, strands, type Side } from '../../client/layout.ts'
import { reveal } from './panes-area.ts'

// What drags, and the tab it would drop beside. there: whether what drags is still on screen.
export function useDragged(there: (p: string) => boolean) {
  const [dragged, drag] = useState<string | null>(null)
  const [over, setOver] = useState<{ to: string; after: boolean } | null>(null)
  // A drag whose tab went away (its terminal ended, its child removed) never sees its dragend: any drag's end or drop
  // ends it, and so does its pane gone. The drop's listener bubbles: in capture, its render would unmount the Drop under
  // the pointer before React gives that Drop the drop.
  useEffect(() => {
    if (!dragged) return void (over && setOver(null))
    if (!there(dragged)) return drag(null)
    const end = () => drag(null)
    addEventListener('dragend', end, true)
    addEventListener('drop', end)
    return () => (removeEventListener('dragend', end, true), removeEventListener('drop', end))
  })
  return {
    dragged,
    drag,
    over,
    // over a tab of a row: the dragged pane would go before it, or after it; null: over none
    overTab: (to: string | null, after: boolean) => {
      if (to === null) setOver(null)
      else if (dragged && (over?.to !== to || over.after !== after)) setOver({ to, after })
    },
  }
}

export function usePaneDrag(cur: { current: WsLayout }, focusOn: (next: WsLayout, p: string) => void) {
  const { dragged, drag, over, overTab } = useDragged((p) => !!groupOf(cur.current.tree, p))
  // The tree after the dragged pane drops on the group of to (its edge: a new group there; its centre: into it); null:
  // the same tree or a stranded main area (layout.ts strands), so no drop there.
  const dropped = (p: string, to: string, at: Side | 'centre') => {
    const t = cur.current.tree
    if (strands(t, p, to)) return null
    const n = at === 'centre' ? move(t, p, to) : place(t, p, to, at)
    return JSON.stringify(n) === JSON.stringify(t) ? null : n
  }
  const putTab = (pane: string, to: string, after: boolean) => {
    const t = cur.current.tree
    if (!strands(t, pane, to)) focusOn(reveal(cur.current, moveAt(t, pane, to, after), pane), pane)
  }
  return {
    dragged,
    drag,
    putBeside(pane: string, to: string, side: Side) {
      const tree = dropped(pane, to, side)
      if (tree) focusOn(reveal(cur.current, tree, pane), pane)
    },
    putTab, // a pane's tab before or after another's: a drop, or its menu's Move left and right
    canDrop: (to: string, at: Side | 'centre') => !!dragged && !!dropped(dragged, to, at),
    dropAt(to: string, at: Side | 'centre') {
      drag(null) // its tab may be gone by now (moved), so it never sees its dragend
      const tree = dragged && dropped(dragged, to, at)
      if (tree) focusOn(reveal(cur.current, tree, dragged), dragged)
    },
    over,
    overTab,
    dropTab(to: string, after: boolean) {
      drag(null)
      if (dragged) putTab(dragged, to, after)
    },
  }
}
