import { useEffect, useRef, useState, type RefObject } from 'react'

import { reduced } from '../prefs.ts'

// Factory › Line (DD-139): the belt under a station being worked on, as the design's: its ticks run at BELT_PX_S while
// the line runs, ease to a stop over BELT_EASE_MS when it halts and back on resume (cubic out). One frame loop sets
// --bx on each belt's stations (box's [data-belt] .fac-sts): it runs only while n belts are drawn, the page is shown
// and motion is not reduced (its media query followed), and sleeps once the belt stands. On the first read it is at
// speed or still, no easing.
export const BELT_PX_S = 26,
  BELT_EASE_MS = 420,
  BELT_TICK = 9 // px between two ticks: the offset wraps there
// The belt's speed (0 still, 1 full) t ms after it was set going from `from` to `to`.
export const beltSpeed = (from: number, to: number, t: number) => {
  const k = Math.min(1, Math.max(0, t / BELT_EASE_MS))
  return from + (to - from) * (1 - (1 - k) ** 3)
}
const REDUCE = '(prefers-reduced-motion: reduce)'

export function useBelt(box: RefObject<HTMLElement | null>, on: boolean, n: number) {
  const s = useRef({ v: on ? 1 : 0, from: on ? 1 : 0, to: on ? 1 : 0, t0: 0, off: 0, last: 0 })
  // a change of the page's visibility or of reduced motion: looked at again
  const [woke, wake] = useState(0)
  useEffect(() => {
    const bump = () => wake((x) => x + 1),
      mq = typeof matchMedia === 'undefined' ? undefined : matchMedia(REDUCE)
    globalThis.document?.addEventListener('visibilitychange', bump)
    mq?.addEventListener?.('change', bump)
    return () => (
      globalThis.document?.removeEventListener('visibilitychange', bump),
      mq?.removeEventListener?.('change', bump)
    )
  }, [])
  const b = s.current,
    to = on ? 1 : 0
  // the line halted or resumed: the speed eases from where it is
  if (b.to !== to) Object.assign(b, { from: b.v, to, t0: typeof performance === 'undefined' ? 0 : performance.now() })
  useEffect(() => {
    if (!n || reduced() || globalThis.document?.hidden || typeof requestAnimationFrame === 'undefined') return
    let raf = 0
    const frame = (t: number) => {
      const dt = (t - b.last) / 1000
      b.last = t
      b.v = beltSpeed(b.from, b.to, t - b.t0)
      b.off = (b.off + b.v * BELT_PX_S * dt) % BELT_TICK
      for (const el of box.current?.querySelectorAll<HTMLElement>('[data-belt] .fac-sts') ?? [])
        el.style.setProperty('--bx', `${b.off.toFixed(2)}px`)
      raf = b.v > 0.001 || t - b.t0 < BELT_EASE_MS ? requestAnimationFrame(frame) : 0
    }
    b.last = performance.now()
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [n > 0, to, woke])
}
