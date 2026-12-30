// A chat's children beside it (panes/sub.tsx): the one each chat shows in its slot, not kept (a chat switch shows the
// other chat's), and which child pane has the focus (its composer takes the keys and the dropped files).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { parentOf } from '../../client/chat/children.ts'
import { chatOf } from '../../client/layout.ts'
import { key, rows, select, type Key } from '../../client/store.ts'
import type { Row } from '../app-types.ts'
import { childPane, type Child } from './panes-area.ts'
import type { Panes } from './use-panes.ts'

export const SLOT = 'slot' // the focus of the slot's child; a moved-out child's is its pane

// The one composer that takes the keys and the dropped files: a child's clicked into, else the focused pane's chat (a
// workspace chat or a moved-out subchat), else App's: the new chat's form (it shows in place of the focused chat,
// layout/main-area.tsx composeIn) or the composer under All changes.
export const ownerOf = (focus: string | null, composing: boolean, pane: string) =>
  focus ?? (!composing && chatOf(pane) ? pane : 'app')

export function useChildren({
  cur,
  pinned,
  panes,
  typeAt,
}: {
  cur: Row | undefined
  pinned: (k: Key) => boolean
  panes: Pick<Panes, 'has' | 'setView'>
  typeAt: (pane: string) => void // a pane's composer takes the focus
}) {
  const [slots, setSlots] = useState<Record<Key, Child>>({})
  const [focus, setFocus] = useState<string | null>(null)
  const typeIn = useRef(false) // a child opened by an act takes the focus; a chat revisited with its slot open does not
  const back = useRef<Key | undefined>(undefined) // the chat open before a moved-out child was picked
  // The one way to open a chat's child: pinned, its tab; moved out, its pane (after the menu that opened it has put
  // the focus back on its button, in the chat's group); else its parent's slot, its composer focused once it comes in.
  const open = (parent: Key, c: Child) => {
    const p = childPane(c)
    if ('sub' in c && pinned(c.sub)) return select(c.sub)
    if (panes.has(p)) return void setTimeout(() => panes.setView(p))
    const was = slots[parent]
    if (!was || childPane(was) !== p) typeIn.current = 'sub' in c // a chat's composer; a subagent has none
    setSlots((m) => ({ ...m, [parent]: c }))
  }
  // A child picked (its row, a notification, a fork just made, a review card) opens where it lives: pinned, in its own
  // tab; moved out, in its pane, the chat before it staying open; else in its parent's slot, the parent open. A parent
  // not here (gone, not synced yet) leaves it open as it is.
  useLayoutEffect(() => {
    if (!cur) return
    const p = parentOf(cur.session),
      pk = p && key(cur.host.name, p),
      of = pk && rows().find((r) => r.key === pk)
    // a bot's task stands alone: its conversation is a page of its own
    if (!pk || !of || of.session.talk || pinned(cur.key)) return void (back.current = cur.key)
    const pane = childPane({ sub: cur.key })
    if (panes.has(pane)) {
      panes.setView(pane)
      setTimeout(() => typeAt(pane)) // once it is in
      return select(back.current ?? pk)
    }
    open(pk, { sub: cur.key })
    typeIn.current = true // picked again too: the slot closed for this render and comes in anew
    select(pk)
  }, [cur?.key, cur && pinned(cur.key)]) // unpinned while open: back to its slot
  // a slot's chat archived or removed: its entry goes, so it never comes back
  const live = new Set(rows().flatMap((r) => (r.session.archivedAt ? [] : [r.key])))
  const gone = Object.entries(slots).flatMap(([k, x]) => ('sub' in x && !live.has(x.sub) ? [k] : []))
  useEffect(() => {
    if (gone.length) setSlots((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !gone.includes(k))))
  }, [gone.join()])
  const c = cur && slots[cur.key]
  const close = () => (cur && setSlots(({ [cur.key]: _, ...m }) => m), setFocus((f) => (f === SLOT ? null : f)))
  return {
    slot: c && !(cur && gone.includes(cur.key)) && !panes.has(childPane(c)) ? c : undefined,
    focus,
    setFocus,
    typeIn,
    open,
    close,
  }
}
