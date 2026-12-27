// The center of the folder sync: the hub, or the human's Mac without a hub. It keeps each group folder equal between
// itself and each other machine that takes part, one pair of the engine (folder-engine.ts) for each. It knows machines
// and pairs, not how the engine works or how a machine is reached.
// A pair's history is good for the very two folders that it began with. So its id is made of both openings
// (AllowedFolder.id): a folder opened anew, or back after it was away (folder-place.ts), is another pair, which starts
// without a history. Then a deleted file may come back, but none is lost.
// A pass reads what it may, and what it could not read stays as last known (Kept): no pair ends for that.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, renameSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { ttlCache } from '../cache.ts'
import { asMachineId } from '../ids.ts'
import { foldersAnswer, oldAnswer } from '../params-folders-schema.ts'
import {
  centerRow,
  foldersOn,
  type FolderSync,
  groupFolders,
  type GroupId,
  HostError,
  type HostGroups,
  isKind,
  type MachineId,
  type Method,
  type Params,
  type Result,
} from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import type { FolderEngine, Pair, PairId, PairState } from './folder-engine.ts'
import { type PairEnd, TOO_OLD } from './folder-link.ts'
import { isIn, type Opened, type Place, type Places, renewed } from './folder-place.ts'

type Name = { group: GroupId; folder: string }
type Open = Name & { path: string; id: string; error?: string; installing?: true }
type Answer = { machine: MachineId; group?: GroupId; folders: Open[]; old?: true }
// mine: the folders that this center wanted there, by key. It closes no other: another center may have opened it.
type KeptHost = Answer & { mine: string[] }
type Joined = Omit<Params<'folders.join'>, 'machine'>
// What the center last knew, in its db: a machine off line over a restart of hostd keeps its pairs.
export type Kept = {
  hosts?: Record<string, KeptHost> // by alias
  joined?: Record<string, Joined> // by machine
  here?: string[] // mine, on the center itself
  copies?: Record<string, Opened> // the center's own, by key
  halted?: Record<PairId, string> // why, for good: see pass
}
// off: turned off in duckdock. up: a hub's member is connected; undefined: only a call tells.
type Host = { host: string; off?: true; up?: boolean }
type Side = { id?: string; real?: string; error?: string; installing?: true }

// A machine's part in a folder, as far as the center knows it.
type Row = Name & {
  machine: MachineId
  host?: string
  name?: string
  center?: true
  error?: string // it forbids the sync
  installing?: true // so does this, for a while
  off?: boolean
  waiting?: boolean // a machine that joined has not opened the folder: its human does that
  up: boolean
  old?: boolean
  pair?: Pair & { opening: string }
}

const RETRY_MS = 60_000, // a pair that did not start; it doubles up to MAX_RETRY_MS
  MAX_RETRY_MS = 30 * 60_000
const key = (x: Name) => `${x.group}/${x.folder}`
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 40)
const textOf = (e: unknown) => String((e as Error)?.message ?? e)

// What a row shows: the first that holds. The center's own: centerRow.
export function stateOf(
  r: Pick<Row, 'error' | 'installing' | 'off' | 'waiting' | 'up' | 'old'>,
  s: { pair?: PairState; halted?: string; engine?: string; installing?: boolean; failed?: string } = {},
): Pick<FolderSync, 'state' | 'error'> {
  if (r.error) return { state: 'error', error: r.error }
  if (r.off) return { state: 'paused' }
  if (r.waiting) return { state: 'waiting' }
  if (!r.up) return { state: 'offline' }
  const n = s.pair?.problems,
    fixed = (r.old && TOO_OLD) || s.halted || s.engine
  if (!fixed && (r.installing || s.installing)) return { state: 'installing' }
  const error = fixed || s.pair?.error || s.failed || (n && `${n} ${n > 1 ? 'files' : 'file'} could not sync`)
  if (error) return { state: 'error', error }
  if (s.pair?.conflicts) return { state: 'conflicts' }
  return { state: s.pair?.status === 'ok' ? 'synced' : 'syncing' }
}

export function createFolderSync(o: {
  home: string
  engine: FolderEngine
  places: Places
  kept: { get: () => Kept; set: (k: Kept) => void }
  // held, over: this hostd is no center now (library-marks.ts centerIs). null: no groups yet. A throw: not read.
  groups: () => HostGroups | 'held' | 'over' | null
  me: () => MachineId
  hosts: () => Host[]
  joins: () => boolean // machines join this hostd: it is a hub
  joinedUp: (m: MachineId) => boolean
  call: <M extends Method>(host: string, method: M, params: Params<M>) => Promise<Result<M>> // it ends in a limited time
  // This machine's own folders (folder-host.ts).
  here: {
    group: () => GroupId | undefined
    refresh: () => Promise<unknown>
    open: () => (Open & { real: string })[] // as refresh last saw them
    allow: (p: Params<'folders.allow'>) => Promise<unknown>
  }
  cut: () => void // ends each stream whose pair is approved no more (folder-link.ts)
  log: (s: string) => void
}) {
  let gate = new Map<PairId, { to: PairEnd; root: string; at: Place }>() // the pairs that may have a stream, and what is at their root
  const upNow = new Set<string>(), // the hosts that the last pass reached
    refused = new Map<string, string>(), // why a machine did not open a folder, by where(host, folder)
    waits = new Map<PairId, { until: number; ms: number; error: string }>()
  const where = (host: string | undefined, x: Name) => `${host ?? ''}\n${key(x)}`
  let stopped = false,
    running = false,
    again = false,
    listed = false, // the engine runs: a status may read it
    engineError: string | undefined,
    installing = false, // the engine
    said = ''

  const center = () => {
    const g = o.groups()
    return typeof g === 'string' ? null : g
  }
  // The center's own copy of a folder that it takes no part in itself. Its record is in the db, so a lost copy is an
  // error and keeps its pair, and never comes to be an empty one in its place.
  const copies = join(o.home, 'folder-copies')
  function copyOf(x: Name): Side {
    const c = o.kept.get().copies?.[key(x)]
    if (!c) return {}
    return { ...c, ...(!isIn(c, o.places.last(c.real)) && { error: 'its copy of the folder is gone' }) }
  }
  function makeCopy(x: Name) {
    const id = randomUUID(),
      dir = join(copies, id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const at = o.places.now(realpathSync(dir))
    if (at.dir)
      save({ copies: { ...o.kept.get().copies, [key(x)]: { id, real: at.real, dir: at.dir, disk: at.disk } } })
  }
  // The copies of the folders that are in none of these, in one step with no await.
  function dropCopies(...live: HostGroups[]) {
    const keys = new Set(live.flatMap((g) => groupFolders(g).map(key))),
      all = Object.entries(o.kept.get().copies ?? {}),
      gone = all.filter(([k]) => !keys.has(k))
    if (!gone.length) return
    save({ copies: Object.fromEntries(all.filter(([k]) => keys.has(k))) })
    for (const [, c] of gone) {
      const tmp = join(o.home, 'tmp', `copy-${randomUUID()}`)
      try {
        renameSync(c.real, tmp)
        void rm(tmp, { recursive: true, force: true }).catch(() => {}) // a hostd's start empties tmp
      } catch {} // it was lost
    }
  }
  // Asks the disks here: look and the gate read the answers.
  const refresh = () =>
    Promise.all([o.here.refresh(), ...Object.values(o.kept.get().copies ?? {}).map((c) => o.places.ask(c.real))])

  // Everyone's part, from what is known now. It calls nobody.
  function look(g: HostGroups): Row[] {
    const kept = o.kept.get(),
      me = o.me(),
      open = o.here.open(),
      own = foldersOn(g, me, o.here.group()),
      ignores = new Map(groupFolders(g).map((x) => [key(x), x.f.ignore ?? []]))
    const sideOf = (folders: Open[], x: Name, host?: string): Side => {
      const f = folders.find((y) => key(y) === key(x))
      return { ...f, error: refused.get(where(host, x)) ?? f?.error }
    }
    const isOwn = new Set(own.map(key)),
      centers = new Map<string, Side>()
    const center = (x: Name) => {
      const k = key(x)
      if (!centers.has(k)) centers.set(k, isOwn.has(k) ? sideOf(open, x) : copyOf(x))
      const c = centers.get(k)!
      return { ...c, error: c.error && `the center: ${c.error}` }
    }
    const rows: Row[] = own.map(({ group, folder }) => {
      const { error } = center({ group, folder })
      return { group, folder, machine: me, center: true, up: true, ...(error && { error }) }
    })
    const add = (
      who: Pick<Row, 'machine' | 'host' | 'name' | 'off' | 'up' | 'old'>,
      { group, folder }: Name,
      side: Side,
      twin?: string,
    ) => {
      const c = center({ group, folder }),
        error = (twin ?? side.error) ? `${who.host ?? who.name}: ${twin ?? side.error}` : c.error
      const ignore = ignores.get(key({ group, folder }))!
      rows.push({
        group,
        folder,
        ...who,
        ...(error && { error }),
        ...(side.installing && { installing: true }),
        ...(who.name && !side.id && { waiting: true }),
        ...(!twin
          && side.id
          && c.id
          && c.real && {
            pair: {
              // The alias too: two machines of one image have the same ids.
              id: hash([group, folder, who.machine, who.host ?? null, side.id, c.id, c.real, ignore]),
              root: c.real,
              ignore,
              opening: side.id,
            },
          }),
      })
    }
    const first = new Map<MachineId, string>([[me, '']])
    for (const h of o.hosts()) {
      const k = kept.hosts?.[h.host]
      if (!k || k.machine === me) continue
      const other = first.get(k.machine)
      if (!other) first.set(k.machine, h.host)
      for (const x of foldersOn(g, k.machine, k.group))
        add(
          { machine: k.machine, host: h.host, off: h.off, up: h.up ?? upNow.has(h.host), old: k.old },
          x,
          sideOf(k.folders, x, h.host),
          other && `it has the same machine id as ${other}, so only ${other} syncs`,
        )
    }
    if (o.joins())
      for (const [id, j] of Object.entries(kept.joined ?? {})) {
        const machine = asMachineId(id)
        if (first.has(machine)) continue
        for (const x of foldersOn(g, machine, null))
          add({ machine, name: j.name, up: o.joinedUp(machine) }, x, j.folders.find((y) => key(y) === key(x)) ?? {})
      }
    return rows
  }
  const approved = (rows: Row[]) => {
    const halted = o.kept.get().halted ?? {}
    return new Map(
      rows.flatMap(({ group, folder, machine, host, pair, off, error, installing }) => {
        if (!pair || off || error || installing || halted[pair.id]) return []
        const { id, root, opening } = pair,
          at = o.places.last(root)
        if (at?.is !== 'dir') return []
        return [[id, { to: { group, folder, machine, opening, ...(host && { host }) }, root, at }] as const]
      }),
    )
  }
  const isThere = (p: { root: string; at: Place }) => isIn(p.at, o.places.last(p.root))
  const save = (k: Partial<Kept>) => {
    const was = o.kept.get(),
      now = { ...was, ...k }
    if (JSON.stringify(was) !== JSON.stringify(now)) o.kept.set(now)
  }

  async function ask(host: string): Promise<Answer> {
    const from = `the answer of ${host}`
    try {
      return parse(foldersAnswer, await o.call(host, 'folders.allowed', {}), from)
    } catch (e) {
      if (!isKind(e, 'unknown_method')) throw e
      const [kit, lib] = await Promise.all([o.call(host, 'kit.status', {}), o.call(host, 'library.state', {})])
      return { ...parse(oldAnswer, { machine: lib?.id, group: kit?.group }, from), folders: [], old: true }
    }
  }
  // Opens on a machine what it lacks, and closes what this center wants there no more. mine: KeptHost's; it changes
  // before each call, as the answer may not come. What is wanted is read again for each call: the last one took time.
  async function settle(
    a: Answer,
    mine: Set<string>,
    host: string | undefined,
    allow: (p: Params<'folders.allow'>) => Promise<unknown>,
  ) {
    const want = () => {
      const g = stopped ? null : center()
      return g && foldersOn(g, a.machine, host === undefined ? o.here.group() : a.group)
    }
    let moved = false
    const open = async ({ group, folder }: Name, path: string | null) => {
      try {
        await allow({ group, folder, path })
        moved = true
        refused.delete(where(host, { group, folder }))
        return true
      } catch (e) {
        if (isKind(e, 'disconnected')) throw e
        if (path !== null) refused.set(where(host, { group, folder }), textOf(e))
        return false
      }
    }
    // first: a folder that stays may take the place of one that goes
    for (const k of [...mine]) {
      const now = want()
      if (!now) return moved
      if (now.some((x) => key(x) === k)) continue
      const f = a.folders.find((x) => key(x) === k)
      if (!f || (await open(f, null))) mine.delete(k)
    }
    for (const k of want()?.map(key) ?? []) {
      const w = want()?.find((x) => key(x) === k)
      if (!w) continue
      const at = a.folders.find((x) => key(x) === k)?.path
      // A human opened it here at another path while a hub was the center: what is at the group's may be no part of it.
      if (host === undefined && at && at !== w.path && !mine.has(k)) continue
      mine.add(k)
      if (at === w.path) refused.delete(where(host, w))
      else await open(w, w.path)
    }
    return moved
  }

  const shut = () => {
    gate.clear()
    o.cut()
  }
  // Another is the center now. It begins its own pairs, so all of these go, with what this one knew. Each folder stays
  // open, here and on each machine: the new center takes it as it is, and a Mac's human need not open it again.
  async function leave() {
    refused.clear() // of these pairs: none may stand when this host is the center again
    waits.clear()
    upNow.clear()
    if (!o.engine.used() && !Object.keys(o.kept.get()).length) return
    await o.engine.clear() // first: a pair that runs would take the files of its copy for deleted
    listed = installing = false
    engineError = undefined
    if (stopped || o.groups() !== 'over') return
    dropCopies()
    o.kept.set({})
  }

  // Each await makes what was read before it old. So a pass asks first, and then takes one view (the library, the
  // openings, the engine's list) with no await in it: the gate, the ends and the plan come from that one. What comes
  // after an await again looks at the gate, which push keeps true, or at the library of that moment.
  async function pass() {
    const g = o.groups()
    if (typeof g === 'string') {
      shut()
      return g === 'over' ? leave() : undefined
    }
    if (!g) return
    const was = o.kept.get(),
      any = groupFolders(g).length > 0,
      mineAt = (h: string) => was.hosts?.[h]?.mine ?? []
    if (
      !any
      && !o.engine.used()
      && !was.here?.length
      && !Object.keys(was.copies ?? {}).length
      && !Object.values(was.hosts ?? {}).some((h) => h.mine.length)
    )
      return void (installing = false)

    // Ask: the disks here, then each machine, and open there what it lacks.
    const fresh = new Map<string, Answer>()
    await Promise.all([
      refresh(),
      ...o.hosts().map(async ({ host, off, up }) => {
        if (off || up === false || !(any || mineAt(host).length)) return
        try {
          fresh.set(host, await ask(host))
          upNow.add(host)
        } catch (e) {
          upNow.delete(host) // off line, or it closed the connection: the row says so
          if (!isKind(e, 'disconnected')) o.log(`folders: ${host}: ${textOf(e)}`)
        }
      }),
    ])
    if (stopped) return
    const me = o.me(),
      hosts: Record<string, KeptHost> = {},
      first = new Map<MachineId, string>([[me, '']])
    for (const { host } of o.hosts()) {
      const k = o.kept.get().hosts?.[host],
        a = fresh.get(host),
        same = k && k.machine === a?.machine
      if (a) hosts[host] = { ...a, folders: a.old && same ? k.folders : a.folders, mine: same ? k.mine : [] }
      else if (k) hosts[host] = k
      const now = hosts[host]
      if (now && !first.has(now.machine)) first.set(now.machine, host)
    }
    save({ hosts })
    // A machine under two names is asked by the first alone, and the center never as a host.
    await Promise.all([
      ...[...fresh].map(async ([host, a]) => {
        const k = hosts[host]
        if (!k || a.old || first.get(a.machine) !== host) return
        const mine = new Set(k.mine)
        try {
          if (await settle(a, mine, host, (p) => o.call(host, 'folders.allow', p))) a = await ask(host)
        } catch {
          upNow.delete(host) // the next pass reads what it did
        }
        hosts[host] = { ...a, mine: [...mine] }
      }),
      (async () => {
        const mine = new Set(was.here)
        await settle({ machine: me, folders: o.here.open() }, mine, undefined, o.here.allow)
        if (!stopped) save({ here: [...mine] })
      })(),
    ])
    if (stopped) return
    save({ hosts })
    narrow()
    let have: PairState[] = []
    const cur = center() // again: a folder may have come since
    if ((cur && groupFolders(cur).length) || o.engine.used())
      try {
        await o.engine.ready()
        have = await o.engine.list()
        listed = true
        installing = false
        engineError = undefined
      } catch (e) {
        listed = false
        installing = isKind(e, 'installing')
        engineError = installing ? undefined : textOf(e)
        return // nothing is known of the pairs: none changes
      }
    if (stopped) return

    // The view. The halts first, whatever the library says: a halted pair never goes on by itself. Once any file is in
    // the emptied folder (.DS_Store is enough), the engine would take the other files for deleted. A new opening of the
    // folder is a new pair.
    const halts = { ...o.kept.get().halted }
    for (const s of have) if (s.status === 'halted') halts[s.id] ??= s.error ?? 'it halted'
    save({ halted: halts })
    for (const id of Object.keys(halts)) gate.delete(id)
    o.cut()
    const now = center()
    if (!now) return
    const own = new Set(foldersOn(now, o.me(), o.here.group()).map(key)),
      lacks = (r: Row) => !r.center && !own.has(key(r)) && !o.kept.get().copies?.[key(r)]
    for (const r of look(now)) if (lacks(r)) makeCopy(r)
    const rows = look(now),
      wanted = new Map(rows.flatMap((r) => (r.pair ? [[r.pair.id, r] as const] : []))),
      by = new Map(have.map((s) => [s.id, s]))
    // A halt is forgotten only once its pair is not in the engine either: an end may fail, and the pair be wanted again.
    save({ halted: Object.fromEntries(Object.entries(halts).filter(([id]) => wanted.has(id) || by.has(id))) })
    for (const id of waits.keys()) if (!wanted.has(id)) waits.delete(id)
    gate = approved(rows)
    o.cut()

    const act = (what: string, id: PairId, p: Promise<void>) =>
      p.then(
        () => true,
        (e: unknown) => (stopped || o.log(`folder pair ${id.slice(0, 8)}: ${what}: ${textOf(e)}`), false),
      )
    const ends = await Promise.all(
      have.filter((s) => !wanted.has(s.id)).map((s) => act('end', s.id, o.engine.end(s.id))),
    )
    if (stopped) return
    // One that did not end still has a folder that a new pair may take: no new one till it has.
    const ended = ends.every(Boolean),
      left = center()
    // now, too: the pairs of a folder that went since then run on.
    if (ended && left) dropCopies(now, left)
    await Promise.all(
      [...wanted].map(async ([id, { pair, up }]) => {
        const s = by.get(id)
        if (s) waits.delete(id) // its create took too long, but was done
        if (!gate.has(id)) return void (s && !s.paused && (await act('pause', id, o.engine.pause(id))))
        if (s) return void (up && (s.paused || !s.connected) && (await act('resume', id, o.engine.resume(id))))
        const w = waits.get(id)
        if (!ended || !up || (w && Date.now() < w.until)) return
        try {
          await o.engine.keep(pair!)
          waits.delete(id)
        } catch (e) {
          const ms = w ? Math.min(w.ms * 2, MAX_RETRY_MS) : RETRY_MS
          waits.set(id, { ms, until: Date.now() + ms, error: textOf(e) })
        }
      }),
    )
  }
  // One pass at a time; asked meanwhile, one more after it.
  function run() {
    if (stopped) return
    if (running) return void (again = true)
    running = true
    void (async () => {
      do {
        again = false
        await pass().then(
          () => (said = ''),
          (e: unknown) => {
            const why = textOf(e)
            if (!stopped && why !== said) o.log(`folders: ${(said = why)}`)
          },
        )
      } while (again && !stopped)
      running = false
    })()
  }
  // Something changed. A pair that this makes wrong loses its stream now: the pass may wait long for a machine.
  function narrow() {
    const g = gate.size ? o.groups() : null
    if (!g) return
    if (typeof g === 'string') return shut()
    const ok = approved(look(g))
    for (const id of gate.keys()) if (!ok.has(id)) gate.delete(id)
    o.cut()
  }
  function push() {
    if (stopped) return
    try {
      narrow()
    } catch {} // the pass says it
    waits.clear()
    run()
  }
  const states = ttlCache<Promise<PairState[]>>(1000, 1)

  return {
    push,
    tick: run,
    // FolderEnds. The center's side is checked at each stream, not at each pass alone: the engine tries again by itself,
    // and reads whatever is at the root then.
    async pair(id: string): Promise<PairEnd> {
      const p = gate.get(id)
      if (p) await o.places.ask(p.root)
      const now = gate.get(id)
      if (!now) throw new HostError('refused', 'the center syncs no such folder now')
      if (!isThere(now)) throw new HostError('refused', "the center's folder is not there now")
      return now.to
    },
    approved(id: string) {
      const p = gate.get(id)
      return !!p && isThere(p)
    },
    check: refresh,
    // The center's own copy of a folder that it takes no part in, if it keeps one. Any other is one of here.
    async copy(x: Name) {
      const g = center()
      if (!g || foldersOn(g, o.me(), o.here.group()).some((y) => key(y) === key(x))) return
      await refresh()
      const { real, error } = copyOf(x)
      if (error) throw new Error(error)
      return real
    },
    // An answer of places: the copies here, and the center's side of each pair. A pair whose folder vanished leaves the
    // gate, should the push that a new id makes not read the library.
    seen(path: string, at: Place) {
      if (stopped) return
      for (const [k, c] of Object.entries(o.kept.get().copies ?? {})) {
        const now = c.real === path && renewed(c, at)
        if (now) (save({ copies: { ...o.kept.get().copies, [k]: now } }), run())
      }
      for (const [id, p] of gate) if (p.root === path && at.is !== 'silent' && !isIn(p.at, at)) gate.delete(id)
      o.cut()
    },
    // The host with this machine id.
    known: (m: MachineId) => o.hosts().find((h) => o.kept.get().hosts?.[h.host]?.machine === m)?.host,
    // Kept at once: should the engine start again before the next pass, it knows nothing of the halt.
    halted(id: PairId, why: string) {
      if (stopped) return
      const was = o.kept.get().halted
      if (was?.[id]) return
      save({ halted: { ...was, [id]: why } })
      gate.delete(id)
      o.cut()
      run()
    },
    joined({ machine, ...j }: Params<'folders.join'>) {
      if (stopped) return
      save({ joined: { ...o.kept.get().joined, [machine]: j } })
      push()
    },
    async status(): Promise<Result<'folders.status'>> {
      await refresh()
      let error = engineError,
        have: PairState[] = []
      if (listed)
        have = await states.once('', false, () => o.engine.list()).catch((e: unknown) => ((error = textOf(e)), []))
      const g = center(),
        by = new Map(have.map((s) => [s.id, s])),
        halted = o.kept.get().halted ?? {},
        engine = error && `the center: ${error}`
      const rows = (g ? look(g) : []).map(
        ({ off, waiting, old, up, pair, error: e, installing: own, ...r }): FolderSync => {
          const s = pair && by.get(pair.id),
            st = stateOf(
              { error: e, installing: own, off, waiting, old, up },
              {
                pair: s,
                halted: pair && halted[pair.id],
                engine,
                installing,
                failed: pair && waits.get(pair.id)?.error,
              },
            )
          const who = `${r.host ?? r.name}: `,
            text = st.error && (st.error === e || st.error === engine ? st.error : who + st.error)
          return {
            ...r,
            state: st.state,
            conflicts: s?.conflicts ?? 0,
            ...(s?.conflictFiles.length && { conflictFiles: s.conflictFiles }),
            ...(s?.problemFiles.length && { problemFiles: s.problemFiles }),
            ...(text && { error: text.replace(/\s+/g, ' ').slice(0, 300) }),
          }
        },
      )
      for (const r of rows)
        if (r.center && r.state !== 'error' && r.state !== 'installing')
          Object.assign(r, centerRow(rows.filter((x) => !x.center && key(x) === key(r))))
      return { engine: { version: o.engine.version, ...(error && { error }), ...(installing && { installing }) }, rows }
    },
    stop: () => void (stopped = true),
  }
}
