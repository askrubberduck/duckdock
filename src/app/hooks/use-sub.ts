// The subchat panel's state: each chat's open subchat, the one the open chat shows, and the panel composer's refs.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { key, rows, select, type Key } from '../../client/store.ts'
import type { TextBox } from '../chip-text.tsx'
import type { Row } from '../modals.tsx'

export function useSub(cur: Row | undefined) {
  const [subs, setSubs] = useState<Record<Key, Key>>({})
  // focus: the panel has the focus, so dropped and pasted files and the y/n keys go to it
  const [focus, setFocus] = useState(false)
  const input = useRef<TextBox>(null)
  const sending = useRef(false)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' })
  const typeIn = useRef(false) // a panel opened by an act takes the focus; a parent revisited with its panel open does not
  const open = (parent: Key, sub: Key) => ((typeIn.current = true), setSubs((m) => ({ ...m, [parent]: sub })))
  // A subchat picked (its row, a notification, a fork just made) opens in its parent's panel: the parent is the open
  // chat. A parent not here (gone, not synced yet) leaves it open as it is.
  useLayoutEffect(() => {
    const p = cur?.session.parent
    if (!cur || !p) return
    const pk = key(cur.host.name, p)
    if (!rows().some((r) => r.key === pk)) return
    open(pk, cur.key)
    select(pk)
  }, [cur?.key])
  const row = cur && subs[cur.key] ? rows().find((r) => r.key === subs[cur.key] && !r.session.archivedAt) : undefined
  useEffect(() => {
    if (row && typeIn.current) input.current?.focus()
    typeIn.current = false
    if (!row) setFocus(false)
  }, [row?.key])
  const close = () => (cur && setSubs(({ [cur.key]: _, ...m }) => m), setFocus(false))
  return { row, focus: focus && !!row, setFocus, input, sending, hist, open, close }
}
export type SubState = ReturnType<typeof useSub>
