// The journal of the heavy programs of chats in the pool (sessions-heavy.ts), and what it says of the next run: whether
// another host does what this one does, and which ends first.
import type { Database } from 'bun:sqlite'

import type { MachineId, ProjectId, SessionId } from '../protocol.ts'
import type { HeavyClass } from './heavy-class.ts'
import { table } from './schema.ts'

const DAY = 24 * 3_600_000
const KEEP = 30 * DAY
const HOME_ONLY = 7 * DAY // how long a program that fails there alone stays here
const LAST = 5 // runs that a forecast reads
const SLOWER = 2 // what another host's first run is taken to need, against a free one here
const START_MS = 5000
const LESS = 0.8 // it goes there only for a clear gain
const GAIN_MS = 10_000

// host: the machine it ran on, '' here. crowd: how busy that was as it began: 1 up to a load of one for each core.
// changed: whether the workspace's files changed meanwhile; null: not looked at. cores: used on average; memory: its
// peak in bytes; null: not known. Here a program has no cgroup of its own, so nothing tells its memory.
export type Row = {
  host: string
  session: string
  ms: number
  code: number
  crowd: number
  changed: 0 | 1 | null
  cores: number | null
  memory: number | null
  at: number
}

const median = (l: number[]) => l.toSorted((a, b) => a - b)[l.length >> 1]!
const runsOf = (rows: Row[], host: string) => rows.filter((r) => r.host === host)
// Whether the workspace's files change with it here, by the last run that looked; null: none did.
export const changesOf = (rows: Row[]) => runsOf(rows, '').find((r) => r.changed !== null)?.changed ?? null
// Whether the program fails there alone. rows are newest first.
function failsThere(rows: Row[], host: string, now: number) {
  for (const [i, r] of rows.entries()) {
    if (r.host !== host) continue
    if (r.code === 0) return false
    // a failure there is tried here at once by the same chat, unless it fails here as is
    const next = rows.slice(0, i).findLast((x) => x.session === r.session)
    if (next?.host === '') return next.code === 0 && now - r.at < HOME_ONLY
  }
  return false
}
// Whether it fails here for the chat as it is, so that a failure elsewhere is no news: no pass came after the chat's
// last run here.
export const failsHere = (rows: Row[], session: string) => {
  const last = rows.find((r) => r.session === session && (r.host === '' || r.code === 0))
  return last?.host === '' && last.code !== 0
}
// The hosts to run it on instead of here, the best first. rows: this program's in this project, newest first.
export function better<H extends { machine: string }>(rows: Row[], hosts: H[], crowd: number, now: number): H[] {
  const here = runsOf(rows, '').slice(0, LAST)
  if (!here.length || changesOf(rows) !== 0) return []
  const free = median(here.map((r) => r.ms / r.crowd)),
    at = free * crowd
  return hosts
    .filter((h) => !failsThere(rows, h.machine, now))
    .map((h) => {
      const there = runsOf(rows, h.machine).slice(0, LAST)
      return { h, ms: there.length ? median(there.map((r) => r.ms)) : free * SLOWER + START_MS }
    })
    .filter(({ ms }) => ms < at * LESS && at - ms > GAIN_MS)
    .sort((a, b) => a.ms - b.ms)
    .map(({ h }) => h)
}

export function heavyTables(db: Database) {
  table(
    db,
    `CREATE TABLE IF NOT EXISTS heavy_runs (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      session TEXT NOT NULL,
      cmd TEXT NOT NULL,
      class TEXT NOT NULL,
      host TEXT NOT NULL,
      at INTEGER NOT NULL,
      ms INTEGER NOT NULL,
      code INTEGER NOT NULL,
      crowd REAL NOT NULL,
      changed INTEGER,
      cores REAL,
      memory INTEGER
    )`,
  )
  db.run('CREATE INDEX IF NOT EXISTS heavy_runs_cmd ON heavy_runs(project, cmd, id)')
}

export type HeavyRun = Pick<Row, 'ms' | 'code' | 'crowd' | 'cores' | 'memory'> & {
  project: ProjectId
  session: SessionId
  cmd: string
  cls: HeavyClass
  host: MachineId | ''
  changed: boolean | null
}
export function heavyLog(db: Database) {
  return {
    // Newest first.
    rows: (p: ProjectId, cmd: string) =>
      db
        .query<Row, [string, string]>(
          'SELECT host, session, ms, code, crowd, changed, cores, memory, at FROM heavy_runs WHERE project = ? AND cmd = ? ORDER BY id DESC LIMIT 60',
        )
        .all(p, cmd),
    put(r: HeavyRun) {
      const now = Date.now(),
        changed = r.changed === null ? null : Number(r.changed)
      db.run('DELETE FROM heavy_runs WHERE at < ?', [now - KEEP])
      db.run(
        'INSERT INTO heavy_runs (project, session, cmd, class, host, at, ms, code, crowd, changed, cores, memory) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          ...[r.project, r.session, r.cmd, r.cls, r.host, now, Math.round(r.ms), r.code, r.crowd, changed],
          ...[r.cores, r.memory],
        ],
      )
    },
  }
}
