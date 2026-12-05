// The subchat panel's state: each chat's open subchat or built-in subagent (its call), the one the open chat shows,
// and the panel composer's refs.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { key, rows, select, type Key } from '../../client/store.ts'
import type { Row } from '../app-types.ts'
import type { TextBox } from '../chip-text.tsx'

export function useSub(cur: Row | undefined) {
  const [subs, setSubs] = useState<Record<Key, Key>>({})
  const [natives, setNatives] = useState<Record<Key, string>>({})
  const drop =
    (parent: Key) =>
    <T>({ [parent]: _, ...m }: Record<Key, T>) =>
      m
  // focus: the panel has the focus, so dropped and pasted files and the y/n keys go to it
  const [focus, setFocus] = useState(false)
  const input = useRef<TextBox>(null)
  const hist = useRef<{ k?: Key; i: number; draft: string; shown: string }>({ i: -1, draft: '', shown: '' })
  const typeIn = useRef(false) // a panel opened by an act takes the focus; a parent revisited with its panel open does not
  const open = (parent: Key, sub: Key) => (
    (typeIn.current = true),
    setSubs((m) => ({ ...m, [parent]: sub })),
    setNatives(drop(parent))
  )
  const openNative = (parent: Key, call: string) => (
    setSubs(drop(parent)),
    setNatives((m) => ({ ...m, [parent]: call }))
  )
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
  const native = cur && !row ? natives[cur.key] : undefined
  const close = () => (cur && (setSubs(drop(cur.key)), setNatives(drop(cur.key))), setFocus(false))
  return { row, native, focus: focus && !!row, setFocus, input, hist, open, openNative, close }
}
