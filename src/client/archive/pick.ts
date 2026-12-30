// Restore to…, as the app and the TUI pick and confirm it: the other connected hosts, one of another home than the
// archive's refused (its paths would not resolve there); once restored, from's pins move to to and from leaves.
import { t } from '../../i18n/index.ts'
import type { Workspace } from '../../protocol.ts'
import { refuseHub } from '../kits/look.ts'
import { notify } from '../notices.ts'
import { key, state, type Key } from '../store.ts'
import type { HostState } from '../types.ts'

type Host = Pick<HostState, 'name' | 'connected' | 'home' | 'sessions' | 'projects'>
export type RestoreTarget = { name: string; ok: boolean; why: string; ask: string }

export const restoreTargets = (hosts: Host[], from: string, home: string | undefined): RestoreTarget[] =>
  hosts
    .filter((h) => h.connected && h.name !== from)
    .map((h) => ({
      name: h.name,
      ok: !!home && h.home === home,
      why: t('archive.restoreHome', { host: h.name, home: h.home ?? '?' }),
      ask: [
        t('archive.restoreAsk', { from, to: h.name }),
        ...(h.sessions.length || h.projects.length
          ? [t('archive.restoreLoses', { to: h.name, chats: h.sessions.length, projects: h.projects.length })]
          : []),
      ].join(' '),
    }))

export async function restoreHost(
  from: string,
  to: string,
  o: {
    restore: (from: string, to: string) => Promise<unknown>
    workspaces: (host: string) => Promise<Pick<Workspace, 'id'>[]> // the host's workspace.list
    rekey: (from: Key, to: Key) => unknown
    removeHost: (host: string) => Promise<unknown>
  },
) {
  refuseHub(state.hosts, from) // before anything is replaced: the removal at the end would be refused
  await o.restore(from, to)
  // to's workspaces now are from's (its state.db), asked of to itself: a from this client never saw connected (a host
  // already lost when the app started) knows none, and this client's list of to may predate the restore (via the hub).
  const known = state.hosts.find((x) => x.name === from)?.workspaces ?? []
  for (const id of new Set([...known, ...(await o.workspaces(to))].map((w) => w.id)))
    o.rekey(key(from, id), key(to, id))
  await o.removeHost(from)
  notify(t('archive.restored', { from, to }))
}
