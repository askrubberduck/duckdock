// The slash commands both frontends list in a composer: duckdock's own, the word being typed, the match order, and the
// agent's list as hostd gives it, kept to show while a fresh one loads.
import { t } from '../../i18n/index.ts'
import { ttlCache } from '../../lib/cache.ts'
import { labsTyped, type Lab } from '../../lib/labs.ts'
import type { AgentId, ProjectId, SessionId, SlashCommand } from '../../protocol.ts'
import { labOn } from '../scope.ts'
import type { Client } from '../types.ts'

// duckdock's own, run by the send (acts/chat.ts, the TUI's) instead of being sent as text; they shadow an agent's same
// name. btw: the chat takes an aside (canSubchat), so /btw is listed. note: its /compact takes words (AGENT_TRAITS).
type Own = { btw: boolean; note?: boolean }
const builtins = ({ btw, note }: Own): SlashCommand[] => [
  { name: 'compact', description: t('chat.slashCompact'), ...(note && { argumentHint: t('chat.compactHint') }) },
  ...(btw ? [{ name: 'btw', description: t('cmd.btw'), argumentHint: t('btw.hint') }] : []),
]
const BUILTIN = ['compact', 'btw']
// A frontend's own command of a lab shows only with that lab on; /labs only once typed whole.
// The helpers' page has the factory's foreman too, so either lab opens it. helpers and bots are its former names.
const LAB_CMDS = new Map<string, Lab[]>([
  ['factory', ['factory']],
  ['board', ['board']],
  ['flock', ['bots', 'factory']],
  ['helpers', ['bots', 'factory']],
  ['bots', ['bots', 'factory']],
])
export const offLab = (name: string) => LAB_CMDS.get(name)?.some(labOn) === false
export const unlisted = (name: string, q: string) => (name === 'labs' && !labsTyped(q)) || offLab(name)

// The menu for a "/" word (slashAt): duckdock's own first, then the agent's cmds. own: the composer is a chat's (a new
// chat's runs none of duckdock's own); they list only while the word is the whole text, as a send runs them only then.
// extra: the frontend's own commands, each unless unlisted; never /compact or /btw, which this rule lists. With no
// aside (own.btw false) no /btw lists, the agent's neither.
export const slashList = (
  at: { q: string; whole: boolean },
  cmds: SlashCommand[],
  own?: Own & { extra?: SlashCommand[] },
): SlashCommand[] =>
  slashMatches(
    [
      ...(own && at.whole
        ? [...builtins(own), ...(own.extra ?? []).filter((c) => !BUILTIN.includes(c.name) && !unlisted(c.name, at.q))]
        : []),
      // no aside here: an agent's own /btw would list a command that a send refuses
      ...(own && at.whole && !own.btw ? cmds.filter((c) => c.name !== 'btw') : cmds),
    ],
    `/${at.q}`,
  ) ?? []

// Prefix matches first, then substring ones, each in list order (first of a name wins). null: not a name being typed.
function slashMatches(cmds: SlashCommand[], text: string): SlashCommand[] | null {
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
export type SlashSrc = { session: SessionId } | { agent: AgentId; project?: ProjectId }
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
