/** @jsxImportSource react */
// What a phone's screen shows at once, before the host's picture: a mark where the finger is, and the text typed. A
// password is dots; so is text whose field is not known yet.
import { type ReactNode, useEffect, useRef, useState } from 'react'

import type { ScreenState } from '../../protocol.ts'

const GONE_MS = 300, // a picture this long after the last key shows the text itself
  MAX_MS = 2000, // the text stays no longer
  CHARS = 40

// field: the page's. on: the text shows; a computer's own answer is near enough.
export function useEcho(field: ScreenState['field'], on: boolean) {
  const mark = useRef<HTMLSpanElement>(null),
    typedAt = useRef(0)
  const [text, setText] = useState(''),
    [tapped, setTapped] = useState(0) // when; a tap may have gone to a password's field
  // In the render, not after it: a password must not show for a frame as the text of the next field.
  const [last, setLast] = useState(field)
  if (last !== field) {
    setLast(field)
    setText('')
    setTapped(0)
  }
  useEffect(() => {
    if (!text) return
    const late = setTimeout(setText, MAX_MS, '')
    return () => clearTimeout(late)
  }, [text])
  useEffect(() => {
    if (!tapped) return
    const known = setTimeout(setTapped, MAX_MS, 0)
    return () => clearTimeout(known)
  }, [tapped])
  const view: ReactNode = (
    <>
      <span
        ref={mark}
        className="screen-tap"
        aria-hidden="true"
      />
      {text && (
        <div
          className="screen-echo trunc"
          aria-hidden="true"
        >
          {field === 'text' && !tapped ? text : '•'.repeat([...text].length)}
        </div>
      )}
    </>
  )
  // x, y: in the box that holds view
  const flash = (x: number, y: number, ms: number) => {
    const el = mark.current!
    el.style.translate = `${x}px ${y}px`
    el.animate(
      [
        { opacity: 0.6, scale: 0.6 },
        { opacity: 0, scale: 1 },
      ],
      ms,
    )
  }
  return {
    view,
    touched(x: number, y: number) {
      setTapped(performance.now())
      flash(x, y, 400)
    },
    acted: (x: number, y: number) => flash(x, y, 1200), // an agent's: longer, as nobody expects it
    typed(s: string) {
      if (!on) return
      typedAt.current = performance.now()
      setText((was) => (s === '\b' ? [...was].slice(0, -1).join('') : s === '\r' ? '' : (was + s).slice(-CHARS)))
    },
    drew: () => performance.now() - typedAt.current > GONE_MS && setText(''),
  }
}
