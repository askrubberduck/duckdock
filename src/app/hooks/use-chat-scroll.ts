import { type UIEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { type Group, type Item, type Thread } from '../../client/chat/transcript.ts'
import { notify } from '../../client/notices.ts'
import { hasOlder, loadOlder, pinned, release, state, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { SessionEvent } from '../../protocol.ts'

// Hide an edge as soon as the last pixel there is visible. Sticky scrolling has a larger threshold.
function chatEdges(el: HTMLElement) {
  el.toggleAttribute('data-more-top', el.scrollTop > 1)
  el.toggleAttribute('data-more-bottom', el.scrollTop + el.clientHeight < el.scrollHeight - 1)
}

// Where chat k's transcript (el) stands: at its end while it follows, at a search hit, or where the human scrolled, with
// the older pages that a scroll up loads. One chat for a mount (its key). turns: memoized, a new one when the rows
// change. folded: a clear hides the earlier rows, so no page loads by itself. unfold: opens the fold that holds a hit.
export function useChatScroll({
  k,
  events,
  turns,
  folded,
  sending,
  unfold,
}: {
  k: Key
  events: SessionEvent[]
  turns: { shown: (Item | Group | Thread)[] }[]
  folded: boolean
  sending: boolean
  unfold: (x: Group | Thread) => void
}) {
  const el = useRef<HTMLDivElement>(null)
  // A search hit this chat opens at (store.ts reach): not at its end while its pages load, then at the hit.
  const target = state.target?.k === k ? state.target : null
  const [stuck, setStuck] = useState(!target)
  const follow = useRef(stuck) // stuck as of now: a scroll and a resize in one frame come before the next render
  const top = useRef(0) // scrollTop as last seen
  const seen = useRef(0) // events when the user scrolled away
  const older = useRef<{ h: number; first: number } | null>(null) // scrollHeight and first seq while older events load
  // The log reads out rows added live, never history: it is silent until the first render with events and while a
  // page of older ones comes in or shows.
  const [live, setLive] = useState(false)
  const more = hasOlder(k) && !folded

  const toEnd = () => {
    const c = el.current!
    c.scrollTop = c.scrollHeight
    top.current = c.scrollTop
  }
  const stick = (on: boolean) => {
    follow.current = on
    setStuck(on)
    if (on) toEnd()
    else seen.current = events.length
  }
  const loadMore = () => {
    if (older.current || !events[0]) return
    const first = events[0].seq
    older.current = { h: el.current!.scrollHeight, first }
    setLive(false)
    // nothing came (refused): done; else the render with them keeps the view (the store renders them later)
    void loadOlder(k).finally(
      () => void (state.events.get(k)?.[0]?.seq === first && ((older.current = null), setLive(true))),
    )
  }
  const onScroll = (c: HTMLElement) => {
    chatEdges(c)
    const end = c.scrollHeight - c.clientHeight,
      left = end - c.scrollTop,
      was = top.current
    top.current = c.scrollTop
    // The event comes after the content may have grown: only a move up ends the follow, never the distance alone. The
    // browser moves the view up too, when the content gets shorter than where it stood.
    const on = left <= 1 || (left < 40 && c.scrollTop > was) || (follow.current && (c.scrollTop > was - 1 || end < was))
    if (on !== follow.current) stick(on)
    if (c.scrollTop < 40 && more) loadMore()
  }

  // a send goes to the end from wherever the human had scrolled, a queued one too
  useLayoutEffect(() => void (sending && stick(true)), [sending])
  useLayoutEffect(() => {
    const c = el.current
    if (!c) return
    const o = older.current
    if (o && events[0]?.seq !== o.first) ((c.scrollTop += c.scrollHeight - o.h), (older.current = null)) // keep the view
    // rows that fold as others come can leave the height as it was, yet the browser has moved the view
    else if (follow.current) toEnd()
    // a search hit placed, or rows folded, with the end in view: no scroll event says so (no height: a page hides the chat)
    else if (!target && c.clientHeight && c.scrollHeight - c.scrollTop - c.clientHeight <= 1) stick(true)
  })
  useLayoutEffect(() => void (target && stick(false)), [target])
  // The hit in the top third, lit 2 s: the last item at or before its seq (a folded group holding it opens). None at
  // its seq (rewound, cleared): it says so and stands at the one before.
  useLayoutEffect(() => {
    const c = el.current
    if (!c || !target?.ready) return
    // the narrowest anchor whose range holds it (a thread shows at its last member, its range from its first), else
    // the last before it
    const all = [...c.querySelectorAll<HTMLElement>('.ev-at')],
      span = (a: HTMLElement) => Number(a.dataset.last) - Number(a.dataset.seq),
      held = all.filter((a) => Number(a.dataset.seq) <= target.seq && Number(a.dataset.last) >= target.seq)
    const holds = held.reduce<HTMLElement | undefined>((m, a) => (!m || span(a) < span(m) ? a : m), undefined),
      at = holds ?? all.findLast((a) => Number(a.dataset.seq) <= target.seq)
    if (!holds) notify(t('toast.matchGone'), 'error')
    if (at) {
      const fold =
        holds
        && turns
          .flatMap((x) => x.shown)
          .find((x) => (x.k === 'group' || x.k === 'thread') && x.seq === Number(at.dataset.seq))
      if (fold) unfold(fold as Group | Thread)
      c.scrollTop += at.getBoundingClientRect().top - c.getBoundingClientRect().top - Math.floor(c.clientHeight / 3)
      if (!fold) onScroll(c) // a hit in the last screen may move nothing: at the end it follows again
      const row = at.nextElementSibling
      row?.classList.add('hit-flash')
      setTimeout(() => row?.classList.remove('hit-flash'), 2000)
    }
    release(k)
  }, [target, turns])
  // Any change of the view's or the content's height keeps the end in view while it follows; no scroll event says so.
  useLayoutEffect(() => {
    const c = el.current
    if (!c || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (follow.current) toEnd()
      c.parentElement?.style.setProperty('--chat-gutter', `${c.offsetWidth - c.clientWidth}px`)
      chatEdges(c)
    })
    ro.observe(c)
    if (c.firstElementChild) ro.observe(c.firstElementChild)
    return () => ro.disconnect()
  }, [])
  useEffect(() => (pinned(k, stuck), () => pinned(k, false)), [k, stuck])
  useEffect(() => void (!live && events.length && !older.current && setLive(true)))
  // a long turn folds into a few lines: older pages come in until the view is full, as nothing there scrolls to them
  useEffect(() => {
    const c = el.current
    if (c?.clientHeight && c.scrollHeight <= c.clientHeight && more && !target) loadMore()
  }, [turns])

  // The last match at the view's top, at once: the follow of the end would stop a smooth scroll before its first step.
  const reveal = (selector: string) => {
    const c = el.current
    if (!c) return
    ;[...c.querySelectorAll(selector)].at(-1)?.scrollIntoView({ block: 'start' })
    onScroll(c)
  }

  return {
    el,
    reveal,
    onScroll: (e: UIEvent<HTMLElement>) => onScroll(e.currentTarget),
    live,
    quiet: () => setLive(false), // earlier rows are about to show
    loadMore: more ? loadMore : undefined, // none: no older page to offer
    toEnd: stuck ? undefined : () => stick(true), // none: it is there
    unseen: events.length - seen.current,
  }
}
