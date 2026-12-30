/** @jsxImportSource react */
// The chat composer's command popup: while the word at the cursor is "/" plus a name, it lists matching commands;
// while it is an @ or # word in a chat's or a new chat's composer, what it may name (client/chat/complete.ts), in the same popup.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'

import {
  complete,
  mentionAt,
  pickMention,
  tagSpans,
  useMentions,
  type Mention,
  type MentionAt,
} from '../../client/chat/complete.ts'
import { askSlash, peekSlash, slashAt, slashKey, slashList, type SlashSrc } from '../../client/chat/slash.ts'
import { msg } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { SlashCommand } from '../../protocol.ts'
import { imeKey } from '../keys.ts'
import { Icon } from '../ui/icons.tsx'
import { Popover } from '../ui/menu.tsx'
import type { TextBox } from './chip-text.tsx'

// src: a chat's own commands, or a new chat's (askSlash). duckdock's own act on a chat, so only a chat lists them.
// btw: the chat may have an aside (canSubchat), so /btw is listed. note: its /compact takes words.
type Src = SlashSrc & { btw?: boolean; note?: boolean }
// A composer's command menu as its field calls useSlash.
export type SlashOf = { call: Client['call']; host: string | undefined; src: Src | undefined; dest?: MentionAt }
export function useSlash(
  call: Client['call'],
  host: string | undefined,
  src: Src | undefined,
  text: string,
  setText: (s: string) => void,
  dest?: MentionAt, // where the composer's message goes, a chat's or a new chat's: @ and # complete
) {
  const key = host && src ? slashKey(host, src) : ''
  const [cmds, setCmds] = useState<SlashCommand[]>([])
  const [err, setErr] = useState('') // why the agent's list is missing
  const [idx, setIdx] = useState(0)
  const [shut, setShut] = useState<string | null>(null) // the query Esc closed it at (an @ or # word's: with its mark)
  const [caret, setCaret] = useState(text.length)
  const ta = useRef<TextBox | null>(null)
  const place = useRef<number | null>(null) // where a pick puts the cursor, once its text renders
  const at = slashAt(text, Math.min(caret, text.length))
  const typing = !!key && !!at
  // Asked on each opening: claude's list changes as skills are found.
  useEffect(() => {
    if (!typing) return
    let live = true
    setCmds(peekSlash(key) ?? [])
    setErr('')
    askSlash(call, host!, src!).then(
      (cs) => live && setCmds(cs),
      (e) => live && setErr(msg(e).slice(0, 80)),
    )
    return () => void (live = false)
  }, [key, typing])
  useEffect(() => setIdx(0), [text, at?.from])
  // A pick's cursor first, then the caret read back: any text change (typed, a pick, a chat switch, a recall)
  // leaves the cursor where the textarea has it, or at the end while it has no focus.
  useEffect(() => {
    const p = place.current,
      el = ta.current
    place.current = null
    if (p !== null) return void (el?.setSelectionRange(p, p), setCaret(p))
    setCaret(el && document.activeElement === el ? el.selectionStart : text.length)
  }, [text])
  const onSelect = (e: SyntheticEvent<TextBox>) => (
    (ta.current = e.currentTarget),
    setCaret(e.currentTarget.selectionStart)
  )

  const list =
    (typing
      && shut !== at.q
      && slashList(at, cmds, src && 'session' in src ? { btw: !!src.btw, note: src.note } : undefined))
    || []
  const c = Math.min(caret, text.length),
    word = ((w) => w && `${w.mark}${w.q}`)(dest && !at ? mentionAt(text, c) : null) || undefined
  const [adding, setAdding] = useState(false) // the + menu is open: its search reads the candidates too
  const can = useMentions(call, host, dest, !!word || text.includes('@') || adding) // a tag typed or recalled: files to mark
  const comp = (can && word !== shut && complete(text, c, can)) || null,
    refs = comp?.items ?? []
  const pickRef = (m: Mention) => {
    const r = pickMention(text, comp!, m)
    if (r.text === text) return void (ta.current?.setSelectionRange(r.at, r.at), setCaret(r.at))
    place.current = r.at
    setText(r.text)
  }
  const pick = (c: SlashCommand) => {
    const head = `${text.slice(0, at!.from)}/${c.name} `
    const next = head + text.slice(at!.to).replace(/^ /, '')
    // the same text renders nothing new, so its cursor goes now
    if (next === text) return void (ta.current?.setSelectionRange(head.length, head.length), setCaret(head.length))
    place.current = head.length
    setText(next)
  }
  // true: the key was the popup's.
  const onKey = (e: KeyboardEvent) => {
    if (imeKey(e.nativeEvent)) return false
    const k = e.key
    if (refs.length && !list.length) {
      if (k === 'ArrowDown' || k === 'ArrowUp')
        setIdx((i) => (i + (k === 'ArrowDown' ? 1 : refs.length - 1)) % refs.length)
      else if (k === 'Tab' || (k === 'Enter' && !e.shiftKey)) pickRef(refs[Math.min(idx, refs.length - 1)]!)
      else if (k === 'Escape') setShut(word!)
      else return false
      e.preventDefault()
      e.stopPropagation()
      return true
    }
    if (!list.length) return false
    if (k === 'Enter' && list.some((c) => c.name === at!.q)) return false // complete already: main.tsx sends it
    if (k === 'ArrowDown' || k === 'ArrowUp')
      setIdx((i) => (i + (k === 'ArrowDown' ? 1 : list.length - 1)) % list.length)
    else if (k === 'Tab' || (k === 'Enter' && !e.shiftKey)) pick(list[Math.min(idx, list.length - 1)]!)
    else if (k === 'Escape') setShut(at!.q)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  // The + menu's search (chat/attach.tsx AddMenu): an @ word's candidates (files, chats) and a # word's (tickets) for q; a
  // pick goes in at the caret as a tag and a space.
  const find = (q: string) =>
    can
      ? [...(complete(`@${q}`, q.length + 1, can)?.items ?? []), ...(complete(`#${q}`, q.length + 1, can)?.items ?? [])]
      : []
  const put = (m: Mention) => {
    const pre = text.slice(0, c),
      gap = pre && !/\s$/.test(pre) ? ' ' : ''
    const head = `${pre}${gap}${m.insert} `
    place.current = head.length
    setText(head + text.slice(c).replace(/^ /, ''))
  }
  const group = (i: number) => (i === 0 || refs[i - 1]!.group !== refs[i]!.group) && refs[i]!.group
  useLayoutEffect(() => {
    if (!list.length && !refs.length) return
    globalThis.document?.querySelector('.pop.slash [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [idx, list.length, refs.length])
  const popup =
    list.length > 0 ? (
      <Popover
        side="up"
        stretch
        focus={false}
        anchor={(el) => el.parentElement!.getBoundingClientRect()}
        close={() => setShut(at!.q)}
        className="menu slash"
        role="listbox"
      >
        {list.map((c, i) => (
          <div
            key={c.name}
            role="option"
            aria-selected={i === idx}
            className={`mi${i === idx ? ' on' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setIdx(i)}
            onClick={() => pick(c)}
          >
            <span className="mono">
              /{c.name}
              {c.argumentHint && <span className="muted"> {c.argumentHint}</span>}
            </span>
            <span className="mi-label muted">{c.description}</span>
          </div>
        ))}
        {err && <div className="menu-note muted">{t('chat.slashUnavailable', { error: err })}</div>}
      </Popover>
    ) : (
      refs.length > 0 && (
        <Popover
          side="up"
          stretch
          focus={false}
          anchor={(el) => el.parentElement!.getBoundingClientRect()}
          close={() => setShut(word!)}
          className="menu slash"
          role="listbox"
        >
          {refs.map((m, i) => [
            group(i) && (
              <div
                key={`g-${m.group}`}
                className="rail-lbl"
              >
                {t(`mention.${m.group}`)}
              </div>
            ),
            <div
              key={m.insert}
              role="option"
              aria-selected={i === idx}
              className={`mi${i === idx ? ' on' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setIdx(i)}
              onClick={() => pickRef(m)}
            >
              <RefRow m={m} />
            </div>,
          ])}
        </Popover>
      )
    )
  return {
    popup,
    onKey,
    onSelect,
    marks: can ? tagSpans(text, can) : [],
    refs: dest ? { find, put, open: setAdding } : undefined,
  }
}

// A tag's row (the design's insert menu): its kind's icon, the tag, its detail right.
export const RefRow = ({ m }: { m: Mention }) => (
  <>
    <span className="hstack">
      <span className="att-ic">
        {m.group === 'tickets' ? (
          <b className="mono">#</b>
        ) : (
          <Icon
            name={m.group === 'files' ? 'file' : m.group === 'bots' ? 'users' : 'messageSquare'}
            size={12}
          />
        )}
      </span>
      <span className={m.group === 'chats' || m.group === 'bots' ? 'trunc' : 'trunc mono'}>
        {m.group === 'tickets' ? m.label.slice(1) : m.label}
      </span>
    </span>
    {m.detail && <span className="meta trunc">{m.detail}</span>}
  </>
)
