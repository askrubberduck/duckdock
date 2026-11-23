import {
  BREW_PATH,
  type Hidden,
  installCmd,
  type Installable,
  installResult,
  quiet,
  updateCmd,
} from '../install-cmd.ts'
// A client's side of installs (the commands are install-cmd.ts): a terminal run's argv and its result, duckdock's own
// update on the app's machine, and what a login or logout left.
import type { ToolStatus } from '../protocol.ts'
import { homeEnv, loginAuth, type LoginKind } from './native.ts'
import type { Client } from './types.ts'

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

// The install's or update's argv, null where there is no update. floorplan installs into the claude home its chats
// get (homeEnv, as a login), where hostd looks for it.
export async function installArgv(
  client: Pick<Client, 'call'>,
  host: string,
  t: Installable,
  up?: { via?: ToolStatus['via'] },
  how: Hidden = {},
): Promise<string[] | null> {
  if (up) return updateCmd(t, up.via, how)
  if (t !== 'floorplan') return installCmd(t, how)
  const hs = await client.call(host, 'settings.get', {}).catch(() => null)
  return [...homeEnv('claude', hs?.host), ...installCmd(t, how)]
}

// After a terminal run: hostd re-reads its login-shell PATH (refresh), then says whether the tool is there now
// (installResult, as hostd's own runs).
export async function installDone(
  client: Pick<Client, 'call'>,
  host: string,
  tool: Installable,
  code: number,
  update = false,
): Promise<'ok' | 'missing' | 'fail' | 'lost'> {
  if (code === -1) return 'lost'
  const st = await client.call(host, 'host.status', { refresh: true }).catch(() => null)
  const r = installResult(!!st?.tools[tool], code, update)
  return r === 'failed' ? 'fail' : r
}

// Signed in or not, null when unknown: one provider (target) by its saved credential in a fresh agent.providers, else
// the agent's login in host.status.
async function signedIn(client: Pick<Client, 'call'>, host: string, kind: LoginKind, target?: string) {
  if (target && kind !== 'gh') {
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
  kind: LoginKind,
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
