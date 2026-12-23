// A finger's scroll in a terminal: xterm has none. Its history scrolls here. A program that reads the mouse or has the
// alternate screen gets wheel events, a line each: xterm turns them into its mouse reports or arrows.
import type { Terminal } from '@xterm/xterm'

const SLOP = 8 // px before a touch is a scroll, not a tap
const FADE = 325 // ms: a fling's speed falls to 1/e in it
const SLOWEST = 0.03 // px/ms: a fling ends under it
const RESTED = 60 // ms without a move: the finger stopped before it left

const isHistory = (term: Terminal) =>
  term.buffer.active.type === 'normal' && ['none', 'x10'].includes(term.modes.mouseTrackingMode)

// sending: xterm's onData now comes from the gesture, not from typing. stop: ends a fling.
export function touchScroll(term: Terminal, box: HTMLElement) {
  let from: { x: number; y: number } | null = null, // a touch not decided yet
    last: { x: number; y: number; at: number } | null = null, // the scroll's last point
    speed = 0, // px/ms, down the text
    part = 0, // px not yet a line
    frame = 0,
    caught = false, // this touch stopped a fling: it is no tap
    sending = false
  const stop = () => (cancelAnimationFrame(frame), (frame = 0), (speed = 0))
  const by = (px: number, at: { x: number; y: number }) => {
    const cell = (box.querySelector('.xterm-screen')?.clientHeight ?? 0) / term.rows
    if (!cell) return
    part += px
    const n = Math.trunc(part / cell)
    part -= n * cell
    if (!n) return
    if (isHistory(term)) return term.scrollLines(n)
    sending = true
    try {
      for (let i = 0; i < Math.abs(n); i++)
        term.element?.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: Math.sign(n),
            deltaMode: WheelEvent.DOM_DELTA_LINE,
            clientX: at.x,
            clientY: at.y,
            cancelable: true,
          }),
        )
    } finally {
      sending = false
    }
  }
  const fling = (at: { x: number; y: number }) => {
    const history = isHistory(term)
    let was = performance.now()
    const step = (now: number) => {
      const ms = Math.max(0, now - was)
      was = now
      // hidden, or another program's screen: its lines are not this fling's
      if (!box.offsetWidth || isHistory(term) !== history || Math.abs(speed) < SLOWEST) return stop()
      by(speed * ms, at)
      speed *= Math.exp(-ms / FADE)
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }
  const onStart = (e: TouchEvent) => {
    caught = !!frame
    stop()
    part = 0
    last = null
    const p = e.touches[0]
    const bar = (e.target as Element).closest('.scrollbar') // xterm's own drag
    from = p && e.touches.length === 1 && !bar ? { x: p.clientX, y: p.clientY } : null
  }
  const onMove = (e: TouchEvent) => {
    const p = e.touches[0]!,
      at = { x: p.clientX, y: p.clientY, at: e.timeStamp }
    if (from) {
      const dx = Math.abs(at.x - from.x),
        dy = Math.abs(at.y - from.y)
      if (Math.max(dx, dy) < SLOP) return
      if (dy > dx) last = at
      from = null
    }
    if (!last) return
    if (e.cancelable) e.preventDefault() // no tap after it: the keyboard stays as it is
    const px = last.y - at.y,
      ms = at.at - last.at
    if (ms > 0) speed = 0.6 * (px / ms) + 0.4 * speed
    by(px, at)
    last = at
  }
  const onEnd = (e: TouchEvent) => {
    const at = last
    from = last = null
    if (caught && e.cancelable) e.preventDefault() // no click for the program, no keyboard
    if (at && e.type === 'touchend' && e.timeStamp - at.at < RESTED) fling(at)
    else stop()
  }
  box.addEventListener('touchstart', onStart, { passive: true })
  box.addEventListener('touchmove', onMove, { passive: false })
  box.addEventListener('touchend', onEnd, { passive: false })
  box.addEventListener('touchcancel', onEnd)
  return {
    stop,
    sending: () => sending,
    dispose() {
      stop()
      box.removeEventListener('touchstart', onStart)
      box.removeEventListener('touchmove', onMove)
      box.removeEventListener('touchend', onEnd)
      box.removeEventListener('touchcancel', onEnd)
    },
  }
}
