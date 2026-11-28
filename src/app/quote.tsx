/** @jsxImportSource react */
// Parts of the transcript quoted in the composer (sel-pop.tsx picks them): Add to chat puts a chip at the cursor, its
// tag in the text (client/quotes.ts). It goes out as a markdown quote. A long paste is a chip the same way and goes out
// as a fenced block.
import { type RefObject, useRef, useState } from 'react'

import { freePaste, freeQuote, pasteTag, type Quotes, quotesOut, quoteTag } from '../client/quotes.ts'
import { tn } from '../i18n/index.ts'
import type { TextBox } from './chip-text.tsx'
import { Icon } from './ui/icons.tsx'

const hasLiveQuotes = (s: string, q?: Quotes) =>
  !!q
  && (q.added.some((x) => s.includes(quoteTag(x.n)))
    || (q.pasted ?? []).some((x) => s.includes(pasteTag(x)))
    || !!q.reply)

// Per chat key, as attachments are: a quote only ever goes with the chat it was added in.
export function useQuotes(
  k: string | undefined,
  text: string,
  input: RefObject<TextBox | null>,
  append: (k: string, s: string) => void,
  readDraft: (key: string) => string = () => '',
) {
  const [all, setAll] = useState(new Map<string, Quotes>())
  const mine = (k && all.get(k)) || { added: [] }
  const live = mine.added.filter((q) => text.includes(quoteTag(q.n)))
  const pasted = (mine.pasted ?? []).filter((p) => text.includes(pasteTag(p)))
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
    // a long paste (bigPaste) as its tag at the cursor
    paste(s: string) {
      const { k: to, text: was, all: m } = now.current
      if (!to) return
      const p = { n: freePaste(Math.max(0, ...(m.get(to)?.pasted ?? []).map((x) => x.n)) + 1, was), text: s }
      put(to, (q) => ({ ...q, pasted: [...(q.pasted ?? []), p] }))
      if (input.current) input.current.insert(`${pasteTag(p)} `)
      else append(to, `${pasteTag(p)} `)
    },
    tags: [...live.map((q) => quoteTag(q.n)), ...pasted.map(pasteTag)],
    byTag: (s: string) => live.find((q) => quoteTag(q.n) === s),
    pasteByTag: (s: string) => pasted.find((p) => pasteTag(p) === s),
    // the text that goes: each chip in place
    out: (s: string) => quotesOut({ added: live, pasted }, s),
    save: (): Quotes => ({ added: [...live], ...(pasted.length && { pasted: [...pasted] }) }),
    clear: (to = k) => to && setAll((m) => new Map([...m].filter(([x]) => x !== to))),
    restore: (q: Quotes, to = k) => {
      if (!to) return
      const draft = readDraft(to)
      setAll((m) => {
        if (hasLiveQuotes(draft, m.get(to))) return m
        if (q.added.length || q.pasted?.length || q.reply) return new Map(m).set(to, q)
        if (!m.has(to)) return m
        const n = new Map(m)
        n.delete(to)
        return n
      })
    },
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
    <span className="nm trunc">{text.split('\n').find((l) => l.trim()) ?? text}</span>
  </span>
)

// A long paste as a chip: its line count; its first lines on hover. on: a sent one shown open below it.
export const PasteChip = ({ text, on, flip }: { text: string; on?: boolean; flip?: () => void }) => (
  <span
    className={`att-chip code${flip ? ' act' : ''}${on ? ' on' : ''}`}
    title={text.split('\n').slice(0, 5).join('\n')}
    data-tag={flip && !on ? text : undefined} // a copy of a sent message takes the text; open, its body has it
    onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
    onClick={flip}
  >
    <Icon
      name="braces"
      size={13}
    />
    <span className="nm trunc">{tn('count.pasted', text.split('\n').length)}</span>
  </span>
)
