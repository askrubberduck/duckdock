/** @jsxImportSource react */
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from 'react'

import { t } from '../i18n/index.ts'
import { imeKey, MAC, MOD } from './keys.ts'
import { Icon } from './ui/icons.tsx'

// reply: sends the quote and the text typed under it; true once hostd took it. sub: a subchat of the chat, the quote in
// its draft (absent: none here, a subchat's own transcript).
export type QuoteActs = {
  add?: (s: string) => void // none: no Add to chat (an artifact's chat that is not the open one)
  reply: (quote: string, text: string) => Promise<boolean>
  thread?: (quote: string, text: string) => Promise<boolean> // an artifact's: a new comment thread on the selection
  sub?: (s: string) => void
}

// The text selected inside root, and where it stands; null: none there.
function picked(root: HTMLElement | null) {
  const sel = globalThis.getSelection?.()
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null
  const r = sel.getRangeAt(0)
  const text = sel.toString().trim()
  if (!text || !root.contains(r.commonAncestorContainer)) return null
  return { text, at: r.getBoundingClientRect() }
}

// Over a selection in the transcript, once the mouse is up: Add to chat (⌘L) and Reply. It goes with the selection,
// a scroll or Esc. ⌘C copies as before. Reply turns it into a field under the quote: Enter sends, Esc drops it; while
// it is open, a scroll or a click in the transcript leaves it.
// off: its view hidden (a background file tab): the selection and a draft stay, the keys go to what shows.
export function SelPop({ root, acts, off }: { root: RefObject<HTMLElement | null>; acts: QuoteActs; off?: boolean }) {
  const [sel, setSel] = useState<ReturnType<typeof picked>>(null)
  const [replying, setReplying] = useState<'reply' | 'thread' | null>(null)
  const typing = useRef(false)
  typing.current = replying !== null
  const close = () => (setSel(null), setReplying(null))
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
  if (replying)
    return (
      <ReplyBox
        quote={sel.text}
        send={(text) => (replying === 'thread' && acts.thread ? acts.thread : acts.reply)(sel.text, text)}
        close={close}
        style={style}
      />
    )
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

// A reply under its quote (the quote's first line shown, the whole on hover): Enter sends, Esc drops it. send: true once
// hostd took it, then it closes. SelPop's over a selection; an artifact's Comment under its file (panel.tsx). init: the
// text to start with (an edit's).
export function ReplyBox({
  quote,
  send,
  close,
  style,
  init = '',
}: {
  quote: string
  send: (text: string) => Promise<boolean>
  close: () => void
  style?: CSSProperties
  init?: string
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
          title={t('chat.send')}
          aria-label={t('chat.send')}
          onClick={go}
        >
          <Icon
            name="arrowUp"
            size={14}
          />
        </button>
      </div>
    </div>
  )
}
