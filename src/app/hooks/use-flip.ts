import { useLayoutEffect, useRef, type RefObject } from 'react'

import { ageOf, MOTION_MS, type Motion } from '../../client/motion.ts'
import { reduced } from '../prefs.ts'

const EASE = 'cubic-bezier(.2,0,0,1)'
// A row as one read saw it: its top in the line, its group (its lane, or the release candidate's), where it stood.
export type Seen = { top: number; group: string; left: number; y: number }
type Row = Seen & { el: HTMLElement; rect: DOMRect }
type Chip = { left: number; y: number } // a backlog row, where it stood
export type Move =
  | { k: string; move: 'slide'; dy: number }
  | { k: string; move: 'grow'; dx: number; dy: number }
  | { k: string; move: 'fade' }
  | { k: string; move: 'leave'; to: 'up' | 'down' | 'right' }

// Factory › Line (DD-130, DD-133): how rows move between two reads, when motion.ts noted the change (fresh). Rows and
// backlog rows by host/project/key (a chip's key has no host: project/key). A row seen in another group slides from
// there; one just on the line grows out of its backlog row, else fades in; one gone falls away (down) when dropped,
// rises (up) when its ticket is back in the backlog, else rolls off right. Reduced motion (calm): none.
export function flipMoves(
  last: Map<string, Seen>,
  next: Map<string, Seen>,
  chips: Map<string, Chip>,
  chipsNow: Map<string, Chip>,
  calm: boolean,
  fresh: (m: Motion, k: string) => boolean,
): Move[] {
  if (calm) return []
  const chipOf = (m: Map<string, Chip>, k: string) => m.get(k.slice(k.indexOf('/') + 1))
  const out: Move[] = []
  for (const [k, now] of next) {
    const was = last.get(k)
    if (was) {
      if (was.group !== now.group && Math.abs(was.top - now.top) > 1)
        out.push({ k, move: 'slide', dy: was.top - now.top })
      continue
    }
    if (!fresh('arrive', k)) continue
    const c = chipOf(chips, k)
    out.push(c ? { k, move: 'grow', dx: c.left - now.left, dy: c.y - now.y } : { k, move: 'fade' })
  }
  for (const k of last.keys())
    if (!next.has(k) && fresh('step', k))
      out.push({ k, move: 'leave', to: chipOf(chipsNow, k) ? 'up' : fresh('drop', k) ? 'down' : 'right' })
  return out
}

// Each render reads every row's top in the scrolled .fac-body (its scroll added: a scroll between two reads moves no
// row) and the backlog's rows, then draws flipMoves on the row's card.
export function useFlip(box: RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, Row>()),
    chips = useRef(new Map<string, Chip>())
  useLayoutEffect(() => {
    const body = box.current?.querySelector<HTMLElement>('.fac-body')
    if (!body) return
    const view = body.getBoundingClientRect(),
      at = view.top - body.scrollTop,
      next = new Map<string, Row>(),
      chipsNow = new Map<string, Chip>()
    // a chip under each project of its tracker: a drop into any of them grows from it
    for (const c of body.querySelectorAll<HTMLElement>('.bk[data-backlog][data-key]')) {
      const r = c.getBoundingClientRect()
      for (const id of c.dataset.backlog!.split(' ')) chipsNow.set(`${id}/${c.dataset.key}`, { left: r.left, y: r.top })
    }
    for (const el of body.querySelectorAll<HTMLElement>('.fac-row[data-lane]')) {
      const rect = el.getBoundingClientRect()
      next.set(el.dataset.inspect ?? '', {
        top: rect.top - at,
        group: el.closest('[data-joined]') ? 'joined' : el.dataset.lane!,
        left: rect.left,
        y: rect.top,
        el,
        rect,
      })
    }
    const fresh = (m: Motion, k: string) => ageOf(m, k) < MOTION_MS
    for (const m of flipMoves(last.current, next, chips.current, chipsNow, reduced(), fresh)) {
      if (m.move === 'leave') {
        ghost(last.current.get(m.k)!, m.to, at, view)
        continue
      }
      const from: Keyframe =
        m.move === 'slide'
          ? { transform: `translateY(${m.dy}px)` }
          : m.move === 'grow'
            ? { transform: `translate(${m.dx}px, ${m.dy}px)`, opacity: 0.4 }
            : { transform: 'translateY(-6px)', opacity: 0 }
      next.get(m.k)!.el.animate?.([from, { transform: 'none', opacity: 1 }], {
        duration: m.move === 'slide' ? 450 : m.move === 'grow' ? 650 : 300,
        easing: EASE,
      })
    }
    last.current = next
    chips.current = chipsNow
  })
}

const LEAVE = { up: 'translateY(-40px)', down: 'translateY(18px)', right: 'translateX(120px)' }
// A row gone from the line, drawn once more where it stood, sent off and taken away (the line's own row is React's);
// one dropped greys as it falls. at: the line's top now (a scroll since moves it); one scrolled out of view goes as it is.
function ghost(s: Row, to: keyof typeof LEAVE, at: number, view: DOMRect) {
  const y = at + s.top
  if (y + s.rect.height < view.top || y > view.bottom) return
  const t = s.el.cloneNode(true)
  if (!(t instanceof HTMLElement)) return
  t.classList.add('fac-ghost')
  Object.assign(t.style, { left: `${s.rect.left}px`, top: `${y}px`, width: `${s.rect.width}px`, margin: '0' })
  document.body.append(t)
  const a = t.animate?.(
    [
      { transform: 'none', opacity: 1, filter: 'grayscale(0)' },
      { transform: LEAVE[to], opacity: 0, filter: to === 'down' ? 'grayscale(1)' : 'none' },
    ],
    { duration: 600, easing: EASE },
  )
  if (a) a.onfinish = () => t.remove()
  else t.remove()
}
