import { useLayoutEffect, useRef, type RefObject } from 'react'

// prefers-reduced-motion: CSS motion is off by ui.css; motion in script asks this.
export const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

// Factory › Line (DD-130): a row that changed lanes slides from where it stood (FLIP). Each render reads every row's
// top in box and its lane, by project/key; a row it saw in another lane is moved back by the difference and let go.
export function useFlip(box: RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, { top: number; lane: string }>())
  useLayoutEffect(() => {
    const root = box.current
    if (!root) return
    const at = root.getBoundingClientRect().top,
      next = new Map<string, { top: number; lane: string }>()
    for (const el of root.querySelectorAll<HTMLElement>('tr[data-lane]')) {
      const k = `${el.closest<HTMLElement>('[data-project]')?.dataset.project}/${el.dataset.key}`,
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
