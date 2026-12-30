// A client's side of installs (the commands are install-cmd.ts): duckdock's own update on the app's machine, a
// login's, logout's or MCP login's argv on a host, and what a login or logout left.
import { BREW_PATH, type Hidden, quiet } from '../../install-cmd.ts'
import { type AcpId, isAcpId, isForgeCli, toolOn } from '../../protocol.ts'
import type { AgentKind } from '../../protocol.ts'
import { acpLoginArgv, loginArgv, loginAuth, type LoginKind, logoutArgv, mcpLoginArgv } from '../agents/native.ts'
import { loadStatus, peekModels, readModels, readSettings } from '../scope.ts'
import type { Client } from '../types.ts'

// duckdock's own update (SelfUpdate.brew), on the app's machine. The tap fetched first: brew's own auto-update can
// skip a tap it fetched within the day.
export const upgradeCmd = (brew: 'cask' | 'formula', { hidden }: Hidden = {}) =>
  quiet(
    [
      'sh',
      '-c',
      `${BREW_PATH}; brew update --quiet && exec brew upgrade ${brew === 'cask' ? '--cask ' : ''}askrubberduck/tap/duckdock`,
    ],
    hidden,
  )

// A CLI's argv on a host: its path there (host.status) and the agent's home dir (settings.get; a forge's CLI has none). A failed
// read runs the bare name without env.
async function onHost(call: Client['call'], host: string, kind: LoginKind | AcpId) {
  const [st, hs] = await Promise.all([
    loadStatus(call, host).catch(() => null),
    isForgeCli(kind) ? null : readSettings(call, host).catch(() => null),
  ])
  return { s: hs?.host, exe: st ? toolOn(st, kind)?.path : undefined }
}
export async function hostLoginArgv(
  call: Client['call'],
  host: string,
  kind: LoginKind | AcpId,
  device = false,
  target?: string,
) {
  const { s, exe } = await onHost(call, host, kind)
  if (isAcpId(kind)) return acpLoginArgv(kind, s, peekModels(host, kind)?.login, exe)
  return loginArgv(kind, s, exe, device, target)
}
export async function hostLogoutArgv(call: Client['call'], host: string, kind: LoginKind, target?: string) {
  const { s, exe } = await onHost(call, host, kind)
  return logoutArgv(kind, s, exe, target)
}
export async function hostMcpLoginArgv(
  call: Client['call'],
  host: string,
  agent: AgentKind,
  dir: string,
  server: string,
) {
  const { s, exe } = await onHost(call, host, agent)
  return mcpLoginArgv(agent, s, dir, server, exe)
}

// Signed in or not, null when unknown: one provider (target) by its saved credential in a fresh agent.providers, else
// the agent's login in host.status.
async function signedIn(client: Pick<Client, 'call'>, host: string, kind: LoginKind | AcpId, target?: string) {
  if (isAcpId(kind)) {
    const r = await readModels(client.call, host, kind).catch(() => null)
    return r?.login ? false : r && !r.error ? true : null
  }
  if (target && !isForgeCli(kind)) {
    const ps = await client.call(host, 'agent.providers', { agent: kind, refresh: true }).catch(() => null)
    return ps && ps.some((p) => p.id === target && p.saved)
  }
  // refresh: a cached answer predates the login (gh's and opencode's are kept a minute)
  const auth = loginAuth(await client.call(host, 'host.status', { refresh: true }).catch(() => null), kind)
  return auth?.auth === 'ok' ? true : auth?.auth === 'missing' ? false : null
}

// After a login: host.status says whether it took (retried: the CLI may write its credentials late), whatever the exit;
// one provider's (target) needs exit 0 too.
export async function loginDone(
  client: Pick<Client, 'call'>,
  host: string,
  kind: LoginKind | AcpId,
  code: number,
  target?: string,
): Promise<'ok' | 'notYet' | 'fail' | 'lost'> {
  if (code === -1) return 'lost'
  if (target && code !== 0) return 'fail' // a re-login finds the old credential saved: only the exit tells
  for (const ms of [0, 500, 1000, 2000]) {
    await new Promise((r) => setTimeout(r, ms))
    if ((await signedIn(client, host, kind, target)) === true) return 'ok'
  }
  return code === 0 ? 'notYet' : 'fail'
}

// After a logout: done once host.status says signed out (an unknown status is no proof); still: another login or an
// API key in the env keeps it.
export async function logoutDone(
  client: Pick<Client, 'call'>,
  host: string,
  kind: LoginKind,
  code: number,
  target?: string,
): Promise<'ok' | 'still' | 'fail' | 'lost'> {
  if (code === -1) return 'lost'
  for (const ms of [0, 500, 1000]) {
    await new Promise((r) => setTimeout(r, ms))
    if ((await signedIn(client, host, kind, target)) === false) return 'ok'
  }
  return code === 0 ? 'still' : 'fail'
}
