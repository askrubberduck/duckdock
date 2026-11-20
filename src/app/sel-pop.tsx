/** @jsxImportSource react */
import { type RefObject, useEffect, useState } from 'react'

import { t } from '../i18n/index.ts'
import { MAC, MOD } from './keys.ts'
import { Icon } from './ui/icons.tsx'

export type QuoteActs = { add: (s: string) => void; reply: (s: string) => void }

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
// a scroll or Esc. ⌘C copies as before.
export function SelPop({ root, acts }: { root: RefObject<HTMLElement | null>; acts: QuoteActs }) {
  const [sel, setSel] = useState<ReturnType<typeof picked>>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    const up = () => setTimeout(() => setSel(picked(el))) // a click inside clears the selection after mouseup
    const change = () => globalThis.getSelection?.()?.isCollapsed && setSel(null)
    const hide = () => setSel(null)
    el.addEventListener('mouseup', up)
    el.addEventListener('scroll', hide)
    document.addEventListener('selectionchange', change)
    return () => (
      el.removeEventListener('mouseup', up),
      el.removeEventListener('scroll', hide),
      document.removeEventListener('selectionchange', change)
    )
  }, [root])
  const done = (f: (s: string) => void) => {
    if (!sel) return
    f(sel.text)
    globalThis.getSelection?.()?.removeAllRanges()
    setSel(null)
  }
  useEffect(() => {
    if (!sel) return
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return setSel(null)
      const mod = MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyL') (e.preventDefault(), done(acts.add))
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [sel, acts])
  if (!sel) return null
  const up = sel.at.top > 48
  return (
    <div
      className="sel-pop"
      role="toolbar"
      style={{
        left: Math.max(8, Math.min(sel.at.left, window.innerWidth - 260)),
        ...(up ? { bottom: window.innerHeight - sel.at.top + 6 } : { top: sel.at.bottom + 6 }),
      }}
      onMouseDown={(e) => e.preventDefault()} // the selection stays
    >
      <button onClick={() => done(acts.add)}>
        <Icon
          name="plus"
          size={14}
        />
        {t('chat.addToChat')}
        <kbd>{MOD}L</kbd>
      </button>
      <button onClick={() => done(acts.reply)}>
        <Icon
          name="reply"
          size={14}
        />
        {t('chat.reply')}
      </button>
    </div>
  )
}
