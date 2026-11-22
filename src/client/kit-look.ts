// A kit on a host as the app and the TUI show it (Settings › Kits, the TUI's kits): one word from the library's kit,
// the host and its kit.status. Free of node and zod: the app bundles it.
import { type HostKit, kitOn, type LibraryKit } from '../protocol.ts'
import type { HostState } from './types.ts'

// The kits' source: the library's host.
export const KIT_SOURCE = 'local'

// none: not on this host; off: the host is not connected; hub: its hub places it; approve: a version that runs
// programs waits for the human; pending: not placed yet; conflicts: n paths left as they were; secrets: n names it
// lacks; ok: placed.
export type KitHostLook =
  | { k: 'none' | 'off' | 'hub' | 'approve' | 'pending' | 'ok' }
  | { k: 'conflicts' | 'secrets'; n: number }

export function kitHostLook(k: LibraryKit, h: HostState, have: HostKit | undefined): KitHostLook {
  const on = kitOn(k.hosts, h.name)
  if (!on && !have) return { k: 'none' }
  if (!h.connected) return { k: 'off' }
  if (h.member?.name) return { k: 'hub' }
  if (on && (!have || have.version !== k.version)) return k.exec && !k.missing ? { k: 'approve' } : { k: 'pending' }
  if (have?.conflicts.length) return { k: 'conflicts', n: have.conflicts.length }
  if (have?.missingSecrets.length) return { k: 'secrets', n: have.missingSecrets.length }
  return { k: 'ok' }
}
// What waits for the human: a conflict, a missing secret, a version to approve (the nav's count).
export const kitNeeds = (l: KitHostLook) => l.k === 'conflicts' || l.k === 'secrets' || l.k === 'approve'
