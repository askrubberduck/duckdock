/** @jsxImportSource react */
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from 'react'

import type { MentionSrc } from '../../client/chat/complete.ts'
import type { Chip, Replied } from '../../client/chat/quotes.ts'
import { t } from '../../i18n/index.ts'
import { imeKey, MAC, MOD } from '../keys.ts'
import { Icon } from '../ui/icons.tsx'
import { useMentionList } from './mention-list.tsx'

// reply: the quote and the text typed under it as a chip in the chat's draft (at: where it stands, for its mark).
// sub: a subchat of the chat, the quote in its draft (absent: none here, a subchat's own transcript). pending: the
// draft's replies, marked in the transcript; editing: the one a chip's click opens (n: each click's own); edit saves it.
type Replying = Extract<Chip, { kind: 'reply' }>
export type QuoteActs = {
  add?: (s: string) => void // none: no Add to chat (an artifact's chat that is not the open one)
  reply: (quote: string, text: string, at?: Replied['at']) => void
  thread?: (quote: string, text: string) => Promise<boolean> // an artifact's: a new comment thread on the selection
  sub?: (s: string) => void
  pending?: Replying[]
  editing?: { c: Replying; n: number } | null
  edit?: (c: Replying, text: string) => void
}

// A transcript row's text nodes: after its marker (chat.tsx .ev-at), before the next marker.
function rowTexts(root: HTMLElement, seq: number) {
  const start = root.querySelector(`#ev-${seq}`)
  if (!start) return []
  const next = [...root.querySelectorAll('.ev-at')].find(
    (m) => start.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
  const out: Text[] = [],
    walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  walk.currentNode = start
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (next && next.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) break
    if (n instanceof Text) out.push(n)
  }
  return out
}
// A point (a text node and an offset in it) as an offset in its row's text; null: not in the row's text nodes.
function offsetIn(texts: Text[], node: Node, offset: number) {
  let sum = 0
  for (const t of texts) {
    if (t === node) return sum + offset
    sum += t.length
  }
  return null
}
// Where a selection stands, for its mark: its row (the last marker before it) and its ends in the row's text. None:
// it ends outside its row, or at an element, not in a text.
function whereOf(root: HTMLElement, r: Range): Replied['at'] {
  let seq: number | undefined
  for (const m of root.querySelectorAll<HTMLElement>('.ev-at')) {
    if (!(m.compareDocumentPosition(r.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING)) break
    seq = Number(m.dataset.seq)
  }
  if (seq === undefined) return
  const texts = rowTexts(root, seq),
    from = offsetIn(texts, r.startContainer, r.startOffset),
    to = offsetIn(texts, r.endContainer, r.endOffset)
  return from === null || to === null ? undefined : { seq, from, to }
}

// The text selected inside root, where it stands on screen and in its row; null: none there.
function picked(root: HTMLElement | null) {
  const sel = globalThis.getSelection?.()
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null
  const r = sel.getRangeAt(0)
  const text = sel.toString().trim()
  if (!text || !root.contains(r.commonAncestorContainer)) return null
  return { text, at: r.getBoundingClientRect(), where: whereOf(root, r) }
}

// A selection's text has a break between paragraphs, a range's has none: compared without white space.
const flat = (s: string) => s.replace(/\s+/g, '')
// A reply's quote in its row again; null: the row is gone, or its text moved (the range no longer holds the quote).
function rangeOf(root: HTMLElement, c: Replying) {
  if (!c.at) return null
  const { seq, from, to } = c.at
  const r = new Range()
  let sum = 0,
    started = false
  for (const t of rowTexts(root, seq)) {
    if (!started && from <= sum + t.length) (r.setStart(t, from - sum), (started = true))
    if (started && to <= sum + t.length) {
      r.setEnd(t, to - sum)
      return flat(r.toString()) === flat(c.quote) ? r : null
    }
    sum += t.length
  }
  return null
}

// The pending replies' marks of each transcript (the chat's, a subchat's): one highlight of them all.
const marks = new Map<object, Range[]>()
function paint() {
  const all = [...marks.values()].flat()
  if (all.length) CSS.highlights.set('reply-pending', new Highlight(...all))
  else CSS.highlights.delete('reply-pending')
}
// This transcript's replies marked (::highlight(reply-pending)), again on each render: rows draw anew.
function useReplyMarks(root: RefObject<HTMLElement | null>, pending: Replying[] | undefined) {
  const me = useRef({}).current
  useEffect(() => {
    const el = root.current
    if (!el || typeof Highlight === 'undefined') return
    marks.set(
      me,
      (pending ?? []).map((c) => rangeOf(el, c)).filter((r) => r !== null),
    )
    paint()
  })
  useEffect(() => () => void (typeof Highlight !== 'undefined' && (marks.delete(me), paint())), [])
}

// Over a selection in the transcript, once the mouse is up: Add to chat (⌘L) and Reply. It goes with the selection,
// a scroll or Esc. ⌘C copies as before. Reply turns it into a field under the quote: Enter puts it in the draft as a
// chip, Esc drops it; while it is open, a scroll or a click in the transcript leaves it. A reply chip's click opens
// the field again over its mark, to edit.
// off: its view hidden (a background file tab): the selection and a draft stay, the keys go to what shows.
export function SelPop({ root, acts, off }: { root: RefObject<HTMLElement | null>; acts: QuoteActs; off?: boolean }) {
  const [sel, setSel] = useState<ReturnType<typeof picked>>(null)
  const [replying, setReplying] = useState<'reply' | 'thread' | 'edit' | null>(null)
  const typing = useRef(false)
  typing.current = replying !== null
  const close = () => (setSel(null), setReplying(null))
  useReplyMarks(root, acts.pending)
  // a chip's click: its mark scrolled to, the field over it (none found: over the transcript's end)
  const editing = acts.editing
  useEffect(() => {
    const el = root.current
    if (!editing || !el) return
    const r = rangeOf(el, editing.c)
    r?.startContainer.parentElement?.scrollIntoView({ block: 'center' })
    const box = el.getBoundingClientRect()
    setSel({
      text: editing.c.quote,
      at: r?.getBoundingClientRect() ?? new DOMRect(box.left + 16, box.bottom - 16, 0, 0),
      where: editing.c.at,
    })
    setReplying('edit')
  }, [editing?.n])
  useEffect(() => {
    const el = root.current
    if (!el) return
    const up = () => setTimeout(() => typing.current || setSel(picked(el))) // a click inside clears the selection after mouseup
    const change = () => !typing.current && globalThis.getSelection?.()?.isCollapsed && setSel(null)
    const hide = () => typing.current || setSel(null)
    el.addEventListener('mouseup', up)
    el.addEventListener('scroll', hide)
    document.addEventListener('selectionchange', change)
    return () => (
      el.removeEventListener('mouseup', up),
      el.removeEventListener('scroll', hide),
      document.removeEventListener('selectionchange', change)
    )
  }, [root])
  const add = () => {
    if (!sel || !acts.add) return
    acts.add(sel.text)
    globalThis.getSelection?.()?.removeAllRanges()
    setSel(null)
  }
  useEffect(() => {
    if (!sel || off) return
    const key = (e: KeyboardEvent) => {
      if (typing.current) return // the field takes its own keys
      if (e.key === 'Escape') return setSel(null)
      const mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (mod && acts.add && !e.altKey && !e.shiftKey && e.code === 'KeyL') (e.preventDefault(), add())
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [sel, acts, off])
  if (!sel) return null
  const up = sel.at.top > 48
  const style = {
    left: Math.max(
      8,
      Math.min(sel.at.left, window.innerWidth - (replying ? 370 : acts.thread ? 340 : acts.sub ? 420 : 260)),
    ),
    ...(up ? { bottom: window.innerHeight - sel.at.top + 6 } : { top: sel.at.bottom + 6 }),
  }
  if (replying) {
    const { thread, edit } = acts,
      c = editing?.c
    const send =
      replying === 'thread' && thread
        ? (text: string) => thread(sel.text, text)
        : async (text: string) => (
            replying === 'edit' && c && edit ? edit(c, text) : acts.reply(sel.text, text, sel.where),
            true
          )
    return (
      <ReplyBox
        key={replying === 'edit' ? editing?.n : replying}
        quote={sel.text}
        send={send}
        close={close}
        style={style}
        init={replying === 'edit' ? c?.text : undefined}
        to={replying === 'thread' ? 'send' : replying === 'edit' ? 'save' : 'draft'}
      />
    )
  }
  return (
    <div
      className="sel-pop"
      role="toolbar"
      style={style}
      onMouseDown={(e) => e.preventDefault()} // the selection stays
    >
      {acts.add && (
        <button
          className="btn ghost sm"
          onClick={add}
        >
          <Icon
            name="plus"
            size={14}
          />
          {t('chat.addToChat')}
          <kbd>{MOD}L</kbd>
        </button>
      )}
      <button
        className="btn ghost sm"
        onClick={() => setReplying('reply')}
      >
        <Icon
          name="reply"
          size={14}
        />
        {t('chat.reply')}
      </button>
      {acts.thread && (
        <button
          className="btn ghost sm"
          onClick={() => setReplying('thread')}
        >
          <Icon
            name="quote"
            size={14}
          />
          {t('thread.new')}
        </button>
      )}
      {acts.sub && (
        <button
          className="btn ghost sm"
          onClick={() => (acts.sub!(sel.text), globalThis.getSelection?.()?.removeAllRanges(), setSel(null))}
        >
          <span aria-hidden>⑂</span>
          {t('sub.ask')}
        </button>
      )}
    </div>
  )
}

const LABEL = { send: 'chat.send', draft: 'chat.addToChat', save: 'common.save' } as const
// A reply under its quote (the quote's first line shown, the whole on hover): Enter sends, Esc drops it. send: true once
// its target took it, then it closes. SelPop's over a selection; an artifact's Comment under its file (panel/panel.tsx). init: the
// text to start with (an edit's).
export function ReplyBox({
  quote,
  send,
  close,
  style,
  init = '',
  to = 'send',
  add,
  chats = [],
  placeholder = t('chat.replyPh'),
  className = '',
}: {
  quote: string
  send: (text: string) => Promise<boolean>
  close: () => void
  style?: CSSProperties
  init?: string
  to?: 'send' | 'draft' | 'save' // where Enter puts it: sent at once, a chip in the draft, the chip's text saved
  add?: (text: string) => void // a second button: a chip in the draft
  chats?: MentionSrc['chats'] // that an @<name> calls
  placeholder?: string
  className?: string
}) {
  const [reply, setReply] = useState(init)
  const [sending, setSending] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const mention = useMentionList({ box: field, text: reply, setText: setReply, src: { chats, tickets: [] } })
  const go = () => {
    if (!reply.trim() || sending) return
    setSending(true)
    void send(reply)
      .then((ok) => ok && close())
      .finally(() => setSending(false))
  }
  return (
    <div
      className={`sel-pop reply ${className}`}
      style={style}
    >
      <div
        className="quote trunc"
        title={quote}
      >
        {quote.split('\n').find((l) => l.trim()) ?? quote}
      </div>
      {mention.list}
      <div className="hrow">
        <textarea
          ref={field}
          className="textarea grow"
          autoFocus
          rows={2}
          value={reply}
          placeholder={placeholder}
          onChange={(e) => (setReply(e.target.value), mention.setCaret(e.target.selectionStart))}
          onSelect={(e) => mention.setCaret(e.currentTarget.selectionStart)}
          onKeyDown={(e) => {
            if (imeKey(e.nativeEvent)) return
            if (mention.onKey(e)) return
            if (e.key === 'Escape') close()
            else if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), go())
          }}
        />
        {add && (
          <button
            type="button"
            className="btn ghost sm icon-only"
            disabled={!reply.trim() || sending}
            title={t('chat.addToChat')}
            aria-label={t('chat.addToChat')}
            onClick={() => add(reply)}
          >
            <Icon
              name="plus"
              size={14}
            />
          </button>
        )}
        <button
          className="btn solid sm icon-only"
          disabled={!reply.trim() || sending}
          title={t(LABEL[to])}
          aria-label={t(LABEL[to])}
          onClick={go}
        >
          <Icon
            name={to === 'send' ? 'arrowUp' : to === 'draft' ? 'plus' : 'check'}
            size={14}
          />
        </button>
      </div>
    </div>
  )
}
