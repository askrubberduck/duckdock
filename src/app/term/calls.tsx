/** @jsxImportSource react */
// What a terminal's program says to the human (client/attention.ts), as the app shows it: its word on the terminal's tab
// and row, and when the human has seen it.
import { useEffect, useRef } from 'react'

import { termSaid } from '../../client/attention.ts'
import { PROGRAM_ROLE, programWord, type Said as Word } from '../../client/look.ts'
import { shellPane } from '../../client/spaces.ts'
import { seeCall, state } from '../../client/store.ts'
import type { HostTerm } from '../../protocol.ts'
import { isPhone } from '../phone/phone.tsx'

// A program's own word on its state in its role's colour, a script's or a terminal's; idle says nothing.
export function Said({ s, lead = '', className = '' }: { s?: Word; lead?: string; className?: string }) {
  const word = programWord(s)
  return s && word ? <span className={`${className} ${PROGRAM_ROLE[s.state]}`.trim()}>{lead + word}</span> : null
}
export const saidOn = (host: string, row?: HostTerm) => row && termSaid(row, state.seen.get(shellPane(host, row)))

// The terminals on screen, by pane: what they say needs no notification. One under another page is not.
export const inView = new Set<string>()
// Right after a terminal's body, which it watches. on: it shows. Its call is seen once it has the focus, on a phone once it shows.
export function Seen({ host, row, on }: { host: string; row?: HostTerm; on: boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  const pane = on && row && shellPane(host, row),
    at = row?.call?.at
  const look = () => {
    if (!pane || !at || !inView.has(pane)) return
    const focused = isPhone() || ref.current?.parentElement?.contains(document.activeElement)
    if (focused && document.hasFocus()) seeCall(pane, at)
  }
  const now = useRef(look)
  now.current = look
  // a new call leaves the pane in view: its notification asks inView before this effect could run again
  useEffect(() => {
    if (!pane) return
    const look = () => now.current()
    const eye = new IntersectionObserver((xs) => {
      if (xs.at(-1)!.isIntersecting) inView.add(pane)
      else inView.delete(pane)
      look()
    })
    let term = ref.current!.previousElementSibling // under it, its strips and keys come and go
    while (term && !term.classList.contains('term')) term = term.previousElementSibling
    if (term) eye.observe(term)
    addEventListener('focus', look)
    document.addEventListener('focusin', look)
    return () => {
      eye.disconnect()
      inView.delete(pane)
      removeEventListener('focus', look)
      document.removeEventListener('focusin', look)
    }
  }, [pane])
  useEffect(look, [pane, at])
  return (
    <span
      ref={ref}
      hidden
    />
  )
}
