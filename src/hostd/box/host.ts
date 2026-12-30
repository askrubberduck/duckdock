// The containers that commands run in on this host, whoever asks for them: its own chats, or another host's
// (box/serve.ts). How many run at one time, which idle one stops for a new one, when an idle one goes, what ends as the
// disk fills up, and what this machine's human sees and ends. Docker (box/docker.ts) or, on a Mac that has it, Apple's
// container (box/apple.ts) makes each one.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { join } from 'node:path'

import { ttlCache } from '../../lib/cache.ts'
import type { Lifetime } from '../../lib/lifetime.ts'
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import { runFile } from '../../node/proc.ts'
import {
  boxLimits,
  type BoxList,
  type BoxRow,
  HostError,
  type MachineId,
  type PoolNeed,
  noPlace,
  type PoolRun,
  type PoolRoom,
  type WorkspaceId,
} from '../../protocol.ts'
import type { BoxAsk } from '../../schema/params/box.ts'
import { type BoxSettings, machineId, parse } from '../../schema/settings.ts'
import { available, cpuMeter } from '../system.ts'
import { appleFits, appleThere, boxApple } from './apple.ts'
import { boxDocker } from './docker.ts'
import type { BoxEngine, BoxTty } from './engine.ts'
import { turns } from './in-turn.ts'

const GB = 2 ** 30
const YOUNG_MS = 10_000 // the load does not show a command that began so lately
const MIN_CORES = 0.5
const MIN_MEMORY = 2 * 2 ** 30 // a new branch's packages install in the same container; of a small host an eighth
const TYPICAL = 10 // commands that tell what one more takes

// Whose a container is: this host's own chats', or another host's.
export const OWN = 'own'
export type Owner = typeof OWN | MachineId

// p, or signal's abort before it: what p does goes on.
const orAbort = <T>(p: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((done, fail) => {
    const end = () => fail(signal.reason as Error)
    if (signal.aborted) end()
    signal.addEventListener('abort', end, { once: true })
    p.then(done, fail).finally(() => signal.removeEventListener('abort', end))
  })

async function onBattery() {
  if (process.platform === 'darwin')
    return (await runFile(['pmset', '-g', 'batt'], { timeoutMs: 5000 })).stdout.includes("'Battery Power'")
  const dir = '/sys/class/power_supply'
  const all = await readdir(dir).catch(() => [])
  const read = (n: string, f: string) =>
    readFile(join(dir, n, f), 'utf8').then(
      (x) => x.trim(),
      () => '',
    )
  // scope Device: a mouse's own battery
  for (const n of all)
    if ((await read(n, 'status')) === 'Discharging' && (await read(n, 'scope')) !== 'Device') return true
  return false
}

export function createBoxHost(o: {
  home: string
  settings: () => BoxSettings | undefined
  // Whether the workspace of a container of this host's own is still there.
  alive: (w: WorkspaceId) => boolean
  nameOf: (m: MachineId) => string | undefined // a host that may run commands here
  complain: (e: unknown) => void
  meter?: () => number // the part of all cores that is busy since its last call
}) {
  const dir = join(o.home, 'boxes')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  // This hostd's id on its own containers: another hostd on the same Docker has another.
  const idFile = join(o.home, 'box-id')
  if (!existsSync(idFile)) writeFileSync(idFile, randomBytes(6).toString('hex'), { mode: 0o600 })
  const id = readFileSync(idFile, 'utf8').trim()

  type Kind = 'apple' | 'docker'
  const engines = new Map<Owner, { kind: Kind; e: BoxEngine }>()
  const make = (kind: Kind, w: Owner) => {
    const whose = w === OWN ? { id, pulls: true } : { id: `for-${w}`, pulls: false }
    return kind === 'apple' ? boxApple({ ...whose, home: o.home }) : boxDocker(whose)
  }
  // apple: whose containers are Apple's, for the two know nothing of each other's. due: what an owner has left on the
  // other one, to clear once that answers.
  type Moves = { apple: Owner[]; due: { owner: Owner; kind: Kind }[] }
  const movesFile = join(o.home, 'box-engines.json')
  const moves = (): Moves =>
    existsSync(movesFile) ? (JSON.parse(readFileSync(movesFile, 'utf8')) as Moves) : { apple: [], due: [] }
  const move = (f: (m: Moves) => Moves) => writeFileSync(movesFile, JSON.stringify(f(moves())))
  let clearing = '' // the engine that an owner leaves for good just now
  function engineOf(w: Owner): BoxEngine {
    const was: Kind = moves().apple.includes(w) ? 'apple' : 'docker',
      had = engines.get(w)
    // One on Apple's stays there though its program is away for a moment (an update).
    const kind = o.settings()?.apple !== false && (was === 'apple' || appleThere(o.home)) ? 'apple' : 'docker'
    if (had && (had.kind === kind || [...held.values()].some((h) => h.owner === w) || clearing === `${w} ${kind}`))
      return had.e
    const e = make(kind, w)
    engines.set(w, { kind, e })
    if (was !== kind) {
      // Those of the other one go, with their files: each command brings the project's again.
      rmSync(join(dir, w), { recursive: true, force: true })
      move(({ apple, due }) => ({
        apple: [...apple.filter((x) => x !== w), ...(kind === 'apple' ? [w] : [])],
        due: [...due.filter((x) => x.owner !== w), { owner: w, kind: was }],
      }))
      void clearOld().catch(o.complain)
    }
    return e
  }
  const clears = turns<'old'>()
  const clearOld = () =>
    clears('old', async () => {
      for (const { owner, kind } of moves().due) {
        if (engines.get(owner)?.kind === kind) continue // it came back
        clearing = `${owner} ${kind}`
        try {
          const old = make(kind, owner),
            up = (await old.state()).state !== 'docker'
          if (!up && Bun.which(kind === 'apple' ? 'container' : 'docker')) continue // it does not answer now
          if (up) await old.clear()
          move((m) => ({ ...m, due: m.due.filter((x) => x.owner !== owner || x.kind !== kind) }))
        } finally {
          clearing = ''
        }
      }
    })
  const state = async (refresh?: boolean) => {
    const s = await engineOf(OWN).state(refresh)
    return appleFits() ? { ...s, apple: s.kind === 'apple' || appleThere(o.home) } : s
  }
  const allow = async () => boxLimits(o.settings(), await state())

  // A file for each container: what it is for, and by its time the last use. Without one no docker runs here.
  type Kept = { project: string; sandbox: boolean; workspace?: WorkspaceId }
  const file = (w: Owner, name: string) => join(dir, w, `${name}.json`)
  const timeOf = (w: Owner, name: string) => statSync(file(w, name), { throwIfNoEntry: false })?.mtimeMs
  const kept = (w: Owner): (Kept & { name: string; at: number })[] =>
    existsSync(join(dir, w))
      ? readdirSync(join(dir, w)).flatMap((f) => {
          const name = f.replace(/\.json$/, ''),
            at = timeOf(w, name)
          return at === undefined ? [] : [{ ...(JSON.parse(readFileSync(file(w, name), 'utf8')) as Kept), name, at }]
        })
      : []
  const owners = () => readdirSync(dir).map((x): Owner => (x === OWN ? OWN : parse(machineId, x, 'owner')))

  // Those with a place: a command runs in one, or its files go in or out. why: what ended it here.
  // need: what it is counted with. bare: a command of a chat of this host, in no container. cmd: one of the pool.
  type Held = Kept & {
    owner: Owner
    name: string
    build: boolean
    need: PoolNeed
    at: number
    pool?: boolean // its asker says what it needs
    bare?: true
    cmd?: string
    why?: HostError
  }
  const held = new Map<string, Held>()
  const key = (w: Owner, name: string) => `${w} ${name}`
  // The terminals in each, by the same key. They hold no place: they stay for hours. Their container stays up, so only as
  // many containers as commands may run here at one time have any.
  const ttys = new Map<string, Set<BoxTty>>()
  const used = (k: string) => held.has(k) || ttys.has(k)
  // One that is up though this hostd gave it no place may still run a command of the hostd before: it stops.
  const known = new Set<string>()
  const freed = new Set<() => void>()
  const awake = new Set<Owner>() // those that may have one up

  // One at a time, in the order they came: one that place stops is not one that another call has just taken. A build
  // comes past max, one at a time.
  const placing = turns<'place' | 'build'>()
  let waiting = 0,
    stuck_ = 0 // of those, one that looked and found no place: all behind it wait too
  const line = () => (stuck_ ? waiting : 0)
  const looks = new Set<AbortController>() // those that wait for nothing (reserve's now)

  // What the machine does now, and each command's own part of it. An old mark says nothing of now: a short look does.
  const meter = o.meter ?? cpuMeter()
  let marked = 0
  type Load = {
    at: number
    busy: number
    own: Map<string, { cpu: number; rss: number }>
    free: number
    vm: boolean // the containers' memory is not this machine's
  }
  // One reading for both kinds of load: a second one right after it would find nothing to count.
  const cpu = ttlCache<Promise<{ at: number; busy: number }>>(limits.poolLoadMs, 1)
  const busyNow = () =>
    cpu.once('', false, async () => {
      if (Date.now() - marked > 10 * limits.poolLoadMs) {
        meter()
        await Bun.sleep(300)
      }
      marked = Date.now()
      return { at: marked, busy: meter() * cpus().length }
    })
  const loads = ttlCache<Promise<Load>>(limits.poolLoadMs, 2)
  // all: with what is free for containers, which takes Docker Desktop two seconds.
  const load = (all: boolean) =>
    loads.once(String(all), false, async () => {
      const { at, busy } = await busyNow(),
        own = new Map<string, { cpu: number; rss: number }>(),
        by = new Map<Owner, string[]>()
      for (const h of held.values()) if (!h.bare && !h.build) by.set(h.owner, [...(by.get(h.owner) ?? []), h.name])
      const [free, vm] = await Promise.all([
        all
          ? engineOf(OWN)
              .free()
              .catch(() => 0)
          : available(),
        engineOf(OWN)
          .vm()
          .catch(() => false),
        ...[...by].map(async ([w, names]) => {
          const got = await engineOf(w)
            .stats(names)
            .catch(() => new Map<string, { cpu: number; rss: number }>())
          for (const [n, x] of got) own.set(key(w, n), x)
        }),
      ])
      return { at, busy, own, free, vm }
    })
  // For one more command: in a container, or at home in none. A command takes what it needs, or what it took if that is
  // more. The load past them is somebody else's.
  async function room(home = false): Promise<PoolRoom> {
    const [now, l, can] = await Promise.all([load(!home), home ? null : allow(), home ? null : state()])
    const total = l ? { cores: l.cpus, memory: l.memory * GB } : { cores: cpus().length, memory: totalmem() }
    let cores = 0,
      memory = 0,
      busy = 0,
      used = 0
    // one that is over since holds nothing now
    for (const x of now.own.values()) {
      busy += x.cpu / 100
      if (!home || !now.vm) used += x.rss
    }
    const all = [...held.values()].filter((h) => !h.build)
    for (const h of all) {
      const x = now.own.get(key(h.owner, h.name)),
        old = now.at - h.at > YOUNG_MS,
        cpu = h.bare ? (old ? h.need.cores : 0) : (x?.cpu ?? 0) / 100
      cores += Math.max(h.need.cores, cpu)
      // Nothing tells what one at home holds: once it is not young, what is free shows it.
      if ((!now.vm || home === !!h.bare) && !(h.bare && old)) memory += Math.max(h.need.memory ?? 0, x?.rss ?? 0)
      if (h.bare) busy += cpu
    }
    const others = Math.max(0, now.busy - busy)
    return {
      cores: Math.max(0, Math.min(total.cores, cpus().length - others) - cores),
      memory: Math.max(0, Math.min(total.memory, now.free + used) - memory),
      total,
      running: all.length,
      waiting: line(),
      ...(all.some((h) => !h.bare && h.need.memory === undefined) && { alone: true as const }),
      ...(can?.state === 'ready' && { sandbox: true as const }),
    }
  }
  const recent: PoolNeed[] = [] // the last commands' here
  const middle = (l: number[]) => l.toSorted((a, b) => a - b)[l.length >> 1]!
  // How many more of a usual one fit; undefined: none ran here since hostd's start.
  function more(r: PoolRoom) {
    if (!recent.length) return undefined
    const need = { cores: middle(recent.map((x) => x.cores)), memory: middle(recent.map((x) => x.memory ?? 0)) }
    if (r.waiting || noPlace(r, need)) return 0
    return Math.max(1, Math.floor(Math.min(r.cores / need.cores, need.memory ? r.memory / need.memory : Infinity)))
  }
  const fullFor = (r: PoolRoom, need: PoolNeed, home = false) => {
    const no = noPlace(r, need, home)
    if (no?.k === 'big' && home) return r.running > 0 // it has nowhere else to go
    if (no?.k === 'big') throw new HostError('refused', 'the command needs more memory than that host gives')
    return !!no
  }
  // Until full says no: at each command's end, and as the rest of the machine's load goes.
  async function turnFor(full: () => Promise<boolean>, signal: AbortSignal, build = false) {
    let stuck = false
    try {
      for (;;) {
        signal.throwIfAborted()
        const full_ = await full()
        signal.throwIfAborted()
        if (!full_) return
        if (!stuck && !build) {
          stuck = true
          stuck_++
          for (const l of looks) l.abort(new HostError('busy', 'another command waits here'))
        }
        let timer: Timer | undefined
        const next = new Promise<void>((r) => (freed.add(r), (timer = setTimeout(r, limits.poolLoadMs))))
        await orAbort(next, signal).finally(() => clearTimeout(timer))
      }
    } finally {
      if (stuck) stuck_--
    }
  }
  function take(k: string, h: Held) {
    held.set(k, h)
    if (h.cmd && h.need.memory !== undefined) recent.splice(0, Math.max(0, recent.push(h.need) - TYPICAL))
  }
  function free(k: string, h: Held) {
    if (held.get(k) !== h) return false
    held.delete(k)
    for (const f of freed) f()
    freed.clear()
    return true
  }
  async function placeNow(w: Owner, a: Omit<Extract<BoxAsk, { op: 'place' }>, 'op'>, signal: AbortSignal) {
    const { name, project, sandbox, build = false, cmd } = a
    signal.throwIfAborted()
    if (w !== OWN && !o.settings()?.battery && (await onBattery()))
      throw new HostError('refused', 'that host runs on its battery, and takes no command then')
    const k = key(w, name),
      { max, cpus: cores, memory } = await allow()
    const same = () => [...held.values()].filter((h) => h.build === build && !h.bare).length
    // Another host's word, or a repo's: never so little that they all fit.
    const need = a.need
      ? {
          cores: Math.max(MIN_CORES, a.need.cores),
          ...(a.need.memory !== undefined && {
            memory: Math.max(Math.min(MIN_MEMORY, (memory * GB) / 8), a.need.memory),
          }),
        }
      : { cores: cores / max, memory: (memory * GB) / max }
    // Apple's: a VM keeps its size. A command with no measure takes the one that is there. For a known size, one that is
    // too small is made again, and so is one that takes all. A bigger one counts as what it can take.
    const vm = a.need?.memory === undefined ? null : await engineOf(w).sizeIs?.(name),
      asks = (need.memory ?? 0) / GB
    const other = vm != null && (vm < Math.min(asks, memory) || (vm >= memory && asks < memory))
    if (vm != null && !other) need.memory = vm * GB
    await turnFor(
      async () => {
        if (held.has(k)) return true
        if (build) return same() >= 1
        if (a.need) return fullFor(await room(), need)
        // Not of the pool: a share of what the human gives, whatever else the machine does.
        const all = [...held.values()].filter((h) => !h.build && !h.bare)
        if (all.some((h) => h.need.memory === undefined)) return true
        const sum = (f: (n: PoolNeed) => number) => all.reduce((n, h) => n + f(h.need), 0)
        const past = (x: number, all: number) => x > all * 1.001 // a share of three has no exact third
        return (
          !!all.length
          && (past(sum((n) => n.cores) + need.cores, cores)
            || past(sum((n) => n.memory ?? 0) + need.memory!, memory * GB))
        )
      },
      signal,
      build,
    )
    const workspace = w === OWN ? (a.workspace as WorkspaceId | undefined) : undefined
    const it: Kept = { project, sandbox, ...(workspace && { workspace }) }
    const mine: Held = { ...it, owner: w, name, build, need, at: Date.now(), pool: !!a.need, ...(cmd && { cmd }) }
    take(k, mine)
    awake.add(w)
    const release = () => {
      if (!free(k, mine)) return
      const now = new Date()
      if (timeOf(w, name) !== undefined) utimesSync(file(w, name), now, now)
    }
    try {
      mkdirSync(join(dir, w), { recursive: true, mode: 0o700 })
      let there = false
      const idle: { owner: Owner; name: string; at: number }[] = []
      for (const x of owners())
        for (const b of await engineOf(x).boxes()) {
          const own = key(x, b.name)
          if (own === k) there = true
          if (!b.up) continue
          if (!known.has(own)) await engineOf(x).down(b.name)
          else if (!used(own)) idle.push({ owner: x, name: b.name, at: timeOf(x, b.name) ?? 0 })
        }
      idle.sort((x, y) => x.at - y.at)
      if (!build)
        for (const b of idle.slice(0, Math.max(0, idle.length + same() - max))) await engineOf(b.owner).down(b.name)
      known.add(k)
      // a build has none: whatever cuts it, the sweep finds a container that is for nothing
      if (!build) writeFileSync(file(w, name), JSON.stringify(it))
      return { there: there && !other, release }
    } catch (e) {
      release()
      throw e
    }
  }
  // there: the container is there already. The caller calls release, once it has it.
  async function inLine<T extends { release: () => void }>(build: boolean, f: () => Promise<T>, signal: AbortSignal) {
    if (!build) waiting++
    const got = placing(build ? 'build' : 'place', f)
    try {
      return await orAbort(got, signal)
    } catch (e) {
      got.then(
        (x) => x.release(),
        () => {},
      )
      throw e
    } finally {
      if (!build) waiting--
    }
  }
  const place = (w: Owner, a: Parameters<typeof placeNow>[1], signal: AbortSignal) =>
    inLine(!!a.build, () => placeNow(w, a, signal), signal)
  const homeNeed = (): PoolNeed => ({ cores: Math.max(1, cpus().length / 2) })
  function hold(need: PoolNeed, x: { project: string; cmd: string }) {
    const name = `home-${randomBytes(6).toString('hex')}`,
      k = key(OWN, name),
      h: Held = { ...x, owner: OWN, name, sandbox: false, build: false, need, at: Date.now(), bare: true }
    take(k, h)
    return { release: () => void free(k, h) }
  }
  // A command of a chat of this host that runs here in no container: it takes a place too, and past ms it goes without
  // one. need: none known.
  async function reserve(
    need: PoolNeed | undefined,
    x: { project: string; cmd: string },
    signal: AbortSignal,
    ms: number,
  ) {
    const its = need ?? homeNeed(),
      got = () => hold(its, x)
    const late = AbortSignal.timeout(ms)
    const turn = async () => {
      await turnFor(async () => fullFor(await room(true), its, true), AbortSignal.any([signal, late]))
      return got()
    }
    return inLine(false, turn, AbortSignal.any([signal, late])).then(
      (x) => x.release,
      (e) => {
        if (signal.aborted || !late.aborted) throw e
        return got().release
      },
    )
  }

  // The same, but null when there is no place at once: the caller looks elsewhere.
  async function reserveNow(need: PoolNeed | undefined, x: { project: string; cmd: string }, signal: AbortSignal) {
    if (line()) return null
    const look = new AbortController()
    looks.add(look)
    const both = AbortSignal.any([signal, look.signal])
    const turn = async () => {
      const its = need ?? homeNeed()
      both.throwIfAborted()
      const full = fullFor(await room(true), its, true)
      both.throwIfAborted()
      return full ? { release: () => {}, got: null } : { ...hold(its, x), got: true }
    }
    try {
      const { got, release } = await inLine(false, turn, both)
      return got && release
    } catch (e) {
      signal.throwIfAborted()
      if (look.signal.aborted) return null
      throw e
    } finally {
      looks.delete(look)
    }
  }

  // Before and after what runs in one: it has a place, and nothing here ended it.
  function check(w: Owner, name: string) {
    const h = held.get(key(w, name))
    if (!h) throw new HostError('refused', 'the command has no place on that host')
    if (h.why) throw h.why
    return h
  }
  // What its container may take. A command that is measured gets some more cores than it needs: programs choose their
  // number of threads by it.
  async function sizeOf(w: Owner, name: string) {
    const l = await allow(),
      h = held.get(key(w, name))
    if (!h?.pool || h.need.memory === undefined) return l
    // What it is counted with (needOf's margin is in it): so all that run never take more than the host gives.
    const memory = Math.min(l.memory, h.need.memory / GB)
    return { memory, cpus: Math.min(l.cpus, Math.max(2, Math.ceil(h.need.cores * 1.5))) }
  }
  // A program in a terminal there. It begins while its asker has a place, and goes on without one.
  async function tty(w: Owner, name: string, ...a: [string[], Parameters<BoxEngine['tty']>[2]]) {
    const k = key(w, name),
      { max } = await allow()
    check(w, name)
    if (!ttys.has(k) && ttys.size >= max)
      throw new HostError('refused', `that host has terminals in ${max} containers already: end those of one first`)
    const t = engineOf(w).tty(name, ...a),
      its = ttys.get(k) ?? new Set()
    ttys.set(k, its.add(t))
    return {
      ...t,
      ended() {
        t.kill()
        its.delete(t)
        if (its.size) return
        ttys.delete(k)
        const now = new Date()
        if (timeOf(w, name) !== undefined) utimesSync(file(w, name), now, now) // idle from now on
      },
    }
  }
  async function end(w: Owner, name: string, why: HostError) {
    const h = held.get(key(w, name))
    if (h) h.why ??= why
    await engineOf(w).down(name)
  }
  // The human gives the pool nothing any more: what it runs here for other hosts ends.
  function endPool() {
    const why = new HostError('refused', 'the human of that host gives nothing to the pool any more')
    for (const h of held.values())
      if (h.owner !== OWN && (h.pool || h.cmd || (h.build && !h.sandbox))) end(h.owner, h.name, why).catch(o.complain)
  }
  async function remove(w: Owner, name: string) {
    await engineOf(w).remove(name)
    rmSync(file(w, name), { force: true })
  }

  // The disk under them. No limit of Docker's holds what a container writes on each filesystem, so this looks as one
  // starts and while one is up, and stops them all in time. An idle one counts: what a command left in the background
  // still writes.
  const noRoom = () =>
    new HostError(
      'refused',
      "the disk under the containers is almost full: the human frees space, or a chat passes fresh to drop its container's files",
    )
  async function diskRoom(w: Owner, name: string) {
    if (((await engineOf(w).room(name)) ?? Infinity) >= limits.boxRoom) return
    await engineOf(w).down(name)
    throw noRoom()
  }
  async function guard(w: Owner) {
    const up = (await engineOf(w).boxes()).filter((b) => b.up)
    if (!up.length && ![...held.values()].some((h) => h.owner === w)) return void awake.delete(w)
    // One disk under all: the first that answers tells it.
    let free: number | null = null
    for (const b of up) if ((free ??= await engineOf(w).room(b.name)) !== null) break
    if ((free ?? Infinity) >= limits.boxRoom) return
    // Not awaited: one that starts holds its turn, and the next look must not wait for it.
    for (const b of up) end(w, b.name, noRoom()).catch(o.complain)
  }

  // A chat's host asks for its images again and again while their project is at work: they stay, with no container too.
  function asked(w: Owner) {
    const now = new Date()
    mkdirSync(join(dir, w), { recursive: true, mode: 0o700 })
    utimesSync(join(dir, w), now, now)
  }
  // What is idle stops, then goes. What is for nothing goes: a workspace that is no more, a build that was cut.
  async function sweep(w: Owner) {
    const e = engineOf(w)
    const there = new Map((await e.boxes()).map((b) => [b.name, b.up]))
    if ([...there.values()].some(Boolean)) awake.add(w)
    const { keepDays } = await allow()
    for (const b of kept(w)) {
      const up = there.get(b.name)
      there.delete(b.name)
      const busy = used(key(w, b.name)),
        gone = !!b.workspace && !o.alive(b.workspace),
        idle = Date.now() - b.at
      if (gone || (!busy && idle > keepDays * Duration.Day)) await remove(w, b.name)
      else if (up && !busy && (idle > (e.idleMs ?? limits.boxIdleMs) || !known.has(key(w, b.name))))
        await e.down(b.name)
    }
    for (const name of there.keys()) if (!held.has(key(w, name))) await remove(w, name)
    if (kept(w).length || [...held.values()].some((h) => h.owner === w)) return
    // The images too, once the last container is gone as long and nobody asked for one: the next one starts from them.
    if (Date.now() - statSync(join(dir, w)).mtimeMs < keepDays * Duration.Day) return
    await e.clear()
    if (!kept(w).length && ![...held.values()].some((h) => h.owner === w))
      rmSync(join(dir, w), { recursive: true, force: true })
  }

  async function rows(): Promise<BoxRow[]> {
    const out: BoxRow[] = []
    for (const w of owners()) {
      const e = engineOf(w),
        there = await e.boxes(),
        up = new Set(there.flatMap((b) => (b.up ? [b.name] : [])))
      const [disk, stats] = await Promise.all([e.disk(), e.stats([...up])])
      const more = (name: string) => ({
        ...(w !== OWN && { machine: w }),
        name,
        from: w === OWN ? '' : (o.nameOf(w) ?? w),
        disk: disk.get(name) ?? 0,
        ...(stats.get(name) ?? { cpu: 0, rss: 0 }),
      })
      for (const { name, project, workspace, sandbox, at } of kept(w)) {
        const state = used(key(w, name)) ? 'run' : up.has(name) ? 'idle' : 'stopped'
        out.push({ ...more(name), project, ...(workspace && { workspace }), sandbox, state, at })
      }
      for (const h of held.values())
        if (h.build && h.owner === w)
          out.push({ ...more(h.name), project: h.project, sandbox: h.sandbox, state: 'build', at: Date.now() })
    }
    return out
  }

  // Each owner on its own: one that fails holds no other up.
  const each = (all: () => Iterable<Owner>, f: (w: Owner) => Promise<void>) => {
    const looking = new Set<Owner>()
    return () => {
      try {
        for (const w of all()) {
          if (looking.has(w)) continue
          looking.add(w)
          void f(w)
            .catch(o.complain)
            .finally(() => looking.delete(w))
        }
      } catch (e) {
        o.complain(e)
      }
    }
  }
  return {
    engineOf,
    allow,
    place,
    check,
    tty,
    room,
    reserve,
    reserveNow,
    diskRoom,
    sizeOf,
    asked,
    remove,
    state,
    endPool,
    async list(refresh?: boolean): Promise<Pick<BoxList, 'engine' | 'limits' | 'boxes'>> {
      const { cpus, memory, ...engine } = await state(refresh)
      return {
        engine,
        limits: boxLimits(o.settings(), { cpus, memory }),
        boxes: engine.state === 'docker' ? [] : await rows(),
      }
    },
    // For the page of this host's human: what it has now, and the pool's commands here.
    async now() {
      const r = await room(),
        n = more(r)
      const runs = [...held.values()].flatMap((h): PoolRun[] =>
        h.cmd ? [{ cmd: h.cmd, from: h.owner === OWN ? '' : (o.nameOf(h.owner) ?? h.owner), at: h.at, ...h.need }] : [],
      )
      return { room: r, runs, ...(n !== undefined && { more: n }) }
    },
    stop: (w: Owner, name: string) =>
      end(w, name, new HostError('refused', 'the human of the host that runs it stopped the command')),
    // The human's: a list may be old, so never one that runs a command.
    async drop(w: Owner, name: string) {
      if (used(key(w, name))) throw new HostError('busy', 'a command runs there: stop it first')
      await remove(w, name)
    },
    start(life: Lifetime) {
      life.every(limits.boxTickMs, each(owners, sweep), { name: 'boxes' })
      life.every(limits.boxTickMs, () => void clearOld().catch(o.complain), { name: 'boxes of the other engine' })
      life.every(
        limits.boxRoomMs,
        each(() => awake, guard),
        { name: 'boxes disk' },
      )
    },
  }
}
export type BoxHost = ReturnType<typeof createBoxHost>
export type Places = { room: () => Promise<PoolRoom>; reserve: BoxHost['reserve']; reserveNow: BoxHost['reserveNow'] }
