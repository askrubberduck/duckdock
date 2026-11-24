// A sign-in hostd runs for the human (agent.login), as the app's dialog and the TUI's popup show it: asked, then its
// page and code while it waits, then how it ended.
import { AGENT_TRAITS } from '../agents.ts'
import type { AgentKind, AgentLoginHow } from '../protocol.ts'
import type { Client } from './types.ts'

export type SignIn =
  | { state: 'asking' }
  | { state: 'waiting'; url: string; code?: string }
  | { state: 'done' }
  | { state: 'failed'; error: string }

// A browser sign-in's callback listens on the host's localhost: only local's, and only where this client opens pages on
// that machine (here: false in a paired device's page, a TUI over ssh).
export const loginHow = (host: string, device?: boolean, here = true): AgentLoginHow =>
  host === 'local' && here && !device ? 'browser' : 'device'
// A sign-in hostd gives up on (its LOGIN_MS) a client gives up on too, a minute later: a host gone mid-way says no end.
export const SIGN_IN_MS = 16 * 60_000

// A login menu's own device-code row: where the plain login is not one already (a sign-in hostd runs is one on a
// remote host; a CLI's in a terminal is one nowhere).
export const deviceRow = (host: string, a: AgentKind) =>
  AGENT_TRAITS[a].deviceLogin && (AGENT_TRAITS[a].hostLogin ? host === 'local' : host !== 'local')

// Starts it; set gets each state. Returns its cancel: closing the dialog ends a sign-in still open.
export function signIn(
  client: Pick<Client, 'on' | 'call'>,
  host: string,
  agent: AgentKind,
  how: AgentLoginHow,
  set: (s: SignIn) => void,
) {
  let id: string | undefined,
    over = false
  const early = new Map<string, SignIn>() // ends that came before the reply named its id
  const end = (s: SignIn) => ((over = true), off(), clearTimeout(late), set(s))
  const endOf = (u: { ok: boolean; error?: string }): SignIn =>
    u.ok ? { state: 'done' } : { state: 'failed', error: u.error ?? '' }
  const off = client.on((u) => {
    if (u.type !== 'login' || u.host !== host || over) return
    if (!id) early.set(u.id, endOf(u))
    else if (u.id === id) end(endOf(u))
  })
  const late = setTimeout(() => end({ state: 'failed', error: '' }), SIGN_IN_MS)
  set({ state: 'asking' })
  client.call(host, 'agent.login', { agent, how }).then(
    (r) => {
      if (over) return void client.call(host, 'agent.loginCancel', { id: r.id }).catch(() => {})
      id = r.id
      const e = early.get(r.id)
      e ? end(e) : set({ state: 'waiting', url: r.url, ...(r.code && { code: r.code }) })
    },
    (e: Error) => end({ state: 'failed', error: e.message }),
  )
  return () => {
    if (over) return
    ;((over = true), off(), clearTimeout(late))
    if (id) void client.call(host, 'agent.loginCancel', { id }).catch(() => {})
  }
}
