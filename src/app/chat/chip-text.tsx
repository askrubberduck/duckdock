/** @jsxImportSource react */
// The composer's text field: plain text where each attachment stands as its tag (client/chat/tags.ts), drawn as a chip.
// A contenteditable (plaintext-only) holding text nodes and non-editable chip shells, one end <br>; React draws each
// chip into its shell through a portal. Its element reads as a textarea in that text (value, selectionStart/End,
// setSelectionRange, insert), so the slash menu, history recall and the keys treat it as one.
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { tagBeside } from '../../client/chat/tags.ts'
import { t } from '../../i18n/index.ts'

export type TextBox = HTMLDivElement & {
  value: string
  selectionStart: number
  selectionEnd: number
  setSelectionRange(start: number, end: number): void
  insert(s: string): void // in place of the selection, the caret after it
}

// iOS's Share, Copy can put a link in the clipboard as a URL alone, with no text.
export const pastedText = (d: DataTransfer) => d.getData('text/plain') || d.getData('URL')

const isShell = (n: Node): n is HTMLElement => n instanceof HTMLElement && n.dataset.tag !== undefined
const isEnd = (n: Node) => n instanceof HTMLElement && n.dataset.end !== undefined
// The text of a node's content: a chip is its tag, a line break or a block (what an edit may leave) a newline.
function read(n: Node): string {
  let s = ''
  n.childNodes.forEach((c) => {
    if (c.nodeType === Node.TEXT_NODE) s += c.nodeValue
    else if (isShell(c)) s += c.dataset.tag
    else if (isEnd(c)) return
    else if (c.nodeName === 'BR') s += '\n'
    else if (c.nodeName === 'DIV' || c.nodeName === 'P') s += (s && !s.endsWith('\n') ? '\n' : '') + read(c)
    else s += read(c)
  })
  return s
}
// As build leaves it: text nodes and shells, the end <br> last.
const canonical = (el: HTMLElement) =>
  [...el.childNodes].every((c, i, all) =>
    i === all.length - 1 ? isEnd(c) : c.nodeType === Node.TEXT_NODE || isShell(c),
  )
// Offset i of e's text (as build leaves it) as a DOM point: in a text node, or beside a chip (inside one: after it).
function point(e: HTMLElement, i: number): [Node, number] {
  for (const c of e.childNodes) {
    const n = c.nodeType === Node.TEXT_NODE ? c.nodeValue!.length : isShell(c) ? c.dataset.tag!.length : 0
    if (isEnd(c)) return [e, [...e.childNodes].indexOf(c)]
    if (i <= n && c.nodeType === Node.TEXT_NODE) return [c, i]
    if (i < n) return [e, [...e.childNodes].indexOf(c) + 1]
    i -= n
  }
  return [e, e.childNodes.length]
}
// The marked spans of every field, as the CSS custom highlight `tag`: it leaves the nodes, the caret and undo alone.
const tagMarks = globalThis.CSS?.highlights ? new Highlight() : null
if (tagMarks) CSS.highlights.set('tag', tagMarks)
const pattern = (tags: string[]) =>
  tags.length ? new RegExp(tags.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g') : null

export function ChipText({
  value,
  onChange,
  tags,
  marks,
  chip,
  input,
  placeholder,
  rows,
  className,
  onKeyDown,
  onCopy,
  onPaste,
  onSelect,
}: {
  value: string
  onChange: (v: string) => void
  tags: string[] // the live ones: drawn as chips; any other is text
  marks?: readonly (readonly [number, number])[] // spans [from, to) of value to highlight (client/chat/complete.ts tagSpans)
  chip: (tag: string, x: ReactNode) => ReactNode // x: its remove button, last inside the chip
  input: RefObject<TextBox | null>
  placeholder: string
  rows: number
  className?: string
  onKeyDown?: (e: React.KeyboardEvent<TextBox>) => void
  onCopy?: (e: React.ClipboardEvent, text: string) => void
  onPaste?: (e: React.ClipboardEvent<TextBox>) => void
  onSelect?: (e: React.SyntheticEvent<TextBox>) => void
}) {
  const el = useRef<TextBox | null>(null)
  const [shells, setShells] = useState<HTMLElement[]>([])
  const caret = useRef(value.length) // the last selection inside, for a read while it has no focus
  const place = useRef<number | null>(null) // where the caret goes once value renders (an insert)
  const change = useRef(onChange)
  change.current = onChange
  const tagsKey = tags.join('\u0000')

  const at = (e: TextBox, node: Node, off: number) => {
    const r = document.createRange()
    r.setStart(e, 0)
    r.setEnd(node, off)
    return read(r.cloneContents()).length
  }
  const selection = (e: TextBox): [number, number] => {
    const s = getSelection()
    if (!s?.rangeCount || !e.contains(s.anchorNode)) return [caret.current, caret.current]
    const r = s.getRangeAt(0)
    return [at(e, r.startContainer, r.startOffset), at(e, r.endContainer, r.endOffset)]
  }
  const select = (e: TextBox, from: number, to = from) => {
    const r = document.createRange()
    r.setStart(...point(e, from))
    r.setEnd(...point(e, to))
    caret.current = to
    if (document.activeElement !== e) return
    const s = getSelection()!
    s.removeAllRanges()
    s.addRange(r)
  }
  const build = (e: TextBox, v: string) => {
    const re = pattern(tags),
      nodes: Node[] = [],
      made: HTMLElement[] = []
    let from = 0
    for (const m of re ? v.matchAll(re) : []) {
      if (m.index > from) nodes.push(document.createTextNode(v.slice(from, m.index)))
      const sh = document.createElement('span')
      sh.className = 'att-chip-at'
      sh.contentEditable = 'false'
      sh.dataset.tag = m[0]
      nodes.push(sh)
      made.push(sh)
      from = m.index + m[0].length
    }
    if (from < v.length) nodes.push(document.createTextNode(v.slice(from)))
    const end = document.createElement('br')
    end.dataset.end = ''
    e.replaceChildren(...nodes, end)
    setShells(made)
  }

  // The text as value says, drawn again only when it differs (typing leaves the nodes, and the browser's undo, alone).
  // A text set from outside (a recall, a suggestion) puts the caret at its end, as a textarea does.
  useLayoutEffect(() => {
    const e = el.current
    if (!e) return
    const p = place.current
    place.current = null
    const outside = read(e) !== value
    if (outside || !canonical(e) || shells.some((s) => !e.contains(s)) || tagsKey !== drawn.current) {
      const [a] = selection(e)
      build(e, value)
      drawn.current = tagsKey
      select(e, Math.min(p ?? (outside ? value.length : a), value.length))
    } else if (p !== null) select(e, p)
  }, [value, tagsKey])
  const drawn = useRef('')
  const marksKey = marks?.join(' ') ?? ''
  useLayoutEffect(() => {
    const e = el.current
    if (!e || !tagMarks || !marks?.length) return
    const rs = marks.map(([a, b]) => {
      const r = document.createRange()
      r.setStart(...point(e, a))
      r.setEnd(...point(e, b))
      tagMarks.add(r)
      return r
    })
    return () => rs.forEach((r) => tagMarks.delete(r))
  }, [value, tagsKey, marksKey])

  const input_ = () => {
    const e = el.current
    if (!e) return
    const v = read(e)
    if (!canonical(e)) {
      const [a] = selection(e)
      build(e, v)
      select(e, a)
    }
    caret.current = selection(e)[1]
    if (v !== value) change.current(v)
  }
  // value's [a, b) replaced by s, the caret after it
  const splice = (a: number, b: number, s: string) => {
    const v = read(el.current!)
    place.current = a + s.length
    change.current(v.slice(0, a) + s + v.slice(b))
  }
  // A chip goes whole on one Backspace or Delete: WebKit's first one only moves the caret past a non-editable span.
  const dropKey = (ev: React.KeyboardEvent) => {
    const e = el.current
    if (!e || (ev.key !== 'Backspace' && ev.key !== 'Delete') || ev.altKey || ev.metaKey || ev.ctrlKey) return
    const [a, b] = selection(e)
    if (a !== b) return
    const back = ev.key === 'Backspace'
    const tg = tagBeside(read(e), a, tags, back)
    if (!tg) return
    ev.preventDefault()
    splice(back ? a - tg.length : a, back ? a : a + tg.length, '')
  }
  const drop = (sh: HTMLElement) => {
    const e = el.current!
    const i = at(e, e, [...e.childNodes].indexOf(sh))
    splice(i, i + sh.dataset.tag!.length, '')
  }
  const bind = (e: TextBox | null) => {
    el.current = e
    input.current = e
    if (!e || Object.hasOwn(e, 'insert')) return
    // macOS inline predictions run as a composition in WebKit: Enter would only take the prediction. React's types
    // lack the attribute.
    e.setAttribute('writingsuggestions', 'false')
    Object.defineProperties(e, {
      value: { get: () => read(e) },
      selectionStart: { get: () => selection(e)[0] },
      selectionEnd: { get: () => selection(e)[1] },
      setSelectionRange: { value: (a: number, b: number) => select(e, a, b) },
      insert: {
        value: (s: string) => {
          const [a, b] = selection(e)
          splice(a, b, s)
        },
      },
    })
  }

  return (
    <>
      <div
        ref={(e) => bind(e as TextBox | null)}
        className={`chip-text${className ? ` ${className}` : ''}`}
        data-empty={value ? undefined : ''} // not a class: the empty state's .empty would take it
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-multiline
        aria-placeholder={placeholder}
        data-placeholder={placeholder}
        spellCheck
        style={{ '--rows': rows } as React.CSSProperties} // .dock-text's min-height counts its lines
        onInput={(ev) => !(ev.nativeEvent as InputEvent).isComposing && input_()}
        onCompositionEnd={input_}
        onKeyDown={(ev) => {
          onKeyDown?.(ev as React.KeyboardEvent<TextBox>)
          if (ev.defaultPrevented) return
          dropKey(ev)
          // a newline as text, not the block the browser would make
          if (ev.key === 'Enter' && !ev.nativeEvent.isComposing) (ev.preventDefault(), el.current?.insert('\n'))
        }}
        onPaste={(ev) => {
          onPaste?.(ev as React.ClipboardEvent<TextBox>)
          if (ev.defaultPrevented) return
          ev.preventDefault() // text only, never the page's markup
          el.current?.insert(pastedText(ev.clipboardData))
        }}
        onCopy={(ev) => {
          const s = getSelection()
          if (!onCopy || !s?.rangeCount || s.isCollapsed) return
          const field = ev.currentTarget
          const r = s.getRangeAt(0).cloneRange()
          if (!field.contains(r.commonAncestorContainer)) return
          const start = (
            r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement
          )?.closest('.att-chip-at')
          const end = (r.endContainer instanceof Element ? r.endContainer : r.endContainer.parentElement)?.closest(
            '.att-chip-at',
          )
          if (start?.parentElement === field) r.setStartBefore(start)
          if (end?.parentElement === field) r.setEndAfter(end)
          onCopy(ev, read(r.cloneContents()))
        }}
        onSelect={(ev) => {
          if (el.current) caret.current = selection(el.current)[1]
          onSelect?.(ev as React.SyntheticEvent<TextBox>)
        }}
      />
      {shells.map((s) =>
        createPortal(
          chip(
            s.dataset.tag!,
            <button
              type="button"
              className="att-x"
              tabIndex={-1}
              aria-label={t('common.remove')}
              title={t('common.remove')}
              onMouseDown={(ev) => (ev.preventDefault(), ev.stopPropagation())} // the composer keeps its cursor
              onClick={(ev) => (ev.stopPropagation(), drop(s))}
            >
              ×
            </button>,
          ),
          s,
          s.dataset.tag,
        ),
      )}
    </>
  )
}
