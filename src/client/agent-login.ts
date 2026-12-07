// A sign-in hostd runs for the human (agent.login), as the app's dialog and the TUI's popup show it: asked, then its
// page and code while it waits, then how it ended.
import { AGENT_TRAITS } from '../agents.ts'
import { t } from '../i18n/index.ts'
import type { AgentAuth, AgentKind, AgentLoginHow, AgentUsage, LoginWays } from '../protocol.ts'
import { AGENT_NAME } from './look.ts'
import { refreshStatus } from './scope.ts'
import type { Client, HostState } from './types.ts'

export type SignIn =
  | { state: 'asking' }
  // send: the code the page shows, typed back (a sign-in with paste); checking: sent, its end awaited
  | { state: 'waiting'; url: string; code?: string; send?: (code: string) => void }
  | { state: 'checking' }
  | { state: 'done'; account?: Pick<NonNullable<AgentUsage['account']>, 'plan' | 'email'> }
  | { state: 'failed'; error: string }

// A browser sign-in's callback listens on the host's localhost: only local's, and only where this client opens pages on
// that machine (here: false in a paired device's page, a TUI over ssh).
export const loginHow = (host: string, device?: boolean, here = true): AgentLoginHow =>
  host === 'local' && here && !device ? 'browser' : 'device'
// A sign-in hostd gives up on (its LOGIN_MS) a client gives up on too, a minute later: a host gone mid-way says no end.
export const SIGN_IN_MS = 16 * 60_000
// A done sign-in's account as both frontends show it: its plan and email.
export const accountLine = (a: NonNullable<Extract<SignIn, { state: 'done' }>['account']>) =>
  [a.plan, a.email].filter(Boolean).join(' · ')
// A sign-in that took waits this long for the account hostd reads after it (Notifications.usage): then done without it.
// Mutable for tests.
export const signInWait = { accountMs: 5000 }

// hostd runs the agent's sign-in (AGENT_TRAITS.hostLogin), else its CLI logs in in a terminal. A hostd left outdated
// (busy at the update) may not run it yet: claude's came in 0.9.1 (before 0.10.0: drop the outdated check).
export const hostSignsIn = (h: Pick<HostState, 'outdated'> | undefined, a: AgentKind) =>
  AGENT_TRAITS[a].hostLogin && h?.outdated !== 'hostd'
// A login menu's own device-code row: where the plain login is not one already (a sign-in hostd runs is one on a
// remote host; a CLI's in a terminal is one nowhere).
export const deviceRow = (host: string, a: AgentKind) =>
  AGENT_TRAITS[a].deviceLogin && (AGENT_TRAITS[a].hostLogin ? host === 'local' : host !== 'local')

// A sign-in way the agent's own config allows on the host (AgentAuth.policy): login, its sign-in (hostd's, its CLI's, a
// device code); key, an API key.
export const allows = (auth: Pick<AgentAuth, 'policy'> | undefined, way: 'login' | 'key') =>
  !auth?.policy?.only || auth.policy.only === way
// Why a way is gone, one line: the one the config allows, the workspace its sign-in must pick. null: none gone.
export function policyNote(a: AgentKind, auth: Pick<AgentAuth, 'policy'> | undefined) {
  const p = auth?.policy
  if (!p) return null
  return [
    p.only && t(p.only === 'key' ? 'agents.policy.key' : 'agents.policy.login', { agent: AGENT_NAME[a] }),
    p.workspaces?.length && t('agents.policy.workspace', { agent: AGENT_NAME[a], ws: p.workspaces.join(', ') }),
  ]
    .filter(Boolean)
    .join(' ')
}

// Starts it; set gets each state, done with the account's plan and email once they come. Returns its cancel: closing
// the dialog ends a sign-in still open.
export function signIn(
  client: Pick<Client, 'on' | 'call'>,
  host: string,
  agent: AgentKind,
  how: AgentLoginHow,
  set: (s: SignIn) => void,
  ways: LoginWays = {},
) {
  let id: string | undefined,
    over = false,
    took = false // done: the account is awaited
  const early = new Map<string, SignIn>() // ends that came before the reply named its id
  // done: hostd reads the host's status again, so a page left open (Settings › Agents) shows the account
  const end = (s: SignIn) => (
    (over = true),
    off(),
    clearTimeout(late),
    s.state === 'done' && refreshStatus(client.call, host),
    set(s)
  )
  const endOf = (u: { ok: boolean; error?: string }): SignIn =>
    u.ok ? { state: 'done' } : { state: 'failed', error: u.error ?? '' }
  // done waits for the account (still cancellable: the sign-in has ended, so a cancel sends nothing)
  const ended = (s: SignIn) =>
    s.state === 'done'
      ? ((took = true), clearTimeout(late), (late = setTimeout(() => end(s), signInWait.accountMs)))
      : end(s)
  const off = client.on((u) => {
    if ((u.type !== 'usage' && u.type !== 'login') || u.host !== host || over) return
    if (u.type === 'usage' && took && u.agent === agent && u.usage.account) {
      const { plan, email } = u.usage.account
      return end({
        state: 'done',
        ...((plan || email) && { account: { ...(plan && { plan }), ...(email && { email }) } }),
      })
    }
    if (u.type !== 'login' || took) return
    if (!id) early.set(u.id, endOf(u))
    else if (u.id === id) ended(endOf(u))
  })
  let late = setTimeout(() => end({ state: 'failed', error: '' }), SIGN_IN_MS)
  set({ state: 'asking' })
  const send = (code: string) => {
    if (over || took || !id) return
    set({ state: 'checking' })
    client.call(host, 'agent.loginCode', { id, code }).catch((e: Error) => end({ state: 'failed', error: e.message }))
  }
  const opts = { ...(ways.console && { console: true }), ...(ways.sso && { sso: true }) }
  client.call(host, 'agent.login', { agent, how, ...opts }).then(
    (r) => {
      if (over) return void client.call(host, 'agent.loginCancel', { id: r.id }).catch(() => {})
      id = r.id
      const e = early.get(r.id)
      e ? ended(e) : set({ state: 'waiting', url: r.url, ...(r.code && { code: r.code }), ...(r.paste && { send }) })
    },
    (e: Error) => end({ state: 'failed', error: e.message }),
  )
  return () => {
    if (over) return
    ;((over = true), off(), clearTimeout(late))
    if (id && !took) void client.call(host, 'agent.loginCancel', { id }).catch(() => {})
  }
}
