import { AGENT_TRAITS } from '../agents.ts'
import { t } from '../i18n/index.ts'
import {
  AGENTS,
  type AgentKind,
  type HostSettings,
  type HostStatus,
  type Session,
  type SessionId,
} from '../protocol.ts'
import { tmuxHas, tmuxNew } from '../tmux.ts'
import type { Client } from './types.ts'

// argv run with its executable's dir first in PATH when that is a path: a terminal over `ssh host cmd` has no login
// shell's PATH, and an agent installed as a node script (nvm, bun) finds its node next to it.
export const withDir = (argv: string[]): string[] =>
  argv[0]!.includes('/') ? ['sh', '-c', 'PATH="${1%/*}:$PATH" exec "$@"', 'sh', ...argv] : argv

// exe: host.status's path for the agent (its settings path, else hostd's PATH lookup); the bare name when unknown.
// A remote login's browser runs here but goes through the host (hostlogin.ts); device: a device code instead
// (remote hosts offer it), its page opens wherever the user likes.
// gh asks itself whether git should use the login (its credential helper); the user's answer stands.
const LOGIN_ARGS: Record<LoginKind, string[]> = {
  // opencode: --standalone, or it starts its background server and leaves it running on the host.
  // antigravity: no login command; agy's own TUI signs in on its first start.
  claude: ['auth', 'login'],
  codex: ['login'],
  opencode: ['auth', 'login', '--standalone'],
  antigravity: [],
  grok: ['login'],
  gh: ['auth', 'login', '--web', '--git-protocol', 'https', '--hostname', 'github.com'],
}
// target: one of the agent's providers (opencode's integration id), its own sign-in.
export const loginCmd = (
  a: LoginKind,
  exe: string = a === 'gh' ? a : AGENT_TRAITS[a].exe,
  device = false,
  target?: string,
) => [
  exe,
  ...LOGIN_ARGS[a],
  ...(device && a !== 'gh' && AGENT_TRAITS[a].deviceLogin ? ['--device-auth'] : []),
  ...(target ? [target] : []),
]
// loginCmd with the agent's home-dir override from the host's settings (settings.get), as its chats get it
// (hostd server.ts): the login lands where they look. Never a ${secret:…} one.
export function loginArgv(
  a: LoginKind,
  s: HostSettings | null | undefined,
  exe?: string,
  device = false,
  target?: string,
): string[] {
  return [...(a === 'gh' ? [] : homeEnv(a, s)), ...loginCmd(a, exe, device, target)]
}
// Its CLI's logout, in the same home dir. opencode and gh pick the account in the terminal; antigravity has none.
const LOGOUT_ARGS: Record<LoginKind, string[] | null> = {
  claude: ['auth', 'logout'],
  codex: ['logout'],
  opencode: ['auth', 'logout', '--standalone'],
  antigravity: null,
  grok: ['logout'],
  gh: ['auth', 'logout', '--hostname', 'github.com'],
}
export const logoutCmd = (a: LoginKind, exe: string = a === 'gh' ? a : AGENT_TRAITS[a].exe, target?: string) => [
  exe,
  ...LOGOUT_ARGS[a]!,
  ...(target ? [target] : []),
]
export function logoutArgv(a: LoginKind, s: HostSettings | null | undefined, exe?: string, target?: string): string[] {
  return [...(a === 'gh' ? [] : homeEnv(a, s)), ...logoutCmd(a, exe, target)]
}
export const canLogout = (a: LoginKind) => !!LOGOUT_ARGS[a]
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
// `env VAR=home`, the agent's home-dir override from the host's settings, or nothing.
function homeEnv(a: AgentKind, s: HostSettings | null | undefined): string[] {
  const v = AGENT_TRAITS[a].homeEnv,
    home = { ...s?.env, ...s?.agents?.[a]?.env }[v]
  return home && !home.includes('${secret:') ? ['env', `${v}=${home}`] : []
}

// What can be logged in on a host: the agents, and gh (GitHub: git over HTTPS, PRs).
export type LoginKind = AgentKind | 'gh'
export const LOGINS: LoginKind[] = [...AGENTS, 'gh']
export const loginName = (k: LoginKind) => (k === 'gh' ? 'GitHub' : k)
export const loginAuth = (st: HostStatus | null | undefined, k: LoginKind) => (k === 'gh' ? st?.gh : st?.agents[k])

// The agent's own TUI resuming a released session; runs in the session's dir. exe: session.release's, which knows
// the host's settings path; the bare name (a PATH lookup) from an older hostd.
export const nativeCmd = (agent: AgentKind, id: string, exe: string = AGENT_TRAITS[agent].exe): string[] =>
  withDir(
    {
      claude: [exe, '--resume', id],
      codex: [exe, 'resume', '--no-daemon', id],
      opencode: [exe, '--standalone', '--session', id],
      antigravity: [exe, '--conversation', id],
      grok: [exe, '--resume', id],
    }[agent],
  )

const nativeName = (s: SessionId) => `dd-${s}-native`
// Releases the chat: the argv of its agent's TUI, in a terminal of its own.
export async function nativeArgv(call: Client['call'], host: string, s: Session) {
  const rel = await call(host, 'session.release', { session: s.id })
  if (rel.agentSessionId) return tmuxNew(nativeName(s.id), rel.dir, nativeCmd(s.agent, rel.agentSessionId, rel.exe))
  await call(host, 'session.reclaim', { session: s.id })
  throw new Error(t('err.noAgentSession'))
}
// Its window's exit. The chat is taken back once that terminal is gone (true); a detach leaves it released, and opening it
// again reattaches. run asks tmux, always: -1 is the connection's end, and any other code, the agent's own end, may come a
// second late, the chat open in a new one by then.
export async function nativeEnded(
  call: Client['call'],
  host: string,
  s: SessionId,
  code: number,
  run: (argv: string[]) => Promise<number>,
) {
  const has = await run(tmuxHas(nativeName(s))).catch((e) => {
    if (code === -1) throw e
  })
  if (code === -1 ? has !== 1 : has === 0) return false
  await call(host, 'session.reclaim', { session: s })
  return true
}
