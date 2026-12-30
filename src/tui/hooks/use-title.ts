import { type useRenderer } from '@opentui/react'
import { useRef, useEffect } from 'react'

import { noteOfCall, watchAttention, watchCalls } from '../../client/attention.ts'
import { onTick, TICK_MS } from '../../client/clock.ts'
import { scriptDone } from '../../client/ports/scripts.ts'
import { prefsRead, readTerms } from '../../client/scope.ts'
import { type Mark, rows, chatMark, state } from '../../client/store.ts'
import { type Client, key } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { boardOf } from '../items/board.ts'
import { titleOf } from '../keys.ts'
import { notifySeq } from '../notify.ts'
import { type Away } from './use-away.ts'
import { type Nav } from './use-nav.ts'

type TitleModel = Pick<Away, 'away'>
  & Pick<Nav, 'at' | 'cur' | 'pop' | 'view'> & {
    client: Client
    covered: boolean
    term?: string
    r: ReturnType<typeof useRenderer>
  }
// The terminal tab's title, and the call to the human (a desktop notification or the bell).
export function useTitle(m: TitleModel) {
  const { at, away, client, covered, cur, pop, r, view } = m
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
  // The chat or the workspace's scripts on screen: a popup over them still shows them. A chat calls by
  // client/attention.ts's rule, a script's end by client/ports/scripts.ts's.
  const onScreen = {
    away,
    term: m.term, // the terminal pane's
    shown: view === 'chats' && !covered ? cur?.key : undefined,
    scripts: view === 'scripts' && !covered && at?.w ? key(at.h.name, at.w.id) : undefined,
  }
  const now = useRef(onScreen)
  now.current = onScreen
  useEffect(
    () =>
      watchAttention(client, (host, s) => {
        const { away, shown } = now.current
        if (!away && key(host, s.id) !== shown) ring(t('tui.notify.waits', { chat: s.title.trim() || s.id }))
      }),
    [client],
  )
  useEffect(() => {
    const { off } = watchCalls(
      client,
      (host) => readTerms(client.call, host),
      (pane, x) => {
        const { title, body } = noteOfCall(pane, x)
        if (!now.current.away && now.current.term !== pane) ring(`${title}: ${body}`)
      },
    )
    return () => void off()
  }, [client])
  useEffect(
    () =>
      client.on((u) => {
        if (u.type !== 'scriptExit' || now.current.away || key(u.host, u.workspace) === now.current.scripts) return
        const done = scriptDone(u)
        if (done) ring(`${done.where}: ${done.text}`)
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
