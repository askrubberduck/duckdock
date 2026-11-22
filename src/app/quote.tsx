/** @jsxImportSource react */
// Parts of the transcript quoted in the composer (sel-pop.tsx picks them): Add to chat puts a chip at the cursor, its
// tag in the text (client/quotes.ts). It goes out as a markdown quote.
import { type RefObject, useRef, useState } from 'react'

import { freeQuote, type Quotes, quotesOut, quoteTag } from '../client/quotes.ts'
import type { TextBox } from './chip-text.tsx'
import { Icon } from './ui/icons.tsx'

// Per chat key, as attachments are: a quote only ever goes with the chat it was added in.
export function useQuotes(
  k: string | undefined,
  text: string,
  input: RefObject<TextBox | null>,
  append: (k: string, s: string) => void,
) {
  const [all, setAll] = useState(new Map<string, Quotes>())
  const mine = (k && all.get(k)) || { added: [] }
  const live = mine.added.filter((q) => text.includes(quoteTag(q.n)))
  const now = useRef({ k, text, all })
  now.current = { k, text, all }
  const put = (to: string, f: (q: Quotes) => Quotes) => setAll((m) => new Map(m).set(to, f(m.get(to) ?? { added: [] })))
  const focus = () => input.current?.focus()
  return {
    add(s: string) {
      const { k: to, text: was, all: m } = now.current
      if (!to) return
      const n = freeQuote(Math.max(0, ...(m.get(to)?.added ?? []).map((q) => q.n)) + 1, was)
      put(to, (q) => ({ ...q, added: [...q.added, { n, text: s }] }))
      focus()
      if (input.current) input.current.insert(`${quoteTag(n)} `)
      else append(to, `${quoteTag(n)} `)
    },
    tags: live.map((q) => quoteTag(q.n)),
    byTag: (s: string) => live.find((q) => quoteTag(q.n) === s),
    // the text that goes: each chip in place
    out: (s: string) => quotesOut({ added: live }, s),
    clear: () => k && setAll((m) => new Map([...m].filter(([x]) => x !== k))),
  }
}

// A quote as a chip: its first line; the whole on hover.
export const QuoteChip = ({ text }: { text: string }) => (
  <span
    className="att-chip quote"
    title={text}
    onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
  >
    <Icon
      name="quote"
      size={14}
    />
    <span className="nm">{text.split('\n').find((l) => l.trim()) ?? text}</span>
  </span>
)
