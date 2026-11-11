import { useLayoutEffect, useRef, type RefObject } from 'react'

import { reduced } from '../prefs.ts'

// Factory › Line (DD-130): a row that changed lanes slides from where it stood (FLIP). Each render reads every row's
// top in the scrolled .fac-body (its scroll added: a scroll between two reads moves no row) and its lane, by its
// host/project/key (its key button's data-inspect); a row it saw in another lane is moved back by the difference.
export function useFlip(box: RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, { top: number; lane: string }>())
  useLayoutEffect(() => {
    const body = box.current?.querySelector<HTMLElement>('.fac-body')
    if (!body) return
    const at = body.getBoundingClientRect().top - body.scrollTop,
      next = new Map<string, { top: number; lane: string }>()
    for (const el of body.querySelectorAll<HTMLElement>('tr[data-lane]')) {
      const k = el.querySelector<HTMLElement>('[data-inspect]')?.dataset.inspect ?? '',
        now = { top: el.getBoundingClientRect().top - at, lane: el.dataset.lane! },
        was = last.current.get(k)
      next.set(k, now)
      const dy = was ? was.top - now.top : 0
      // its cells move, not the row: WebKit (the Tauri app) does not transform a table row
      if (was && was.lane !== now.lane && Math.abs(dy) > 1 && !reduced())
        for (const td of el.children)
          td.animate?.([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
            duration: 450,
            easing: 'cubic-bezier(.2,0,0,1)',
          })
    }
    last.current = next
  })
}
