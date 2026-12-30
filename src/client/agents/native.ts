// The agents' own CLIs as argv: sign in, sign out, an MCP server's sign-in, and a chat opened in its agent's own UI.
import { AGENT_TRAITS, isAgent } from '../../agents.ts'
import { t } from '../../i18n/index.ts'
import { envOver } from '../../lib/env-over.ts'
import { nativeName, tmuxNew } from '../../lib/tmux.ts'
import { withDir } from '../../native-cmd.ts'
import {
  type AcpId,
  AGENTS,
  type AgentId,
  type AgentKind,
  agentSettingsOf,
  FORGE_CLI,
  FORGE_CLIS,
  FORGES,
  type ForgeCli,
  isForgeCli,
  type HostSettings,
  type HostStatus,
  type Session,
  type SessionId,
  usesSecret,
} from '../../protocol.ts'
import { agentName } from '../look.ts'
import type { Client } from '../types.ts'

// exe: host.status's path for the agent (its settings path, else hostd's PATH lookup); the bare name when unknown.
// A remote login's browser runs here but goes through the host (hosts/login.ts); device: a device code instead
// (remote hosts offer it), its page opens wherever the user likes.
// A forge's CLI takes its own (FORGE_CLI); gh asks itself whether git should use the login, and the answer stands.
const LOGIN_ARGS: Record<AgentKind, string[]> = {
  // opencode: --standalone, or it starts its background server and leaves it running on the host.
  // antigravity: no login command; agy's own TUI signs in on its first start.
  claude: ['auth', 'login'],
  codex: ['login'],
  opencode: ['auth', 'login', '--standalone'],
  antigravity: [],
  grok: ['login'],
}
// target: one of the agent's providers (opencode's integration id), its own sign-in.
export const loginCmd = (
  a: LoginKind,
  exe: string = isForgeCli(a) ? a : AGENT_TRAITS[a].exe,
  device = false,
  target?: string,
) => [
  exe,
  ...(isForgeCli(a) ? FORGE_CLI[a].login : LOGIN_ARGS[a]),
  ...(device && !isForgeCli(a) && AGENT_TRAITS[a].deviceLogin ? ['--device-auth'] : []),
  ...(target ? [target] : []),
]
// loginCmd with the agent's home-dir override from the host's settings (settings.get), as its chats get it
// (hostd hostd/server/server.ts): the login lands where they look. Never a ${secret:…} one.
export function loginArgv(
  a: LoginKind,
  s: HostSettings | null | undefined,
  exe?: string,
  device = false,
  target?: string,
): string[] {
  return [...(isForgeCli(a) ? [] : homeEnv(a, s)), ...loginCmd(a, exe, device, target)]
}
// An agent over ACP signs in by the argv it named (login, agent.models), else by its own program, with the env its chats
// get. path: host.status's, for a program that a terminal's PATH lacks.
export function acpLoginArgv(a: AcpId, s: HostSettings | null | undefined, login?: string[], path?: string): string[] {
  const own = agentSettingsOf(s, a)?.command?.[0],
    [cmd, ...args] = login ?? (own ? [own] : [])
  return [...homeEnv(a, s), (cmd === own && path) || cmd!, ...args]
}
// Its CLI's logout, in the same home dir. opencode picks the account in the terminal; antigravity has none. A forge's
// CLI takes its own (FORGE_CLI).
const LOGOUT_ARGS: Record<AgentKind, string[] | null> = {
  claude: ['auth', 'logout'],
  codex: ['logout'],
  opencode: ['auth', 'logout', '--standalone'],
  antigravity: null,
  grok: ['logout'],
}
const logoutArgs = (a: LoginKind) => (isForgeCli(a) ? FORGE_CLI[a].logout : LOGOUT_ARGS[a])
export const logoutCmd = (a: LoginKind, exe: string = isForgeCli(a) ? a : AGENT_TRAITS[a].exe, target?: string) => [
  exe,
  ...(logoutArgs(a) ?? []),
  ...(target ? [target] : []),
]
export function logoutArgv(a: LoginKind, s: HostSettings | null | undefined, exe?: string, target?: string): string[] {
  return [...(isForgeCli(a) ? [] : homeEnv(a, s)), ...logoutCmd(a, exe, target)]
}
export const canLogout = (a: LoginKind) => !!logoutArgs(a)
// An MCP server's sign-in (Session.mcp's auth) by the agent's CLI (AgentTraits.mcpLogin), in the chat's home dir and
// workspace (a project's own servers are its config's).
export function mcpLoginArgv(
  a: AgentKind,
  s: HostSettings | null | undefined,
  dir: string,
  server: string,
  exe: string = AGENT_TRAITS[a].exe,
): string[] {
  const cmd = [...homeEnv(a, s), ...withDir([exe, ...AGENT_TRAITS[a].mcpLogin!, '--', server])] // a name never reads as a flag
  return ['sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', dir, ...cmd]
}
// `env VAR=dir …`: the agent's home-dir override and the home dirs (HOME, XDG) that the host's settings set, as its
// chats get them (hostd's node/proc.ts agentHome), or nothing. A ${secret:…} value, or a relative home, is no dir. Which
// variable moves an agent over ACP is not known: each of its own that is a path goes, no other (a key would show in the
// host's process list).
function homeEnv(a: AgentId, s: HostSettings | null | undefined): string[] {
  const e = envOver({ host: s ?? {}, agent: a }),
    own = isAgent(a) ? AGENT_TRAITS[a].homeEnv : undefined,
    names = own ? [own] : Object.keys(agentSettingsOf(s, a)?.env ?? {}),
    kv = [...new Set([...names, 'HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME'])].flatMap((k) => {
      const v = e[k]
      return v && !usesSecret(v) && (k === own || v.startsWith('/')) ? [`${k}=${v}`] : []
    })
  return kv.length ? ['env', ...kv] : []
}

// What can be logged in on a host: the agents and the forges' CLIs (a forge's PRs, gh's git over HTTPS; their own
// login, no agent's home dir), by the forge's name.
export type LoginKind = AgentKind | ForgeCli
export const LOGINS: LoginKind[] = [...AGENTS, ...FORGE_CLIS]
export const loginName = (k: LoginKind | AcpId) => (isForgeCli(k) ? FORGES[FORGE_CLI[k].forge].name : agentName(k))
// A login's state: a forge CLI's by its forge.
export const loginAuth = (st: HostStatus | null | undefined, k: LoginKind) =>
  isForgeCli(k) ? st?.forges[FORGE_CLI[k].forge] : st?.agents[k]

// The argv of the chat's agent's TUI, in a terminal of its own. One that runs is attached to, never released again: a
// release mints its MCP token anew (hostd's nativeMcp), and the running TUI holds the old one. `true`: it ended meanwhile,
// and the terminal ends at once. still: false once the human left meanwhile; null then, and no release takes the chat
// from them again.
export async function nativeArgv(call: Client['call'], host: string, s: Session, still = () => true) {
  if (s.status === 'released' && (await call(host, 'host.terms', {})).sessions.includes(s.id))
    return tmuxNew(nativeName(s.id), s.workspace.dir, ['true'])
  if (!still()) return null
  const rel = await call(host, 'session.release', { session: s.id })
  if (rel.cmd) return tmuxNew(nativeName(s.id), rel.dir, rel.cmd)
  await call(host, 'session.reclaim', { session: s.id })
  throw new Error(t('err.noAgentSession'))
}
// Its window's exit. The chat is taken back once that terminal is gone (true); a detach leaves it released, and opening it
// again reattaches. The host's list says, always: -1 is the connection's end, and any other code, the agent's own end, may
// come a second late, the chat open in a new one by then. No list: the code says. still: false once its view is gone, and
// a new view may run by then.
export async function nativeEnded(call: Client['call'], host: string, s: SessionId, code: number, still = () => true) {
  const runs = await call(host, 'host.terms', {}).then(
    (r) => r.sessions.includes(s),
    () => code === -1,
  )
  if (runs || !still()) return false
  await call(host, 'session.reclaim', { session: s })
  return true
}
