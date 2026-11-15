import { type useRenderer } from '@opentui/react'
import { useRef, useEffect } from 'react'

import { readBell } from '../../client/prefs.ts'
import { type Mark, rows, chatMark, state } from '../../client/store.ts'
import { boardOf } from '../items/board.ts'
import { attention } from '../keys.ts'
import { onTick } from '../views.tsx'
import { type Away } from './use-away.ts'
import { type Nav } from './use-nav.ts'

type TitleModel = Pick<Away, 'away'> & Pick<Nav, 'cur' | 'pop' | 'view'> & { r: ReturnType<typeof useRenderer> }
// The terminal tab's title and bell.
export function useTitle(m: TitleModel) {
  const { away, cur, pop, r, view } = m
  // The terminal tab: its title counts waiting and unread chats, and the bell (at most every 3 s) calls the user
  // to a chat off screen. Nothing while away: the child owns the terminal. While a chat works its spinner steps
  // in the title alone, from the shared tick (no render per frame).
  const marks = useRef<Map<string, Mark | undefined>>(undefined)
  const titled = useRef(''),
    rang = useRef(0),
    bell = useRef(readBell()),
    spin = useRef<() => void>(undefined), // leaves the tick
    you = useRef<number>(undefined) // the boards' posts tagging the human, the open board's left out
  const frame = () => Math.floor(Date.now() / 120)
  const retitle = (s: string) =>
    void (s !== titled.current && !r.isDestroyed && r.setTerminalTitle((titled.current = s)))
  useEffect(() => {
    if (away) return void (spin.current?.(), (spin.current = undefined), (titled.current = ''))
    const next = new Map(rows().map((x) => [x.key, chatMark(x.host.name, x.session)]))
    const b = boardOf(pop),
      now = state.hosts.reduce(
        (n, h) =>
          n + h.projects.reduce((k, p) => k + (b?.host === h.name && b.project === p.id ? 0 : (p.boardYou ?? 0)), 0),
        0,
      )
    const a = attention(marks.current, next, view === 'chats' && !away ? cur?.key : undefined, frame(), {
      was: you.current,
      now,
    }) // a popup over the chat still shows it
    marks.current = next
    you.current = now
    retitle(a.title)
    if (a.ring && bell.current && Date.now() - rang.current >= 3000)
      ((rang.current = Date.now()), process.stdout.write('\x07'))
    if (a.working && !spin.current)
      spin.current = onTick(() =>
        retitle(attention(undefined, marks.current!, undefined, frame(), { now: you.current ?? 0 }).title),
      )
    else if (!a.working && spin.current) (spin.current(), (spin.current = undefined))
  })
  useEffect(() => () => spin.current?.(), [])
  const leave = () => void (spin.current?.(), (spin.current = undefined)) // leaves the tick

  return { bell, leave }
}
export type Title = ReturnType<typeof useTitle>
