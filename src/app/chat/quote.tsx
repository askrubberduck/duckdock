/** @jsxImportSource react */
// Parts of the transcript quoted in the composer (chat/sel-pop.tsx picks them): Add to chat puts a chip at the cursor, its
// tag in the text (client/chat/quotes.ts). It goes out as a markdown quote. A long paste is a chip the same way and goes out
// as a fenced block. A line comment is a chip at the draft's end, its card on its lines until it goes (main.tsx).
import { createContext, type ReactNode, type RefObject, useContext, useRef } from 'react'

import {
  type Chip,
  type ChipBody,
  chipTag,
  commentAt,
  type Commented,
  liveChips,
  nextChip,
  type Replied,
  type Quotes,
  quotesOut,
} from '../../client/chat/quotes.ts'
import { report, scope, useDomainValue } from '../../client/scope.ts'
import { tn } from '../../i18n/index.ts'
import { useDraftValue } from '../drafts.ts'
import { Icon, type IconName } from '../ui/icons.tsx'
import type { TextBox } from './chip-text.tsx'

// The chips outlive a reload as their drafts do (shared.ts): this page's localStorage, by chat key. A draft whose tag
// lost its chip sends the tag as text.
// ponytail: a chip whose tag was typed away stays stored until its chat sends (clear); prune by the drafts if it grows.
const STORE = 'duckdock.chips'
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null
const isSide = (x: unknown) => x === undefined || x === 'additions' || x === 'deletions'
function chipOk(x: unknown): x is Chip {
  if (!isObj(x) || typeof x.n !== 'number' || typeof x.text !== 'string') return false
  switch (x.kind) {
    case 'quote':
    case 'paste':
      return true
    case 'comment':
      return (
        typeof x.path === 'string'
        && isObj(x.range)
        && typeof x.range.start === 'number'
        && typeof x.range.end === 'number'
        && isSide(x.range.side)
        && isSide(x.range.endSide)
        && (x.file === undefined || x.file === true)
      )
    case 'reply':
      return (
        typeof x.quote === 'string'
        && (x.at === undefined
          || (isObj(x.at)
            && typeof x.at.seq === 'number'
            && typeof x.at.from === 'number'
            && typeof x.at.to === 'number'))
      )
    default:
      return false
  }
}
function loadChips() {
  const m: Record<string, Quotes> = {}
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}')
    if (isObj(v))
      for (const [k, q] of Object.entries(v)) {
        const chips = isObj(q) && Array.isArray(q.chips) ? q.chips.filter(chipOk) : []
        if (chips.length) m[k] = { chips }
      }
  } catch {} // none, or not this shape: no chips
  return m
}
const saveChips = (m: Record<string, Quotes>) => {
  try {
    localStorage.setItem(
      STORE,
      JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, q]) => [k, { chips: q.chips }]))),
    )
  } catch {} // no storage (a test, a full quota): the chips live until a reload
}

// The page's one chip map, every composer's (a chat's, a subchat's): each reads it and writes through setChips, so
// none saves an old copy over another's chips.
const chipMap = () => scope.read('chips').by
function setChips(f: (m: Record<string, Quotes>) => Record<string, Quotes>) {
  const was = chipMap(),
    next = f(was)
  if (next === was) return
  void scope.emit('chips.set', next).catch(report)
  saveChips(next)
}
void scope.emit('chips.set', loadChips()).catch(report)

const hasLiveQuotes = (s: string, q?: Quotes) => !!q && (liveChips(s, q.chips).length > 0 || !!q.reply)

// Per chat key, as attachments are: a quote only ever goes with the chat it was added in.
export function useQuotes(
  k: string | undefined,
  input: RefObject<TextBox | null>,
  edit: (k: string, f: (was: string) => string) => void, // k's draft
  readDraft: (key: string) => string,
) {
  useDomainValue('chips', (s) => s.by)
  // k's chips its text still tags, as of now; a re-render when they change, none for the text alone
  const live = () => (k ? liveChips(readDraft(k), chipMap()[k]?.chips ?? []) : [])
  useDraftValue(() => live().map(chipTag).join())
  const now = useRef(k)
  now.current = k
  // body as a chip of to's draft (the composer's chat by default)
  const put = (body: ChipBody, to = now.current) => {
    if (!to) return
    const c: Chip = { ...body, n: nextChip(body.kind, chipMap()[to]?.chips ?? [], readDraft(to)) }
    setChips((x) => {
      const q = x[to] ?? { chips: [] }
      return { ...x, [to]: { ...q, chips: [...q.chips, c] } }
    })
    return c
  }
  const insert = (to: string, c: Chip) =>
    input.current ? input.current.insert(`${chipTag(c)} `) : edit(to, (was) => `${was}${chipTag(c)} `)
  // body as a chip after what is typed in to's draft
  const after = (body: ChipBody, to = now.current) => {
    const c = put(body, to)
    if (to && c) edit(to, (was) => `${was.trimEnd()}${was.trim() ? ' ' : ''}${chipTag(c)} `)
  }
  // c's entry in the composer's chat (its kind and number: an edit may hold an older copy) replaced by f's
  const swap = (c: Chip, f: (c: Chip) => Chip) => {
    const to = now.current
    if (!to) return
    setChips((m) => {
      const q = m[to]
      return q ? { ...m, [to]: { ...q, chips: q.chips.map((x) => (x.kind === c.kind && x.n === c.n ? f(x) : x)) } } : m
    })
  }
  return {
    add(s: string) {
      const to = now.current,
        c = put({ kind: 'quote', text: s })
      if (!to || !c) return
      input.current?.focus()
      insert(to, c)
    },
    // a long paste (bigPaste) as its tag at the cursor
    paste(s: string) {
      const to = now.current,
        c = put({ kind: 'paste', text: s })
      if (to && c) insert(to, c)
    },
    // a line comment, after what is typed
    comment: (body: Omit<Commented, 'kind'>) => after({ kind: 'comment', ...body }),
    // a reply to the transcript, after what is typed; to: another chat's draft (an artifact's chat)
    reply: (body: Omit<Replied, 'kind'>, to?: string) => after({ kind: 'reply', ...body }, to),
    get replies() {
      return live().filter((c): c is Extract<Chip, { kind: 'reply' }> => c.kind === 'reply')
    },
    // the live comment chips, each the same object while it stays
    get comments() {
      return live().filter((c): c is Extract<Chip, { kind: 'comment' }> => c.kind === 'comment')
    },
    retext: (c: Chip, text: string) => swap(c, (x) => ({ ...x, text })),
    drop: (c: Chip) => k && edit(k, (was) => was.replace(`${chipTag(c)} `, '').replace(chipTag(c), '')),
    get tags() {
      return live().map(chipTag)
    },
    byTag: (s: string) => live().find((c) => chipTag(c) === s),
    // the text that goes: each chip in place
    out: (s: string) => quotesOut({ chips: live() }, s),
    save: (): Quotes => ({ chips: live() }),
    // each chip of a snapshot still as it was (an edit replaces its object)
    kept: (q: Quotes, to = k) => !!to && q.chips.every((c) => chipMap()[to]?.chips.includes(c)),
    // to's chips gone (sent); only: those of a snapshot (save), the ones added since stay
    clear: (to = k, only?: Quotes) =>
      to
      && setChips((m) => {
        const q = m[to]
        if (only && q) return { ...m, [to]: { ...q, chips: q.chips.filter((c) => !only.chips.includes(c)) } }
        const { [to]: _, ...rest } = m
        return rest
      }),
    restore: (q: Quotes, to = k) => {
      if (!to) return
      const draft = readDraft(to)
      setChips((m) => {
        if (hasLiveQuotes(draft, m[to])) return m
        if (q.chips.length || q.reply) return { ...m, [to]: q }
        if (!Object.hasOwn(m, to)) return m
        const { [to]: _, ...rest } = m
        return rest
      })
    },
  }
}

// A comment chip's click in the composer: its lines with its card open to edit (main.tsx).
export const ChipGo = createContext<((c: Chip) => void) | null>(null)

// A chip by its kind (the design's inline attachment). on, flip: a sent paste's, shown open below it. A composer's chip
// (not sent) goes to its place. x: in the composer, its remove button.
export const ChipView = ({
  chip,
  on,
  flip,
  x,
}: {
  chip: ChipBody | Chip
  on?: boolean
  flip?: () => void
  x?: ReactNode
}) => {
  switch (chip.kind) {
    case 'comment':
      return (
        <CommentChip
          c={chip}
          x={x}
        />
      )
    case 'reply':
      return (
        <ReplyChip
          c={chip}
          x={x}
        />
      )
    case 'quote':
      return (
        <QuoteChip
          text={chip.text}
          x={x}
        />
      )
    case 'paste':
      return (
        <PasteChip
          text={chip.text}
          on={on}
          flip={flip}
          x={x}
        />
      )
  }
}

const first = (s: string) => s.split('\n').find((l) => l.trim()) ?? s
const Ic = ({ name }: { name: IconName }) => (
  <span className="att-ic">
    <Icon
      name={name}
      size={12}
    />
  </span>
)

// A quote as a chip: its first line; the whole on hover.
const QuoteChip = ({ text, x }: { text: string; x?: ReactNode }) => (
  <span
    className="inline-att"
    title={text}
    onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
  >
    <Ic name="quote" />
    <span className="trunc">«{first(text)}»</span>
    {x}
  </span>
)

// A chip's content: with an act, the chip's one button (ui.css .hit), as a file chip's.
const Act = ({ act, children }: { act?: () => void; children: ReactNode }) =>
  act ? (
    <button
      type="button"
      className="att-open hit-main"
      onClick={act}
    >
      {children}
    </button>
  ) : (
    children
  )

// A long paste as a chip: its line count; its first lines on hover. on: a sent one shown open below it.
const PasteChip = ({ text, on, flip, x }: { text: string; on?: boolean; flip?: () => void; x?: ReactNode }) => (
  <span
    className={`inline-att${flip ? ' act hit' : ''}${on ? ' on' : ''}`}
    title={text.split('\n').slice(0, 5).join('\n')}
    data-tag={flip && !on ? text : undefined} // a copy of a sent message takes the text; open, its body has it
    onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
  >
    <Act act={flip}>
      <Ic name="braces" />
      <span className="trunc mono">{tn('count.pasted', text.split('\n').length)}</span>
    </Act>
    {x}
  </span>
)

// A line comment as a chip: its file and lines, then its text's first line; the whole on hover. In the composer a click
// opens its card on its lines.
function CommentChip({ c, x }: { c: Commented | (Commented & Chip); x?: ReactNode }) {
  const go = useContext(ChipGo)
  const act = go && 'n' in c ? () => go(c) : undefined
  return (
    <span
      className={`inline-att${act ? ' act hit' : ''}`}
      title={`${commentAt(c)}\n${c.text}`}
      onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
    >
      <Act act={act}>
        <Ic name="pencil" />
        <span className="trunc mono">{commentAt(c)}</span>
        <span className="trunc muted">«{first(c.text)}»</span>
      </Act>
      {x}
    </span>
  )
}

// A reply as a chip: its quote's first line muted, then its text's; the whole on hover. In the composer a click opens
// it to edit over its mark in the transcript; a reply to an artifact has no mark and no click.
function ReplyChip({ c, x }: { c: Replied | (Replied & Chip); x?: ReactNode }) {
  const go = useContext(ChipGo)
  const act = go && 'n' in c && c.at ? () => go(c) : undefined // none: picked outside a row (an artifact's)
  return (
    <span
      className={`inline-att${act ? ' act hit' : ''}`}
      title={`${c.quote}\n\n${c.text}`}
      onMouseDown={(e) => e.preventDefault()} // the composer keeps its cursor
    >
      <Act act={act}>
        <Ic name="reply" />
        <span className="trunc muted">«{first(c.quote)}»</span>
        <span className="trunc">{first(c.text)}</span>
      </Act>
      {x}
    </span>
  )
}
