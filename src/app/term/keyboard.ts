// The soft keyboard over a terminal: it covers rows and takes none. A resize would redraw the program on each device
// that shows it. The terminal moves up until the cursor's row is in sight.
import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'

import { offsetsOf, putBack } from '../layout/offsets.ts'

const SETTLED = 80 // ms: a program that redraws moves the cursor about; only a row it stays on moves the terminal
const DOWN = 500 // ms: the page may grow back after html.kb goes; its heights on the way are no size

// more: px an open input panel takes over the key row it stands for; it covers rows too.
export function underKeyboard(term: Terminal, fit: FitAddon, box: HTMLElement, more: () => number) {
  const root = document.documentElement
  const up = () => root.classList.contains('kb')
  let was = up(),
    shown = 0,
    next = 0,
    timer: ReturnType<typeof setTimeout> | undefined,
    grown: ReturnType<typeof setTimeout> | undefined
  // One row's height, and the room above the first one and below the last.
  const cell = () => box.querySelector('.xterm-screen')!.getBoundingClientRect().height / term.rows
  const pad = () => parseFloat(getComputedStyle(term.element!).paddingTop) || 0
  // The size the box has without the keyboard and the panel's growth: laid out so and measured, before anything paints.
  const size = () => {
    const kb = up(),
      at = kb ? offsetsOf(document.body) : [] // a chat beside it keeps its end
    if (kb) root.classList.remove('kb')
    const d = fit.proposeDimensions(),
      height = box.clientHeight
    if (kb) (root.classList.add('kb'), putBack(at))
    if (!d?.cols || !d.rows) return
    const cut = more() + (kb ? parseFloat(root.style.getPropertyValue('--kb-cut')) || 0 : 0)
    return cut ? { cols: d.cols, rows: Math.floor((height + cut - 2 * pad()) / cell()) } : d
  }
  const target = () => {
    if (!up() && !more()) return 0
    const b = term.buffer.active,
      back = b.baseY - b.viewportY, // lines scrolled back
      row = Math.min(term.rows - 1, b.cursorY + back),
      over = Math.max(0, 2 * pad() + (row + 1) * cell() - box.clientHeight)
    // near the top of the history it comes down again, or the first lines stay out of sight
    return Math.round(back ? Math.min(over, b.viewportY * cell()) : over)
  }
  const move = (px: number) => {
    clearTimeout(timer)
    timer = undefined
    if (px === shown) return
    shown = px
    term.element!.style.transform = px ? `translateY(${-px}px)` : ''
  }
  const drawn = term.onRender(() => {
    if (!box.offsetWidth) return
    const px = target(),
      b = term.buffer.active
    if (px === shown || b.viewportY < b.baseY) return move(px)
    if (timer && px === next) return
    clearTimeout(timer)
    next = px
    timer = setTimeout(() => move(px), SETTLED)
  })
  // The box changed: refit, once it is back whole if the keyboard went.
  const changed = (refit: () => void) => {
    move(target())
    const down = (was && !up()) || !!grown
    was = up()
    clearTimeout(grown)
    grown = undefined
    if (!down || was) return refit()
    grown = setTimeout(() => ((grown = undefined), box.offsetWidth && refit()), DOWN)
  }
  return { size, changed, dispose: () => (clearTimeout(timer), clearTimeout(grown), drawn.dispose()) }
}
