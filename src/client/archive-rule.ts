import type { ArchiveStatus } from '../protocol.ts'
// The archive's rules that serve, the TUI and the app share (node-free: the app bundles it). Defaults: off, to "mac",
// every 15 minutes.
import type { ArchiveSettings } from '../settings-schema.ts'

// A size as both frontends show it.
export const archiveSize = (n: number) =>
  n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : `${(n / (1 << 20)).toFixed(1)} MB`
export const archiveEvery = (s?: ArchiveSettings) => s?.every ?? 15
// A host is archived while the archive is on, unless its own on is false; local (this machine) only by its own on.
export const archivedHost = (s: ArchiveSettings | undefined, host: string) =>
  !!s?.on && (s.hosts?.[host]?.on ?? host !== 'local')
// Where a host's archive runs: to "mac", on this client; to "hub", a hub's member on the hub (its side, where "hub"),
// every other host (the hub itself, one outside it, local) still here. member: the host is a hub's (store.ts hubOf).
export const archiveHere = (s: ArchiveSettings | undefined, where: 'mac' | 'hub', member: boolean) =>
  where === 'hub' ? s?.to === 'hub' : s?.to !== 'hub' || !member
// Stale: connected, archived, and its last good run older than 3 × every.
export const archiveStale = (s: ArchiveSettings | undefined, st: ArchiveStatus | undefined, now = Date.now()) =>
  now - (st?.at ?? 0) > 3 * archiveEvery(s) * 60_000
