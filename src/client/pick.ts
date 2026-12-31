// A pick in a chat's field, the app's and the TUI's: its model, its agent or its rights.
import { t } from '../i18n/index.ts'
import {
  type AgentId,
  type Helper,
  kindsFor,
  liveEvents,
  type PermissionMode,
  type Session,
  type SessionEvent,
} from '../protocol.ts'
import { otherAgent, type Slot } from './agents/models.ts'
import { botRows, helperAt, putHelper } from './bots/helpers.ts'
import type { Call } from './move.ts'
import type { HostState } from './types.ts'

// null: the agent's default. In a bot's conversation the pick changes the bot, whose tasks take it too (hostd refuses
// session.configure there).
type Choice = { agent?: AgentId; permission?: PermissionMode } & Partial<
  Record<'model' | 'effort', string | null> & Record<'fast', boolean | null>
>
export async function configure(call: Call, host: string, s: Session, p: Choice) {
  if (!s.talk) return call(host, 'session.configure', { session: s.id, ...p })
  const x = helperAt(botRows(), host, s.helper)?.x
  if (!x) throw new Error(t('helper.gone'))
  const own = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? undefined])) as Partial<Helper>,
    { kinds, ...next } = { ...x, ...own }
  return putHelper(call, host, { ...next, ...kindsFor({ agent: next.agent, kinds }) })
}

// The rights that a chat's field shows. In a bot's conversation they are the bot's own, which a pick there changes and
// its tasks take: the conversation itself never works without asking (talkPermission).
export const permissionShown = (host: string, s: Session) =>
  (s.talk && helperAt(botRows(), host, s.helper)?.x.permission) || s.permission

// Picking s in a chat (configure).
const switchBy = (c: Pick<Session, 'agent'>, s: Slot) => ({
  ...(s.agent !== c.agent && { agent: s.agent }),
  model: s.model || null,
  effort: s.effort || null,
  fast: s.fast || null,
})

// A pick in a chat, the app's and the TUI's: in place, or in the new chat it returns.
export async function pickModel(call: Call, h: HostState, c: Session, s: Slot, events?: SessionEvent[]) {
  if (s.agent !== c.agent && otherAgent(c) === 'newChat') return handOff(call, h.name, c, s, events)
  await configure(call, h.name, c, switchBy(c, s))
}
// Another agent's model for a chat that keeps its agent: a new chat on it holding the whole conversation (session.fork
// at the newest live event, then session.configure while the fork is agentOpen). events: the chat's, if loaded.
// undefined: no event to fork at.
export async function handOff(call: Call, host: string, c: Session, s: Slot, events?: SessionEvent[]) {
  const seq = liveEvents(events ?? (await call(host, 'session.events', { session: c.id, since: 0 }))).at(-1)?.seq
  if (seq === undefined) return
  const f = await call(host, 'session.fork', { session: c.id, seq })
  return call(host, 'session.configure', { session: f.id, ...switchBy(f, s) })
}
