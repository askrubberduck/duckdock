// Where a heavy command of a chat runs (hostd/sessions/heavy.ts): what one more command needs, what a host has for it, and
// the choice between this host and the others of the pool, with the reason for each. The host that runs the command counts
// its places itself (hostd/box/host.ts) by the same rule. Free of zod and node imports.

// Of one command, by its runs before: cores on average, memory (bytes) with a margin. No memory: no container has
// measured it yet.
export type PoolNeed = { cores: number; memory?: number }
// What a host has for one more now: past the load that is not the pool's and what its commands may take. total: what its
// human gives. alone: one that nobody has measured runs there now, and nothing beside it. sandbox: it can run
// sandboxes.
export type PoolRoom = {
  cores: number
  memory: number
  total: Required<PoolNeed>
  running: number
  waiting: number
  alone?: true
  sandbox?: true
}
// One that runs now. from: the host of its chat, '' for this one.
export type PoolRun = PoolNeed & { cmd: string; from: string; at: number }
// A command of a chat that waits for a place (Session.poolWait). why: what its own host lacks.
export type PoolWait = { cmd: string; why: PoolWhy }
// Why a host was taken or not. first, slower: it ends in sec. cores, memory, big: need against free, or against all that
// the host has. queue: n wait there already. alone: a command without a measure runs, or is to run, with nothing beside
// it. new: no run yet, so it begins at home. writes: it changes the workspace's files.
export type PoolWhy =
  | { k: 'first' | 'slower'; sec: number }
  | { k: 'cores' | 'memory' | 'big'; need: number; free: number }
  | { k: 'queue'; n: number }
  | { k: 'place' | 'alone' | 'new' | 'unready' | 'away' | 'fails' | 'writes' | 'rule' | 'build' }

const LESS = 0.8 // another host takes it from a free one here only for a clear gain
const GAIN_MS = 10_000

// Why the command has no place there now; null: it has. home: its own host, where it needs no container and is measured
// beside others too.
export function noPlace(r: PoolRoom, need: PoolNeed | undefined, home = false): PoolWhy | null {
  const memory = need?.memory
  if (memory !== undefined && memory > r.total.memory) return { k: 'big', need: memory, free: r.total.memory }
  if (r.alone) return { k: 'alone' }
  if (memory === undefined && !home) return r.running ? { k: 'alone' } : null
  if (memory !== undefined && memory > r.memory) return { k: 'memory', need: memory, free: r.memory }
  // One always goes, or a load that is not the pool's would hold it for ever.
  const cores = need?.cores ?? Math.max(1, r.total.cores / 2)
  return r.running && cores > r.cores ? { k: 'cores', need: cores, free: Math.max(0, r.cores) } : null
}

// What the choice says of a command (pool.explain). heavy: false: it never leaves its chat's host and takes no place. host:
// '' for this one. chosen: it goes there; none is: it waits.
export type PoolPlan = {
  cmd: string
  heavy: boolean
  need?: PoolNeed
  hosts: { host: string; chosen: boolean; why: PoolWhy }[]
}
// A host for the choice. id: '' for the chat's own. room: null: it gave no answer; none: not asked. ms: when the command
// would end there, as far as is known. off: it cannot take this one at all.
export type PoolSpot = { id: string; room?: PoolRoom | null; ms: number | null; off?: PoolWhy }
// now: where to run it, the best first, the chat's own host as the last. queue: where to wait for the first place, if
// none of now takes it. after: how long (ms) it waits at home alone before it waits at that host too: what it would lose
// there. most: how long it can wait at home at all. fresh: nobody knows yet whether it changes files.
export function choosePlace(
  need: PoolNeed | undefined,
  home: PoolSpot & { room: PoolRoom },
  others: PoolSpot[],
  most: number,
  fresh = false,
) {
  const why: Record<string, PoolWhy> = {},
    after: Record<string, number> = {}
  const sec = (x: PoolSpot) => Math.round((x.ms ?? 0) / 1000)
  const full = home.room.waiting ? ({ k: 'queue', n: home.room.waiting } as const) : noPlace(home.room, need, true)
  const quicker = (x: PoolSpot) =>
    home.ms !== null && x.ms !== null && x.ms < home.ms * LESS && home.ms - x.ms > GAIN_MS
  const free: PoolSpot[] = [],
    queue: string[] = []
  for (const x of others) {
    const loses = full && home.ms !== null && x.ms !== null ? Math.max(0, x.ms - home.ms) : 0
    if (x.off) why[x.id] = x.off
    else if (!full && fresh) why[x.id] = { k: 'new' }
    else if (full ? loses >= most : !quicker(x)) why[x.id] = { k: 'slower', sec: sec(x) }
    else if (x.room === null) why[x.id] = { k: 'away' }
    else {
      const no = x.room && (x.room.waiting ? ({ k: 'queue', n: x.room.waiting } as const) : noPlace(x.room, need))
      if (no) why[x.id] = no
      else if (loses) why[x.id] = { k: 'slower', sec: sec(x) }
      else free.push(x)
      if (no ? no.k === 'big' : !loses) continue
      queue.push(x.id)
      if (loses) after[x.id] = loses
    }
  }
  free.sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity))
  for (const [i, x] of free.entries())
    why[x.id] = x.ms === null ? { k: 'place' } : { k: i ? 'slower' : 'first', sec: sec(x) }
  why[''] =
    full
    ?? (free.length
      ? { k: 'slower', sec: sec(home) }
      : home.ms === null
        ? { k: 'new' }
        : { k: 'first', sec: sec(home) })
  const now = [...free.map((x) => x.id), ...(full ? [] : [''])]
  return { now, queue: [...queue, ''], after, why }
}
