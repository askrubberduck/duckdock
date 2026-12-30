import {
  type ScrollBoxRenderable,
  RGBA,
  type OptimizedBuffer,
  TargetChannel,
  type BoxRenderable,
  type MouseEvent,
} from '@opentui/core'
import { type useRenderer } from '@opentui/react'
import { useState, useRef, useEffect, useCallback } from 'react'

import { foldPreview, openKey, type Group, type Thread } from '../../client/chat/transcript.ts'
import { notify } from '../../client/notices.ts'
import { pinned, hasOlder, loadOlder, release, state, taskRuns, type Key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { midTurn } from '../../protocol.ts'
import { type Placed, scrollPct, anchorOf, thumb, edgeTop, newBelow, restoreTop } from '../keys.ts'
import { seqAt } from '../transcript/transcript.tsx'
import { C } from '../views.tsx'
import { type Away } from './use-away.ts'
import { type Chat } from './use-chat.ts'
import { type Nav } from './use-nav.ts'
import { type Seen } from './use-seen.ts'

// The transcript's scroll: read state, its place per chat, the top fade and the scrollbar on the frame.
// At the bottom, or the row before it (where the scrollbox follows again).
const atEnd = (b: ScrollBoxRenderable) => b.scrollTop >= b.scrollHeight - b.viewport.height - 1
// The transcript's entries (keyed ev-<seq>), in content rows.
const entries = (b: ScrollBoxRenderable): Placed[] =>
  b.content
    .getChildren()
    .flatMap((c) => (c.id.startsWith('ev-') ? [{ id: c.id, y: c.y - b.content.y, height: c.height }] : []))
// The top row's text, scrolled up: halfway to the background (a color matrix's offset column carries C.bg).
const FADE = (({ r, g, b }) => new Float32Array([0.5, 0, 0, r / 2, 0, 0.5, 0, g / 2, 0, 0, 0.5, b / 2, 0, 0, 0, 1]))(
  RGBA.fromHex(C.bg),
)
// Scrolled up, a change of `key` (a fold that absorbs earlier rows) keeps the top entry where it
// was: its place is read in the render, on the layout before the change, and put back once the new one moved it.
// Another chat: its own place (transcriptRef). The view scrolled meanwhile (a key, the wheel, the end), another box or
// another chat: nothing is put back.
type Kept = { id: string; off: number; y: number; box: ScrollBoxRenderable; top: number }
export function useKeepTop(ref: { current: ScrollBoxRenderable | null }, chat: unknown, key: string) {
  const at = useRef<{ chat: unknown; key: string; a?: Kept }>({ chat, key })
  const b = ref.current
  if (at.current.key !== key || at.current.chat !== chat) {
    const es = b && at.current.chat === chat && !atEnd(b) ? entries(b) : [],
      a = b ? anchorOf(es, b.scrollTop) : undefined
    at.current = { chat, key, a: a && { ...a, y: es.find((e) => e.id === a.id)!.y, box: b!, top: b!.scrollTop } }
  }
  useEffect(() => {
    const a = at.current.a
    if (!a) return
    let n = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    const put = () => {
      const b = ref.current
      if (b !== a.box || b.scrollTop !== a.top) return
      const x = entries(b).find((e) => e.id === a.id)
      if (!x) return
      if (x.y === a.y) return void (n++ < 20 && (timer = setTimeout(put, 25))) // not laid out yet, or it did not move
      b.scrollTop = Math.max(0, x.y + a.off)
    }
    put()
    return () => clearTimeout(timer)
  }, [chat, key])
}
type ScrollModel = Pick<Nav, 'cur' | 'mainRef' | 'view'>
  & Pick<Seen, 'shownChat'>
  & Pick<Chat, 'cleared' | 'turns' | 'opened' | 'toggleStep'>
  & Pick<Away, 'away'> & { cols: number; lines: number; r: ReturnType<typeof useRenderer> }
export function useScroll(m: ScrollModel) {
  const { away, cleared, cols, cur, lines, mainRef, turns, opened, r, shownChat, toggleStep, view } = m
  // the entries' seqs, as their boxes' ids (ev-<seq>): items, and each turn's footer
  const seqs = turns.flatMap((x) => [...x.shown.map(seqAt), ...(x.turn.end ? [x.turn.end.seq] : [])])
  // A new step can move earlier text into its group, a call that ends leaves the group's preview, and
  // thinking alone goes with its turn's end. Preserve the scroll position across these changes.
  const live = !!cur && midTurn(cur.session.status),
    calls = (g: Group, turn: boolean) =>
      foldPreview(g, turn, (id) => !!cur && taskRuns(cur.key, id))?.tools.map((x) => x.seq) ?? []
  useKeepTop(
    mainRef,
    shownChat,
    turns
      .flatMap((x, n) =>
        x.shown.flatMap((g) =>
          g.k === 'group'
            ? [`${openKey(g)}:${g.items.at(-1)!.seq}:${calls(g, live && n === turns.length - 1).join('+')}`]
            : g.k === 'think'
              ? [openKey(g)]
              : [],
        ),
      )
      .join(),
  )
  // The transcript's scroll state, read every 500 ms while the chat works or sits scrolled up; else only after a
  // scroll (keys, wheel, the edge), which calls look, or a resize.
  const [up, setUp] = useState(false)
  const look = useRef(() => {}),
    lastTop = useRef(-1)
  const working = cur?.session.status === 'working'
  useEffect(() => void (lastTop.current = -1), [shownChat])
  useEffect(() => {
    if (!shownChat) return void (look.current = () => {})
    look.current = () => {
      const last = lastTop.current
      const top = mainRef.current?.scrollTop ?? -1
      const b = mainRef.current,
        up = !!b && !atEnd(b)
      setUp(up)
      if (b) pinned(shownChat, !up) // only from a real read: a chat just opened may be put back scrolled up
      setFaded(top > 0)
      setPct(b ? scrollPct(b.scrollTop, b.scrollHeight, b.viewport.height) : undefined)
      if (b && !up) seen.current.set(shownChat, tailSeq.current)
      if (b && top === 0 && last !== 0 && !cleared.hidden && hasOlder(shownChat)) {
        // The page goes in above: the view keeps its place (once laid out), so the next page waits for the top again.
        const h = b.scrollHeight,
          first = state.events.get(shownChat)?.[0]?.seq
        void loadOlder(shownChat).then(() => {
          let n = 0
          const keep = () => {
            if (mainRef.current !== b) return // another chat
            if (b.scrollHeight !== h) b.scrollTop = b.scrollHeight - h
            else if (n++ < 20) return void setTimeout(keep, 25)
            // the page came and folded into less than a screen: the next one
            if (state.events.get(shownChat)?.[0]?.seq !== first && b.scrollHeight <= b.viewport.height)
              ((lastTop.current = -1), look.current())
          }
          keep()
        })
      }
      lastTop.current = top
    }
    // Not at once: a chat just opened is not laid out yet (its top would read as 0 and load older pages).
    const timer = working || up ? setInterval(() => look.current(), 500) : setTimeout(() => look.current(), 500)
    return () => clearInterval(timer) // a timeout too
  }, [shownChat, working, up, cols, lines, cleared.hidden]) // a resize moves the view too
  const scrolled = () => void setTimeout(() => look.current()) // after the scrollbox has moved
  // Each chat's transcript keeps its place this run (keys.ts anchorOf): saved as it goes (another chat, a panel),
  // put back once laid out, else it opens at the bottom. Scrolled up, the frame's line under it counts entries that came
  // in after the last one seen at the bottom.
  const readAt = useRef(new Map<Key, ReturnType<typeof anchorOf>>())
  const seen = useRef(new Map<Key, number>())
  const tailSeq = useRef(-1)
  tailSeq.current = seqs.at(-1) ?? -1
  useEffect(() => (shownChat ? () => pinned(shownChat, false) : undefined), [shownChat])
  const [faded, setFaded] = useState(false) // content hidden above: the top row fades under the border
  // Only the text fades, in each frame after drawing; the cells' backgrounds and the scrollbar stay.
  useEffect(() => {
    if (!faded || !shownChat) return
    const fade = (buf: OptimizedBuffer) => {
      const v = mainRef.current?.viewport
      if (!v?.width) return
      const m = new Float32Array(v.width * 3)
      for (let i = 0; i < v.width; i++) m.set([v.screenX + i, v.screenY, 1], i * 3)
      buf.colorMatrix(FADE, m, 1, TargetChannel.FG)
    }
    r.addPostProcessFn(fade)
    return () => r.removePostProcessFn(fade)
  }, [faded, shownChat])
  // The chat view's right border is the transcript's scrollbar: the thumb goes over it in each frame, so it moves
  // with every scroll; it never takes the border's colour, the accent while scrolled up. A click or drag on that border scrolls there.
  const [pct, setPct] = useState<number>()
  const frameRef = useRef<BoxRenderable>(null),
    lineRef = useRef(C.dim),
    edgeDrag = useRef(false)
  const framed = view === 'chats' && cur && !away ? cur.key : undefined
  useEffect(() => {
    if (!framed) return
    const draw = (buf: OptimizedBuffer) => {
      const f = frameRef.current,
        b = mainRef.current,
        v = b?.viewport
      const th = f && b && v && thumb(b.scrollTop, b.scrollHeight, v.height)
      if (!th) return
      const fg = RGBA.fromHex(atEnd(b) ? C.text : lineRef.current === C.accent ? C.bright : C.accent)
      for (let i = 0; i < th.size; i++) buf.drawText('┃', f.screenX + f.width - 1, v.screenY + th.at + i, fg)
    }
    r.addPostProcessFn(draw)
    return () => r.removePostProcessFn(draw)
  }, [framed])
  const onEdge = (e: MouseEvent) => {
    const f = frameRef.current,
      b = mainRef.current
    if (!f || !b) return
    if (e.type === 'down') edgeDrag.current = e.button === 0 && e.x === f.screenX + f.width - 1
    if (edgeDrag.current)
      ((b.scrollTop = edgeTop(e.y - b.viewport.screenY, b.scrollHeight, b.viewport.height)), scrolled())
  }
  const below = up && cur ? newBelow(seqs, seen.current.get(cur.key)) : 0
  const readKey = cur?.key
  const transcriptRef = useCallback(
    (b: ScrollBoxRenderable | null) => {
      mainRef.current = b
      const k = readKey,
        a = k ? readAt.current.get(k) : undefined
      if (!b || !k) return
      let n = 0
      const put = () => {
        if (!b.viewport.height) return void (n++ < 20 && setTimeout(put, 25))
        const top = restoreTop(a, entries(b), b.scrollHeight - b.viewport.height)
        if (top !== undefined) ((b.scrollTop = top), scrolled())
      }
      if (a) put()
      return () => {
        readAt.current.set(k, atEnd(b) ? undefined : anchorOf(entries(b), b.scrollTop))
        mainRef.current = null
        ;(setUp(false), setFaded(false), setPct(undefined))
      }
    },
    [readKey],
  )
  // A search hit this chat opens at (store.ts reach), its pages in: once laid out, its entry (the last at or before its
  // seq; none at it, rewound or cleared, says so) goes to the top third, and the jump is over.
  const target = state.target?.k === shownChat ? state.target : null
  useEffect(() => {
    if (!target?.ready) return
    let n = 0
    const seqOf = (e: Placed) => Number(e.id.slice(3))
    // a thread's member: the thread's line (at its last member), opened; a group's: its line, opened
    const run = turns
        .flatMap((x) => x.shown)
        .find((x): x is Thread | Group =>
          x.k === 'thread'
            ? x.run.seqs.includes(target.seq)
            : x.k === 'group' && x.seq <= target.seq && target.seq <= x.items.at(-1)!.seq,
        ),
      seq = run ? seqAt(run) : target.seq
    if (run && !(opened.k === cur?.key && opened.seqs.get(openKey(run)))) toggleStep(openKey(run), false)
    const put = () => {
      const b = mainRef.current,
        es = b ? entries(b) : []
      if ((!b?.viewport.height || !es.length || seqOf(es[0]!) > target.seq) && n++ < 40) return void setTimeout(put, 25)
      const at = es.findLast((e) => seqOf(e) <= seq)
      if (!at || seqOf(at) !== seq) notify(t('toast.matchGone'), 'error')
      if (b && at) ((b.scrollTop = Math.max(0, at.y - Math.floor(b.viewport.height / 3))), scrolled())
      release(target.k)
    }
    put()
  }, [target])
  const toBottom = () => {
    const b = mainRef.current
    if (b) (b.scrollTo(b.scrollHeight), setUp(false), scrolled())
  }

  return {
    scrolled,
    pct,
    frameRef,
    lineRef,
    onEdge,
    below,
    transcriptRef,
    toBottom,
    finding: !!target && !target.ready,
  }
}
export type Scroll = ReturnType<typeof useScroll>
