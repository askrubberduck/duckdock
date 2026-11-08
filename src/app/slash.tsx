/** @jsxImportSource react */
// The chat composer's command popup: while the text is "/" plus a name and no space, it lists matching commands.
import { useEffect, useState, type KeyboardEvent } from 'react'

import { msg } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, ProjectId, SessionId, SlashCommand } from '../protocol.ts'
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

const cache = new Map<string, SlashCommand[]>() // by host/session or host/agent/project: shown while a fresh list loads

// src: a chat's own commands (session.commands), or a new chat's (agent.commands: the new-chat composer, before
// there is a session). duckdock's own act on a chat, so only a chat lists them.
type SlashSrc = { session: SessionId } | { agent: AgentKind; project?: ProjectId }
export function useSlash(
  call: Client['call'],
  host: string | undefined,
  src: SlashSrc | undefined,
  text: string,
  setText: (s: string) => void,
) {
  const key = host && src ? `${host}/${'session' in src ? src.session : `${src.agent}/${src.project ?? ''}`}` : ''
  const typing = !!key && /^\/\S*$/.test(text)
  const [cmds, setCmds] = useState<SlashCommand[]>([])
  const [err, setErr] = useState('') // why the agent's list is missing
  const [idx, setIdx] = useState(0)
  const [shut, setShut] = useState<string | null>(null) // the text Esc closed it at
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
  useEffect(() => setIdx(0), [text])

  const list =
    (typing && shut !== text && slashMatches([...(src && 'session' in src ? builtins() : []), ...cmds], text)) || []
  const pick = (c: SlashCommand) => setText(`/${c.name} `)
  // true: the key was the popup's.
  const onKey = (e: KeyboardEvent) => {
    if (!list.length || imeKey(e.nativeEvent)) return false
    const k = e.key
    if (k === 'Enter' && list.some((c) => `/${c.name}` === text)) return false // complete already: main.tsx sends it
    if (k === 'ArrowDown' || k === 'ArrowUp')
      setIdx((i) => (i + (k === 'ArrowDown' ? 1 : list.length - 1)) % list.length)
    else if (k === 'Tab' || (k === 'Enter' && !e.shiftKey)) pick(list[Math.min(idx, list.length - 1)]!)
    else if (k === 'Escape') setShut(text)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  const popup = list.length > 0 && (
    <Popover
      side="up"
      stretch
      focus={false}
      anchor={(el) => el.parentElement!.getBoundingClientRect()}
      close={() => setShut(text)}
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
  )
  return { popup, onKey }
}
