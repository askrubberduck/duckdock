/** @jsxImportSource react */
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from 'react'

import type { Chip } from '../client/quotes.ts'
import { t } from '../i18n/index.ts'
import { imeKey, MAC, MOD } from './keys.ts'
import { Icon } from './ui/icons.tsx'

// reply: the quote and the text typed under it as a chip in the chat's draft (at: the row's seq, where its mark goes).
// sub: a subchat of the chat, the quote in its draft (absent: none here, a subchat's own transcript). pending: the
// draft's replies, marked in the transcript; editing: the one a chip's click opens (n: each click's own); edit saves it.
type Replying = Extract<Chip, { kind: 'reply' }>
export type QuoteActs = {
  add?: (s: string) => void // none: no Add to chat (an artifact's chat that is not the open one)
  reply: (quote: string, text: string, at?: number) => void
  thread?: (quote: string, text: string) => Promise<boolean> // an artifact's: a new comment thread on the selection
  sub?: (s: string) => void
  pending?: Replying[]
  editing?: { c: Replying; n: number } | null
  edit?: (c: Replying, text: string) => void
}

// The seq of the transcript row a node is in: the last row marker (chat.tsx .ev-at) before it.
function seqAt(root: HTMLElement, node: Node) {
  let at: number | undefined
  for (const m of root.querySelectorAll<HTMLElement>('.ev-at')) {
    if (!(m.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) break
    at = Number(m.dataset.seq)
  }
  return at
}

// The text selected inside root, where it stands and its row; null: none there.
function picked(root: HTMLElement | null) {
  const sel = globalThis.getSelection?.()
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null
  const r = sel.getRangeAt(0)
  const text = sel.toString().trim()
  if (!text || !root.contains(r.commonAncestorContainer)) return null
  return { text, at: r.getBoundingClientRect(), seq: seqAt(root, r.startContainer) }
}

// A reply's quote in its row: the first line of it inside one text node, after the row's marker and before the next.
// ponytail: a first line that spans formatting (bold, a link) finds no mark; the chip still goes.
function rangeOf(root: HTMLElement, c: Replying) {
  const start = c.at === undefined ? null : root.querySelector(`#ev-${c.at}`)
  const want = c.quote
    .split('\n')
    .find((l) => l.trim())
    ?.trim()
  if (!start || !want) return null
  const next = [...root.querySelectorAll('.ev-at')].find(
    (m) => start.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING,
  )
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  walk.currentNode = start
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (next && next.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) break
    const i = n.textContent?.indexOf(want) ?? -1
    if (i < 0) continue
    const r = new Range()
    r.setStart(n, i)
    r.setEnd(n, i + want.length)
    return r
  }
  return null
}

// The draft's replies marked in the transcript (::highlight(reply-pending)), again on each render: rows draw anew.
function useReplyMarks(root: RefObject<HTMLElement | null>, pending: Replying[] | undefined) {
  useEffect(() => {
    const el = root.current
    if (!el || typeof Highlight === 'undefined') return
    const rs = (pending ?? []).map((c) => rangeOf(el, c)).filter((r) => r !== null)
    if (rs.length) CSS.highlights.set('reply-pending', new Highlight(...rs))
    else CSS.highlights.delete('reply-pending')
  })
  useEffect(() => () => void (typeof Highlight !== 'undefined' && CSS.highlights.delete('reply-pending')), [])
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
      seq: editing.c.at,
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
            replying === 'edit' && c && edit ? edit(c, text) : acts.reply(sel.text, text, sel.seq),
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
        <button onClick={add}>
          <Icon
            name="plus"
            size={14}
          />
          {t('chat.addToChat')}
          <kbd>{MOD}L</kbd>
        </button>
      )}
      <button onClick={() => setReplying('reply')}>
        <Icon
          name="reply"
          size={14}
        />
        {t('chat.reply')}
      </button>
      {acts.thread && (
        <button onClick={() => setReplying('thread')}>
          <Icon
            name="quote"
            size={14}
          />
          {t('thread.new')}
        </button>
      )}
      {acts.sub && (
        <button onClick={() => (acts.sub!(sel.text), globalThis.getSelection?.()?.removeAllRanges(), setSel(null))}>
          <span aria-hidden>⑂</span>
          {t('sub.ask')}
        </button>
      )}
    </div>
  )
}

const LABEL = { send: 'chat.send', draft: 'chat.addToChat', save: 'common.save' } as const
// A reply under its quote (the quote's first line shown, the whole on hover): Enter sends, Esc drops it. send: true once
// its target took it, then it closes. SelPop's over a selection; an artifact's Comment under its file (panel.tsx). init: the
// text to start with (an edit's).
export function ReplyBox({
  quote,
  send,
  close,
  style,
  init = '',
  to = 'send',
}: {
  quote: string
  send: (text: string) => Promise<boolean>
  close: () => void
  style?: CSSProperties
  init?: string
  to?: 'send' | 'draft' | 'save' // where Enter puts it: sent at once, a chip in the draft, the chip's text saved
}) {
  const [reply, setReply] = useState(init)
  const [sending, setSending] = useState(false)
  const go = () => {
    if (!reply.trim() || sending) return
    setSending(true)
    void send(reply)
      .then((ok) => ok && close())
      .finally(() => setSending(false))
  }
  return (
    <div
      className="sel-pop reply"
      style={style}
    >
      <div
        className="q trunc"
        title={quote}
      >
        {quote.split('\n').find((l) => l.trim()) ?? quote}
      </div>
      <div className="row">
        <textarea
          autoFocus
          rows={2}
          value={reply}
          placeholder={t('chat.replyPh')}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (imeKey(e.nativeEvent)) return
            if (e.key === 'Escape') close()
            else if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), go())
          }}
        />
        <button
          className="primary sm icon-only"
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
