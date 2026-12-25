// Hubs and kit libraries: epochs, join and leave rules, library marks. Free of zod and node imports: the app bundles it.
import type { MachineId } from '../settings-schema.ts'

// A member's hub as it keeps it (HostSettings.hub): its name (none: no hub) and its epoch, the newest a join or a
// leave brought. moveHub (client/hub.ts) gives each move the hosts' greatest epoch + 1.
export type HubEpoch = { name?: string; epoch: number }
// hub.join's rule (hostd and the mock): a greater epoch, or the same one from its hub (or, left in it, from any): an old
// hub's join, its reconnect or restart, takes nothing back. hub.leave's: a greater epoch, or its own hub's.
export const hubJoins = (h: HubEpoch | undefined, p: { hub: string; epoch: number }) =>
  p.epoch > (h?.epoch ?? 0) || (p.epoch === (h?.epoch ?? 0) && (!h?.name || h.name === p.hub))
export const hubLeaves = (h: HubEpoch | undefined, p: { hub: string; epoch: number }) =>
  p.epoch > (h?.epoch ?? 0) || (!!h?.name && h.name === p.hub && p.epoch >= h.epoch)
// The calls only the joined hub makes (hostd and the mock), checked before their rid is looked up: factory.release,
// and factory.enqueue that names a hub. Such a call holds only in the member's epoch, from its hub if it names one.
export const hubPlaced = (m: string, p: object): p is { hub?: string; epoch?: number } =>
  m === 'factory.release' || (m === 'factory.enqueue' && 'hub' in p && p.hub !== undefined)
export const inHubEpoch = (h: HubEpoch | undefined, p: { hub?: string; epoch?: number }) =>
  !!h?.name && (p.hub === undefined || p.hub === h.name) && p.epoch === h.epoch
// The library format this build reads and writes: 4, it holds automations; 3, its groups hold an update rule or its kits name setup items that
// came with 0.14.0 (client/setup-kit.ts itemsNeed); 2, its groups hold folders.
// A library moves only where its content is read (readsLibrary): a new kind of content takes the next number here.
export const LIBRARY_FORMAT = 4
export const AUTOMATIONS_FORMAT = 4
export const ITEMS_FORMAT = 3
export const FOLDERS_FORMAT = 2 // the one that group folders take: it stays as LIBRARY_FORMAT grows
export const AUTO_UPDATE_FORMAT = 3 // the one that a group's update rule takes
export const readsLibrary = (format: number, needs = 1) => needs <= format
// A kit library's id and marks (hostd/library-marks.ts): pending, the host it waits for, or with frozen the one it moves
// to; pendingId, that library's id (none: a source off line, or 'unknown'). move: the move's id; a library that waits
// without one takes no copy. wiped: its vault is erased. wipe: the sources before it still to be erased, each with the
// move it was frozen for. holds: kits, secrets, group folders or automations are kept here.
// id: made once on each hostd, kept through a move, a wipe and a fresh start: the machine's lasting id. format: the
// newest it reads; needs: the format what it holds takes, none: any.
export type LibraryState = {
  id: MachineId
  format: number
  needs?: number
  pending?: string
  pendingId?: string
  frozen?: true
  move?: string
  wiped?: true
  wipe?: { host: string; id: string; move: string }[]
  holds?: true
}
// A hub's public key, as its members' authorized_keys name it.
export const HUB_KEY = /^ssh-ed25519 [A-Za-z0-9+/]+=* duckdock-hub$/
export const HUB_ASK_MS = 30_000 // a member's hub.ask unanswered this long: its put refused, kind hub
