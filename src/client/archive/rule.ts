// The archive's rules that serve, the TUI and the app share (node-free: the app bundles it). Defaults: off, to "mac",
// every 15 minutes.
import type { ArchiveStatus, DockSettings, HostSettings } from '../../protocol.ts'
import type { ArchiveSettings } from '../../schema/settings.ts'

// A size in bytes as both frontends show it (here, not in store.ts: look.ts imports this module). byteParts: the
// figure and its unit apart, the app sets the unit in a lighter face.
export const byteParts = (n: number): [string, string] =>
  n >= 2 ** 30 ? [(n / 2 ** 30).toFixed(1), 'GB'] : [(n / 2 ** 20).toFixed(1), 'MB']
export const bytes = (n: number) => byteParts(n).join(' ')
export const archiveEvery = (s?: ArchiveSettings) => s?.every ?? 15
// A host is archived while the archive is on, unless its own on is false: local (this machine) as any other.
export const archivedHost = (s: ArchiveSettings | undefined, host: string) => !!s?.on && (s.hosts?.[host]?.on ?? true)
// Where a host's archive runs: to "mac", on this client; to "hub", a hub's member on the hub (its side, where "hub"),
// every other host (the hub itself, one outside it, local) still here. member: the host is a hub's (store.ts hubOf).
export const archiveHere = (s: ArchiveSettings | undefined, where: 'mac' | 'hub', member: boolean) =>
  where === 'hub' ? s?.to === 'hub' : s?.to !== 'hub' || !member
// Stale: connected, archived, and its last good run older than 3 × every.
export const archiveStale = (s: ArchiveSettings | undefined, st: ArchiveStatus | undefined, now = Date.now()) =>
  now - (st?.at ?? 0) > 3 * archiveEvery(s) * 60_000
// A host's days past which its agent session files the archive holds go: its own, else every host's; undefined: never.
export const archiveClean = (s: ArchiveSettings | undefined, host: string) => {
  const d = s?.hosts?.[host]?.clean ?? s?.clean
  return d === 'off' ? undefined : d
}
// A setting a host may own over every host's (hostd/settings/settings.ts checkpoints, retentionDays, autoUpdate): own, the host has its
// own; value, the one that applies (undefined: the default).
export const ownOr = <K extends 'checkpoints' | 'retentionDays' | 'autoUpdate'>(
  host: HostSettings | undefined,
  app: DockSettings | undefined,
  k: K,
) => ({ own: host?.[k] !== undefined, value: host?.[k] ?? app?.[k] })
