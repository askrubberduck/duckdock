// The journal of the heavy programs of chats in the pool (sessions/heavy.ts), and what it says of the next run: whether
// another host does what this one does, and which ends first.
import type { Database } from 'bun:sqlite'

import { Duration } from '../../lib/time.ts'
import type { MachineId, PoolNeed, PoolSpot, ProjectId, SessionId } from '../../protocol.ts'
import { table } from '../schema.ts'
import type { HeavyClass } from './class.ts'

const KEEP = 30 * Duration.Day
const HOME_ONLY = 7 * Duration.Day // how long a program that fails there alone stays here
const LAST = 5 // runs that a forecast reads
const SLOWER = 2 // what another host's first run is taken to need, against a free one here
const START_MS = 5000
const MIN_CORES = 0.5
const MARGIN = 1.5 // over the most memory that the last runs took: its container gets no more (box/host.ts sizeOf)

// host: the machine it ran on, '' here. crowd: how busy that was as it began: 1 up to a load of one for each core.
// beside: how many others of the project ran here as it began: they may share a lock of the project's own. changed: whether the workspace's files changed meanwhile; null: not looked at. cores: used on average; memory: its
// peak in bytes; null: not known. Here a program has no cgroup of its own, so nothing tells its memory.
export type Row = {
  host: string
  session: string
  ms: number
  code: number
  crowd: number
  beside: number
  changed: 0 | 1 | null
  cores: number | null
  memory: number | null
  at: number
}

const median = (l: number[]) => l.toSorted((a, b) => a - b)[l.length >> 1]!
const runsOf = (rows: Row[], host: string) => rows.filter((r) => r.host === host)
// Whether the workspace's files change with it here, by the last run that looked; null: none did.
export const changesOf = (rows: Row[]) => runsOf(rows, '').find((r) => r.changed !== null)?.changed ?? null
// Whether the program fails there alone. A host that has passed it may fail once by chance. rows are newest first.
function failsThere(rows: Row[], host: string, now: number) {
  let once = runsOf(rows, host).some((r) => r.code === 0)
  for (const [i, r] of rows.entries()) {
    if (r.host !== host) continue
    if (r.code === 0) return false
    // a failure there is tried here at once by the same chat, unless it fails here as is
    const next = rows.slice(0, i).findLast((x) => x.session === r.session)
    if (next?.host !== '') continue
    if (next.code !== 0 || now - r.at >= HOME_ONLY) return false
    if (!once) return true
    once = false
  }
  return false
}
// Whether it fails here for the chat as it is, so that a failure elsewhere is no news: no pass came after the chat's
// last run here.
export const failsHere = (rows: Row[], session: string) => {
  const last = rows.find((r) => r.session === session && (r.host === '' || r.code === 0))
  return last?.host === '' && last.code !== 0
}
// What one more run needs, by the last ones wherever they ran; none: not one was measured. rule: what the project says,
// and the most of the two holds: a repo's file cannot make a big one look small.
export function needOf(rows: Row[], rule?: { memory?: number; cores?: number }): PoolNeed | undefined {
  const last = (k: 'cores' | 'memory') => rows.flatMap((r) => r[k] ?? []).slice(0, LAST)
  const cores = last('cores'),
    memory = last('memory')
  // With no measure the word alone is not taken: the first one has a host to itself.
  const most = memory.length ? Math.round(Math.max((rule?.memory ?? 0) * 2 ** 30, Math.max(...memory) * MARGIN)) : 0
  const need = {
    cores: Math.max(rule?.cores ?? 0, cores.length ? Math.max(MIN_CORES, Math.round(median(cores) * 10) / 10) : 0),
    memory: most || undefined,
  }
  if (need.memory === undefined) return need.cores ? { cores: need.cores } : undefined
  return { cores: need.cores || 1, memory: need.memory }
}
// The hosts for the choice (protocol/pool.ts). rows: this program's in this project, newest first. hosts: the pool's
// others. crowd: how busy this one is now; beside: how many of the project run here. fresh: no run here told whether the
// files change.
export function spotsOf<H extends { machine: string }>(
  rows: Row[],
  hosts: H[],
  crowd: number,
  beside: number,
  now: number,
) {
  const here = runsOf(rows, ''),
    one = (r: Row) => r.ms / r.crowd,
    alone = here.filter((r) => !r.beside).slice(0, LAST),
    among = here.filter((r) => r.beside).slice(0, LAST),
    free = alone.length
      ? median(alone.map(one))
      : among.length
        ? median(among.map((r) => one(r) / (r.beside + 1)))
        : null,
    // what each one beside adds, past the load that crowd tells
    each = free === null || !among.length ? 0 : Math.max(0, median(among.map((r) => (one(r) - free) / r.beside))),
    changes = changesOf(rows)
  const others = hosts.map((h): PoolSpot => {
    const there = runsOf(rows, h.machine).slice(0, LAST)
    const ms = there.length ? median(there.map((r) => r.ms)) : free === null ? null : free * SLOWER + START_MS
    const off = changes ? 'writes' : failsThere(rows, h.machine, now) ? 'fails' : undefined
    return { id: h.machine, ms, ...(off && { off: { k: off } }) }
  })
  return { ms: free === null ? null : (free + each * beside) * crowd, others, fresh: changes === null }
}

// waited: ms from the command's start to this run's, null in a row from before the column. No screen shows it and no choice
// reads it: the human compares waited + ms of the hosts to see what the pool gains.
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
      memory INTEGER,
      beside INTEGER NOT NULL DEFAULT 0,
      waited INTEGER
    )`,
  )
  db.run('CREATE INDEX IF NOT EXISTS heavy_runs_cmd ON heavy_runs(project, cmd, id)')
}

export type HeavyRun = Pick<Row, 'ms' | 'code' | 'crowd' | 'beside' | 'cores' | 'memory'> & {
  project: ProjectId
  session: SessionId
  cmd: string
  cls: HeavyClass
  host: MachineId | ''
  changed: boolean | null
  waited: number
}
export function heavyLog(db: Database) {
  return {
    // Newest first.
    rows: (p: ProjectId, cmd: string) =>
      db
        .query<Row, [string, string]>(
          'SELECT host, session, ms, code, crowd, beside, changed, cores, memory, at FROM heavy_runs WHERE project = ? AND cmd = ? ORDER BY id DESC LIMIT 60',
        )
        .all(p, cmd),
    // Those with one since then, the last first.
    projects: (since: number) =>
      db
        .query<{ project: ProjectId }, [number]>(
          'SELECT project FROM heavy_runs WHERE at > ? GROUP BY project ORDER BY MAX(id) DESC',
        )
        .all(since)
        .map((x) => x.project),
    put(r: HeavyRun) {
      const now = Date.now(),
        changed = r.changed === null ? null : Number(r.changed)
      db.run('DELETE FROM heavy_runs WHERE at < ?', [now - KEEP])
      db.run(
        'INSERT INTO heavy_runs (project, session, cmd, class, host, at, ms, code, crowd, changed, cores, memory, beside, waited) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          ...[r.project, r.session, r.cmd, r.cls, r.host, now, Math.round(r.ms), r.code, r.crowd, changed],
          ...[r.cores, r.memory, r.beside, Math.round(r.waited)],
        ],
      )
    },
  }
}
