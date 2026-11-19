// The archive's runs on this client (dock.json archive, to "mac"): each connected host pulled (src/archive.ts) into
// <root>/<host> on connect, every `every` minutes, a minute after a chat's turn ends, and on now(). One run a host at
// a time, across processes too (a lock in its dir: serve and a TUI may both run). Status is the dir's archive.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { type ArchiveMeta, pullHost } from '../archive.ts'
import { withLock } from '../hostd/flock.ts'
import { midTurn } from '../protocol.ts'
import type { ArchiveSettings, DockSettings } from '../settings-schema.ts'
import type { Client } from './types.ts'

// tried: the last run's start; error: its failure, cleared by the next good one. running: one under way here.
export type ArchiveStatus = Partial<ArchiveMeta> & { tried?: number; error?: string; running?: boolean }

const AFTER_TURN_MS = 60_000
const TICK_MS = 15_000
const BUSY = 'archive: another run holds this host'

export const archiveRoot = (s?: ArchiveSettings) =>
  s?.dir
  ?? (process.env.DUCKDOCK_MOCK
    ? join(tmpdir(), 'duckdock-mock', 'archive')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library/Application Support/duckdock/archive')
      : join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'duckdock/archive'))
// A host is archived while the archive is on, unless its own on is false; local (this machine) only by its own on.
export const archivedHost = (s: ArchiveSettings | undefined, host: string) =>
  !!s?.on && (s.hosts?.[host]?.on ?? host !== 'local')
// Stale: connected, archived, and its last good run older than 3 × every.
export const archiveStale = (s: ArchiveSettings | undefined, st: ArchiveStatus | undefined, now = Date.now()) =>
  now - (st?.at ?? 0) > 3 * (s?.every ?? 15) * 60_000

function readStatus(dir: string): ArchiveStatus | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, 'archive.json'), 'utf8')) as ArchiveStatus
  } catch {
    return undefined
  }
}

export function archiveRunner(o: {
  client: Client
  dock: () => DockSettings | undefined
  every: (ms: number, f: () => unknown) => unknown // the root's lifetime's, or a bare timer
  changed: () => void // a status changed: status() again
}) {
  const running = new Set<string>()
  const tried = new Map<string, number>() // by this process: a connect runs once, at once
  const turnEnd = new Map<string, number>() // a host's latest turn end not pulled since
  const busy = new Map<string, Set<string>>() // a host's chats mid-turn at the last look
  const settings = () => o.dock()?.archive
  const dir = (host: string) => join(archiveRoot(settings()), host)

  async function run(host: string) {
    const s = settings()
    if (running.has(host) || !s || !archivedHost(s, host)) return
    running.add(host)
    tried.set(host, Date.now())
    turnEnd.delete(host)
    o.changed()
    const d = dir(host)
    try {
      await withLock(join(d, '.lock'), 0, BUSY, () =>
        pullHost((m, p) => o.client.call(host, m, p), d, s.hosts?.[host]?.paths),
      )
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e)
      if (msg !== BUSY)
        writeFileSync(
          join(d, 'archive.json'),
          JSON.stringify({ ...readStatus(d), tried: tried.get(host), error: msg }, null, 2) + '\n',
        )
    } finally {
      running.delete(host)
      o.changed()
    }
  }

  function tick() {
    const s = settings()
    if (!s?.on || (s.to ?? 'mac') !== 'mac') return
    const now = Date.now()
    for (const h of o.client.hosts()) {
      if (!h.connected) continue
      const last = tried.get(h.name)
      const end = turnEnd.get(h.name)
      if (
        last === undefined
        || now - last >= (s.every ?? 15) * 60_000
        || (end !== undefined && now - end >= AFTER_TURN_MS)
      )
        void run(h.name)
    }
  }

  const off = o.client.on((u) => {
    if (u.type !== 'hosts') return
    for (const h of o.client.hosts()) {
      if (!h.connected) tried.delete(h.name) // its next connect runs at once
      const now = new Set(h.sessions.filter((x) => midTurn(x.status)).map((x) => x.id as string))
      if ([...(busy.get(h.name) ?? [])].some((id) => !now.has(id))) turnEnd.set(h.name, Date.now())
      busy.set(h.name, now)
    }
    tick()
  })
  o.every(TICK_MS, tick)

  return {
    stop: off,
    // Runs host now (archive on, the host archived), joined by a run under way.
    now: (host: string) => run(host),
    status(): Record<string, ArchiveStatus> {
      return Object.fromEntries(
        o.client
          .hosts()
          .map((h) => [h.name, { ...readStatus(dir(h.name)), ...(running.has(h.name) && { running: true }) }]),
      )
    },
  }
}
export type ArchiveRunner = ReturnType<typeof archiveRunner>
