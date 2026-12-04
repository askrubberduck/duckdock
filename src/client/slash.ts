// The slash commands both frontends list in a composer: duckdock's own, the word being typed, the match order, and the
// agent's list as hostd gives it, kept to show while a fresh one loads.
import { ttlCache } from '../cache.ts'
import { t } from '../i18n/index.ts'
import type { AgentKind, ProjectId, SessionId, SlashCommand } from '../protocol.ts'
import type { Client } from './types.ts'

// duckdock's own, run by the send (acts/chat.ts, the TUI's) instead of being sent as text; they shadow an agent's same name.
export const builtins = (): SlashCommand[] => [{ name: 'compact', description: t('chat.slashCompact') }]

// Prefix matches first, then substring ones, each in list order (first of a name wins). null: not a name being typed.
export function slashMatches(cmds: SlashCommand[], text: string): SlashCommand[] | null {
  const q = /^\/(\S*)$/.exec(text)?.[1]?.toLowerCase()
  if (q === undefined) return null
  const all = cmds.filter((c, i) => cmds.findIndex((x) => x.name === c.name) === i)
  const at = (c: SlashCommand) => c.name.toLowerCase().indexOf(q)
  return [...all.filter((c) => at(c) === 0), ...all.filter((c) => at(c) > 0)]
}

// The word at the cursor, at the start or after whitespace, when it is "/" plus a name.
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

// A chat's own commands (session.commands), or a new chat's (agent.commands: the new-chat composer, before there is a
// session).
export type SlashSrc = { session: SessionId } | { agent: AgentKind; project?: ProjectId }
export const slashKey = (host: string, src: SlashSrc) =>
  `${host}/${'session' in src ? src.session : `${src.agent}/${src.project ?? ''}`}`
const kept = ttlCache<SlashCommand[]>(Infinity, 500) // shown while a fresh list loads
export const peekSlash = (key: string) => kept.peek(key)
// Asked on each opening: claude's list changes as skills are found. Keeps what it reads.
export function askSlash(call: Client['call'], host: string, src: SlashSrc): Promise<SlashCommand[]> {
  const asked =
    'session' in src
      ? call(host, 'session.commands', { session: src.session }).then((r) => r.commands)
      : call(host, 'agent.commands', { agent: src.agent, ...(src.project && { project: src.project }) }).then((r) =>
          r.error ? Promise.reject(new Error(r.error)) : r.commands,
        )
  return asked.then((cs) => (kept.set(slashKey(host, src), cs), cs))
}
