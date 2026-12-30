/** @jsxImportSource react */
// The @ and # completion of a plain field (the feed's, a comment's): the list over it, whose first one Tab or Enter picks.
import { type KeyboardEvent, type RefObject, useState } from 'react'

import { complete, pickMention, type Mention, type MentionSrc } from '../../client/chat/complete.ts'

export function useMentionList(o: {
  box: RefObject<HTMLTextAreaElement | null>
  text: string
  setText: (text: string) => void
  src: Pick<MentionSrc, 'chats' | 'tickets'>
}) {
  const [caret, setCaret] = useState(0)
  const [shut, setShut] = useState<string>() // the text whose list Escape closed
  const comp = shut === o.text ? null : complete(o.text, caret, o.src)
  const pick = (c: Mention) => {
    if (!comp) return
    const { text, at } = pickMention(o.text, comp, c)
    ;(o.setText(text), setCaret(at))
    requestAnimationFrame(() => (o.box.current?.focus(), o.box.current?.setSelectionRange(at, at)))
  }
  return {
    setCaret,
    // true: it took the key
    onKey(e: KeyboardEvent) {
      if (comp && e.key === 'Escape') {
        e.stopPropagation()
        setShut(o.text)
        return true
      }
      if (!comp || (e.key !== 'Tab' && e.key !== 'Enter')) return false
      e.preventDefault()
      pick(comp.items[0]!)
      return true
    },
    list: comp && (
      <div
        className="menu feed-complete"
        role="listbox"
      >
        {comp.items.map((c, i) => (
          <button
            key={c.insert}
            type="button"
            role="option"
            aria-selected={i === 0}
            className={`mi${i === 0 ? ' is-hover' : ''}`}
            onMouseDown={(e) => e.preventDefault()} // the textarea keeps its focus and caret
            onClick={() => pick(c)}
          >
            <span className="trunc">{c.label}</span>
            {c.detail && <span className="meta">{c.detail}</span>}
          </button>
        ))}
      </div>
    ),
  }
}
