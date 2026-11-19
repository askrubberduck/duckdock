// The archive's rules that serve, the TUI and the app share (node-free: the app bundles it). Defaults: off, to "mac",
// every 15 minutes.
import type { ArchiveSettings } from '../settings-schema.ts'
import type { ArchiveStatus } from './archive-run.ts'

// A size as both frontends show it.
export const archiveSize = (n: number) =>
  n >= 1 << 30 ? `${(n / (1 << 30)).toFixed(1)} GB` : `${(n / (1 << 20)).toFixed(1)} MB`
export const archiveEvery = (s?: ArchiveSettings) => s?.every ?? 15
// A host is archived while the archive is on, unless its own on is false; local (this machine) only by its own on.
export const archivedHost = (s: ArchiveSettings | undefined, host: string) =>
  !!s?.on && (s.hosts?.[host]?.on ?? host !== 'local')
// Stale: connected, archived, and its last good run older than 3 × every.
export const archiveStale = (s: ArchiveSettings | undefined, st: ArchiveStatus | undefined, now = Date.now()) =>
  now - (st?.at ?? 0) > 3 * archiveEvery(s) * 60_000
