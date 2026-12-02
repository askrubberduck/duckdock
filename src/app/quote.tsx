/** @jsxImportSource react */
// Parts of the transcript quoted in the composer (sel-pop.tsx picks them): Add to chat puts a chip at the cursor, its
// tag in the text (client/quotes.ts). It goes out as a markdown quote. A long paste is a chip the same way and goes out
// as a fenced block.
import { type RefObject, useRef, useState } from 'react'

import { type Chip, type ChipBody, chipTag, nextChip, type Quotes, quotesOut } from '../client/quotes.ts'
import { tn } from '../i18n/index.ts'
import type { TextBox } from './chip-text.tsx'
import { Icon } from './ui/icons.tsx'

const hasLiveQuotes = (s: string, q?: Quotes) => !!q && (q.chips.some((c) => s.includes(chipTag(c))) || !!q.reply)

// Per chat key, as attachments are: a quote only ever goes with the chat it was added in.
export function useQuotes(
  k: string | undefined,
  text: string,
  input: RefObject<TextBox | null>,
  append: (k: string, s: string) => void,
  readDraft: (key: string) => string = () => '',
) {
  const [all, setAll] = useState(new Map<string, Quotes>())
  const live = ((k && all.get(k)?.chips) || []).filter((c) => text.includes(chipTag(c)))
  const now = useRef({ k, text, all })
  now.current = { k, text, all }
  // body as a chip of the composer's chat, its tag at the cursor
  const put = (body: ChipBody) => {
    const { k: to, text: was, all: m } = now.current
    if (!to) return
    const c: Chip = { ...body, n: nextChip(body.kind, m.get(to)?.chips ?? [], was) }
    setAll((x) => {
      const q = x.get(to) ?? { chips: [] }
      return new Map(x).set(to, { ...q, chips: [...q.chips, c] })
    })
    return c
  }
  const insert = (to: string, c: Chip) =>
    input.current ? input.current.insert(`${chipTag(c)} `) : append(to, `${chipTag(c)} `)
  return {
    add(s: string) {
      const to = now.current.k,
        c = put({ kind: 'quote', text: s })
      if (!to || !c) return
      input.current?.focus()
      insert(to, c)
    },
    // a long paste (bigPaste) as its tag at the cursor
    paste(s: string) {
      const to = now.current.k,
        c = put({ kind: 'paste', text: s })
      if (to && c) insert(to, c)
    },
    tags: live.map(chipTag),
    byTag: (s: string) => live.find((c) => chipTag(c) === s),
    // the text that goes: each chip in place
    out: (s: string) => quotesOut({ chips: live }, s),
    save: (): Quotes => ({ chips: [...live] }),
    clear: (to = k) => to && setAll((m) => new Map([...m].filter(([x]) => x !== to))),
    restore: (q: Quotes, to = k) => {
      if (!to) return
      const draft = readDraft(to)
      setAll((m) => {
        if (hasLiveQuotes(draft, m.get(to))) return m
        if (q.chips.length || q.reply) return new Map(m).set(to, q)
        if (!m.has(to)) return m
        const n = new Map(m)
        n.delete(to)
        return n
      })
    },
  }
}

// A chip by its kind. on, flip: a sent paste's, shown open below it.
export const ChipView = ({ chip, on, flip }: { chip: ChipBody; on?: boolean; flip?: () => void }) => {
  switch (chip.kind) {
    case 'quote':
      return <QuoteChip text={chip.text} />
    case 'paste':
      return (
        <PasteChip
          text={chip.text}
          on={on}
          flip={flip}
        />
      )
  }
}

// A quote as a chip: its first line; the whole on hover.
const QuoteChip = ({ text }: { text: string }) => (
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
const PasteChip = ({ text, on, flip }: { text: string; on?: boolean; flip?: () => void }) => (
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
