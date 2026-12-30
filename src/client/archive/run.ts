// The archive's runs on this client (dock.json archive, to "mac"): each connected host pulled (src/archive.ts) into
// <root>/<host> on connect, every `every` minutes, a minute after a chat's turn ends, and on now(). One run a host at
// a time, across processes too (a lock in its dir: serve and a TUI may both run). Status is the dir's archive.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { pullHost } from '../../archive.ts'
import { validAlias } from '../../lib/sshconfig.ts'
import { Duration } from '../../lib/time.ts'
import { withLock } from '../../node/flock.ts'
import { type ArchiveStatus, midTurn } from '../../protocol.ts'
import type { ArchiveSettings, DockSettings } from '../../schema/settings.ts'
import { hubOf } from '../store.ts'
import type { Client } from '../types.ts'
import { archiveRestore } from './restore.ts'
import { archiveClean, archiveEvery, archivedHost, archiveHere } from './rule.ts'

const AFTER_TURN_MS = Duration.Minute
const TICK_MS = 15_000
const BUSY = 'archive: another run holds this host'

export const archiveRoot = (s?: ArchiveSettings) =>
  s?.dir
  ?? (process.env.DUCKDOCK_MOCK
    ? join(tmpdir(), 'duckdock-mock', 'archive')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library/Application Support/duckdock/archive')
      : join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'duckdock/archive'))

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
  every: (ms: number, f: () => unknown) => () => void // the root's lifetime's, or a bare timer; returns its cancel
  changed: () => void // a status changed: status() again
  where?: 'mac' | 'hub' // this client's side (archiveHere): a hub's hostd says hub
  only?: (host: string) => boolean // a host this runner may pull at all (the hub: not a member it is letting go)
  root?: string // the host dirs' root (the hub's <home>/archive); else archiveRoot
}) {
  const where = o.where ?? 'mac'
  const here = (s: ArchiveSettings | undefined, host: string) =>
    !!s
    && archivedHost(s, host)
    && (o.only?.(host) ?? true)
    && archiveHere(s, where, where === 'hub' || !!hubOf(host, o.client.hosts()))
  const running = new Map<string, Promise<void>>() // the run under way, by host
  let stopped = false // a run that outlives stop() (its client gone) says nothing of its failure
  const tried = new Map<string, number>() // by this process: a connect runs once, at once
  const turnEnd = new Map<string, number>() // a host's latest turn end not pulled since
  const busy = new Map<string, Set<string>>() // a host's chats mid-turn at the last look
  const settings = () => o.dock()?.archive
  const root = () => o.root ?? archiveRoot(settings())
  const dir = (host: string) => join(root(), host)

  // A run of host, or the one under way; refused while the archive is not on this client for it.
  function run(host: string): Promise<void> {
    const s = settings()
    if (!s || !here(s, host)) return Promise.reject(new Error(`${host} is not archived here`))
    const p = running.get(host) ?? pull(host, s)
    running.set(host, p)
    return p
  }
  async function pull(host: string, s: ArchiveSettings) {
    tried.set(host, Date.now())
    turnEnd.delete(host)
    o.changed()
    const d = dir(host)
    try {
      await withLock(join(d, '.lock'), 0, BUSY, () =>
        pullHost((m, p) => o.client.call(host, m, p), d, s.hosts?.[host]?.paths, archiveClean(s, host)),
      )
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e)
      if (msg === BUSY) tried.delete(host) // another holds it: tried again at the next tick, not a whole every later
      try {
        if (msg !== BUSY && !stopped)
          writeFileSync(
            join(d, 'archive.json'),
            JSON.stringify({ ...readStatus(d), tried: tried.get(host), error: msg }, null, 2) + '\n',
          )
      } catch {} // the dir cannot be written: nowhere to say so but the next status read's absence
    } finally {
      running.delete(host)
      o.changed()
    }
  }

  let known = settings() // dock.json as the last tick read it: a chat's change reads no disk
  function runDue() {
    const s = known
    if (!s?.on) return
    const now = Date.now()
    for (const h of o.client.hosts()) {
      if (!h.connected || !here(s, h.name)) continue
      const last = tried.get(h.name)
      const end = turnEnd.get(h.name)
      if (
        last === undefined
        || now - last >= archiveEvery(s) * Duration.Minute
        // a turn's end, but not sooner than every / 3 after the last run: busy chats would pull every minute
        || (end !== undefined && now - end >= AFTER_TURN_MS && now - last >= (archiveEvery(s) * Duration.Minute) / 3)
      )
        void run(h.name).catch(() => {}) // its failure is in its archive.json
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
    runDue()
  })
  const untick = o.every(TICK_MS, () => ((known = settings()), runDue()))

  return {
    stop: () => ((stopped = true), off(), untick()),
    // Runs host now (archive on, the host archived), or joins the run under way.
    now: (host: string) => run(host),
    // from's archive onto to (archive/restore.ts): from here, or through the hub that keeps it. Answered once to's hostd
    // took it and restarts.
    restore(from: string, to: string): Promise<unknown> {
      const s = settings(),
        hub = hubOf(from, o.client.hosts())
      if (!validAlias(from)) return Promise.reject(new Error(`invalid host alias ${JSON.stringify(from)}`))
      // The rule the runs follow (archiveHere): a host not archived here has its archive on its hub.
      if (where === 'mac' && !archiveHere(s, 'mac', !!hub)) {
        // A copy here predates it.
        if (!hub) return Promise.reject(new Error(`${from}: its archive is on the hub, which does not list it now`))
        return o.client.call(hub, 'archive.restoreTo', { from, to })
      }
      return archiveRestore(dir(from), (m, p) => o.client.call(to, m, p))
    },
    // Each host's status, and the root its dirs are in.
    status(): { hosts: Record<string, ArchiveStatus>; root: string } {
      const hosts = Object.fromEntries(
        o.client
          .hosts()
          .map((h) => [h.name, { ...readStatus(dir(h.name)), ...(running.has(h.name) && { running: true }) }]),
      )
      return { hosts, root: root() }
    },
  }
}
export type ArchiveRunner = ReturnType<typeof archiveRunner>
