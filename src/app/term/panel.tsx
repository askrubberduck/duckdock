/** @jsxImportSource react */
// A phone's input panel, in the place of the terminal's key row: a plain field, to dictate, edit and write lines in. Its
// text goes to the program as one paste, then an Enter.
import { type Ref, useEffect, useLayoutEffect, useRef } from 'react'

import { t } from '../../i18n/index.ts'
import { Icon } from '../ui/icons.tsx'

// What goes of the field's text: no empty lines around it, each could be an Enter.
export const panelText = (s: string) => s.replace(/^\s*\n/, '').trimEnd()
const TALLEST = 132 // px: five lines, then it scrolls

// whole: the program takes a paste of lines as one input (bracketed paste); else each line would be an Enter.
export function TermPanel({
  box,
  text,
  setText,
  live,
  whole,
  sending,
  send,
  close,
}: {
  box: Ref<HTMLDivElement>
  text: string
  setText: (s: string) => void
  live: boolean
  whole: boolean
  sending: boolean
  send: () => void
  close: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  // in the tap's own task: iOS raises the keyboard for no other focus
  useLayoutEffect(() => {
    const el = field.current
    el?.focus()
    el?.setSelectionRange(el.value.length, el.value.length)
  }, [])
  const grow = () => {
    const el = field.current
    if (!el) return
    el.style.height = '0'
    el.style.height = `${Math.min(TALLEST, el.scrollHeight + el.offsetHeight - el.clientHeight)}px`
  }
  useLayoutEffect(grow, [text])
  useEffect(() => {
    addEventListener('resize', grow) // turned: its lines wrap anew
    return () => removeEventListener('resize', grow)
  }, [])
  const lines = !whole && panelText(text).includes('\n')
  const why = !live ? t('term.panelOffline') : lines ? t('term.panelLines') : ''
  return (
    <div
      className="term-panel"
      ref={box}
    >
      {why && (
        <div
          className="why"
          role="status"
        >
          {why}
        </div>
      )}
      <div className="row-in">
        <button
          className="btn ghost"
          aria-label={t('term.panelClose')}
          onMouseDown={(e) => e.preventDefault()} // the keyboard stays up for the terminal
          onClick={close}
        >
          <Icon name="x" />
        </button>
        <textarea
          ref={field}
          className="textarea"
          rows={1}
          value={text}
          placeholder={t('term.panelText')}
          aria-label={t('term.panelText')}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="btn accent"
          aria-label={t('chat.send')}
          disabled={!!why || sending || !panelText(text)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={send}
        >
          <Icon name="arrowUp" />
        </button>
      </div>
    </div>
  )
}
