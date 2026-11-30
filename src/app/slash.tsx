/** @jsxImportSource react */
// The chat composer's command popup: while the word at the cursor is "/" plus a name, it lists matching commands;
// while it is an @ or # word in a chat's composer, what it may name (client/complete.ts), in the same popup.
import { useEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'

import { complete, mentionAt, pickMention, tagSpans, useMentions, type Mention } from '../client/complete.ts'
import { msg } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, ProjectId, Session, SessionId, SlashCommand } from '../protocol.ts'
import type { TextBox } from './chip-text.tsx'
import { imeKey } from './keys.ts'
import { Popover } from './ui/menu.tsx'

// duckdock's own, run by App's send (acts/chat.ts) instead of being sent as text; they shadow an agent's same name.
export const builtins = (): SlashCommand[] => [{ name: 'compact', description: t('chat.slashCompact') }]

// Prefix matches first, then substring ones, each in list order (first of a name wins). null: not a name being typed.
export function slashMatches(cmds: SlashCommand[], text: string): SlashCommand[] | null {
  const q = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase()
  if (q === undefined) return null
  const all = cmds.filter((c, i) => cmds.findIndex((x) => x.name === c.name) === i)
  const at = (c: SlashCommand) => c.name.toLowerCase().indexOf(q)
  return [...all.filter((c) => at(c) === 0), ...all.filter((c) => at(c) > 0)]
}

// The word at the cursor, at the start or after whitespace, when it is "/" plus a name (the TUI's composer too).
// q: the name typed; from, to: the word, which a pick replaces; whole: the word is all the text, the only place
// duckdock's own commands run (a send takes them only as the whole message).
export function slashAt(text: string, at: number): { q: string; from: number; to: number; whole: boolean } | null {
  const m = /(^|\s)\/(\S*)$/.exec(text.slice(0, at))
  if (!m) return null
  const after = /^\S*/.exec(text.slice(at))![0]
  const from = m.index + m[1]!.length,
    to = at + after.length
  return { q: m[2]! + after, from, to, whole: from === 0 && to === text.length }
}

const cache = new Map<string, SlashCommand[]>() // by host/session or host/agent/project: shown while a fresh list loads

// src: a chat's own commands (session.commands), or a new chat's (agent.commands: the new-chat composer, before
// there is a session). duckdock's own act on a chat, so only a chat lists them.
// btw: the chat may have an aside (canSubchat), so /btw is listed.
type SlashSrc = { session: SessionId; btw?: boolean } | { agent: AgentKind; project?: ProjectId }
export function useSlash(
  call: Client['call'],
  host: string | undefined,
  src: SlashSrc | undefined,
  text: string,
  setText: (s: string) => void,
  chat?: Session, // the chat whose composer this is: @ and # complete
) {
  const key = host && src ? `${host}/${'session' in src ? src.session : `${src.agent}/${src.project ?? ''}`}` : ''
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
    setCmds(cache.get(key) ?? [])
    setErr('')
    const asked =
      'session' in src!
        ? call(host!, 'session.commands', { session: src.session }).then((r) => r.commands)
        : call(host!, 'agent.commands', { agent: src!.agent, ...(src!.project && { project: src!.project }) }).then(
            (r) => (r.error ? Promise.reject(new Error(r.error)) : r.commands),
          )
    asked.then(
      (cs) => (cache.set(key, cs), live && setCmds(cs)),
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

  // Mid-text: the agent's commands only; duckdock's own act on the chat, so only as the whole message.
  const own =
    at?.whole && src && 'session' in src
      ? [...builtins(), ...(src.btw ? [{ name: 'btw', description: t('cmd.btw'), argumentHint: t('btw.hint') }] : [])]
      : []
  const list = (typing && shut !== at.q && slashMatches([...own, ...cmds], `/${at.q}`)) || []
  const c = Math.min(caret, text.length),
    word = ((w) => w && `${w.mark}${w.q}`)(chat && !at ? mentionAt(text, c) : null) || undefined
  const can = useMentions(call, host, chat, !!word || text.includes('@')) // a tag typed or recalled: files to mark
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
  const group = (i: number) => (i === 0 || refs[i - 1]!.group !== refs[i]!.group) && refs[i]!.group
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
            ref={(el) => void (i === idx && el?.scrollIntoView({ block: 'nearest' }))}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setIdx(i)}
            onClick={() => pick(c)}
          >
            <span className="mono">
              /{c.name}
              {c.argumentHint && <span className="dim"> {c.argumentHint}</span>}
            </span>
            <span className="mi-label dim">{c.description}</span>
          </div>
        ))}
        {err && <div className="dim small slash-note">{t('chat.slashUnavailable', { error: err })}</div>}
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
                className="mi-group"
              >
                {t(`mention.${m.group}`)}
              </div>
            ),
            <div
              key={m.insert}
              role="option"
              aria-selected={i === idx}
              className={`mi${i === idx ? ' on' : ''}`}
              ref={(el) => void (i === idx && el?.scrollIntoView({ block: 'nearest' }))}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setIdx(i)}
              onClick={() => pickRef(m)}
            >
              <span className="ref-row">
                {m.group === 'files' ? (
                  <span className="icon">▤</span>
                ) : m.group === 'chats' ? (
                  <span className="dot" />
                ) : (
                  <span />
                )}
                <span className={m.group === 'files' ? 'mono' : undefined}>{m.label}</span>
                <span className="dim trunc">{m.detail}</span>
              </span>
            </div>,
          ])}
        </Popover>
      )
    )
  return { popup, onKey, onSelect, marks: can ? tagSpans(text, can) : [] }
}
