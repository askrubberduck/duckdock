import { type useRenderer } from '@opentui/react'
import { useRef, useEffect } from 'react'

import { watchAttention } from '../../client/attention.ts'
import { onTick, TICK_MS } from '../../client/clock.ts'
import { prefsRead } from '../../client/scope.ts'
import { type Mark, rows, chatMark, state } from '../../client/store.ts'
import { type Client, key } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { boardOf } from '../items/board.ts'
import { titleOf } from '../keys.ts'
import { notifySeq } from '../notify.ts'
import { type Away } from './use-away.ts'
import { type Nav } from './use-nav.ts'

type TitleModel = Pick<Away, 'away'>
  & Pick<Nav, 'cur' | 'pop' | 'view'> & { client: Client; covered: boolean; r: ReturnType<typeof useRenderer> }
// The terminal tab's title, and the call to the human (a desktop notification or the bell).
export function useTitle(m: TitleModel) {
  const { away, client, covered, cur, pop, r, view } = m
  // The terminal tab: its title counts waiting and unread chats, and a notification or the bell (at most every 3 s,
  // prefs' notify) calls the human to a chat off screen: its title says which. The title is hostd's, redacted there. Nothing while away: the child owns the terminal. While a chat works its spinner steps
  // in the title alone, from the shared tick (no render per frame).
  const marks = useRef<Map<string, Mark | undefined>>(undefined)
  const titled = useRef(''),
    rang = useRef(0),
    spin = useRef<() => void>(undefined), // leaves the tick
    you = useRef<number>(undefined) // the boards' posts tagging the human, the open board's left out
  const frame = () => Math.floor(Date.now() / TICK_MS)
  const ring = (text: string) => {
    const bell = prefsRead().notify ?? 'notify'
    if (bell === 'off' || Date.now() - rang.current < 3000) return
    rang.current = Date.now()
    process.stdout.write(notifySeq(text, bell))
  }
  // The chat on screen: a popup over it still shows it. A chat calls by client/attention.ts's rule.
  const now = useRef({ away, shown: view === 'chats' && !covered ? cur?.key : undefined })
  now.current = { away, shown: view === 'chats' && !covered ? cur?.key : undefined }
  useEffect(
    () =>
      watchAttention(client, (host, s) => {
        const { away, shown } = now.current
        if (!away && key(host, s.id) !== shown) ring(t('tui.notify.waits', { chat: s.title.trim() || s.id }))
      }),
    [client],
  )
  const retitle = (s: string) =>
    void (s !== titled.current && !r.isDestroyed && r.setTerminalTitle((titled.current = s)))
  useEffect(() => {
    if (away) return void (spin.current?.(), (spin.current = undefined), (titled.current = ''))
    const next = new Map(rows().map((x) => [x.key, chatMark(x.host.name, x.session)]))
    const b = boardOf(pop),
      tagged = state.hosts.reduce(
        (n, h) =>
          n + h.projects.reduce((k, p) => k + (b?.host === h.name && b.project === p.id ? 0 : (p.boardYou ?? 0)), 0),
        0,
      )
    const a = titleOf(next, frame(), { was: you.current, now: tagged })
    marks.current = next
    you.current = tagged
    retitle(a.title)
    if (a.ring) ring(t('tui.notify.board'))
    if (a.working && !spin.current)
      spin.current = onTick(() => retitle(titleOf(marks.current!, frame(), { now: you.current ?? 0 }).title))
    else if (!a.working && spin.current) (spin.current(), (spin.current = undefined))
  })
  useEffect(() => () => spin.current?.(), [])
  const leave = () => void (spin.current?.(), (spin.current = undefined)) // leaves the tick

  return { leave }
}
export type Title = ReturnType<typeof useTitle>
