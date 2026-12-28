// The containers that commands run in on this host, whoever asks for them: its own chats, or another host's
// (box-serve.ts). How many run at one time, which idle one stops for a new one, when an idle one goes, what ends as the
// disk fills up, and what this machine's human sees and ends. Docker (box-docker.ts) or, on a Mac that has it, Apple's
// container (box-apple.ts) makes each one.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Lifetime } from '../lifetime.ts'
import type { BoxAsk } from '../params-box-schema.ts'
import { boxLimits, type BoxList, type BoxRow, HostError, type MachineId, type WorkspaceId } from '../protocol.ts'
import { type BoxSettings, machineId, parse } from '../settings-schema.ts'
import { appleFits, appleThere, boxApple } from './box-apple.ts'
import { boxDocker } from './box-docker.ts'
import type { BoxEngine } from './box-engine.ts'
import { turns } from './in-turn.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'

const DAY_MS = 24 * 3_600_000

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
  type Held = Kept & { owner: Owner; name: string; build: boolean; why?: HostError }
  const held = new Map<string, Held>()
  const key = (w: Owner, name: string) => `${w} ${name}`
  // One that is up though this hostd gave it no place may still run a command of the hostd before: it stops.
  const known = new Set<string>()
  const freed = new Set<() => void>()
  const awake = new Set<Owner>() // those that may have one up

  // One at a time, in the order they came: one that place stops is not one that another call has just taken. A build
  // comes past max, one at a time.
  const placing = turns<'place' | 'build'>()
  async function placeNow(w: Owner, a: Omit<Extract<BoxAsk, { op: 'place' }>, 'op'>, signal: AbortSignal) {
    const { name, project, sandbox, build = false } = a
    signal.throwIfAborted()
    if (w !== OWN && !o.settings()?.battery && (await onBattery()))
      throw new HostError('refused', 'that host runs on its battery, and takes no command then')
    const k = key(w, name),
      { max } = await allow()
    const same = () => [...held.values()].filter((h) => h.build === build).length
    while (same() >= (build ? 1 : max) || held.has(k)) await orAbort(new Promise<void>((r) => freed.add(r)), signal)
    signal.throwIfAborted()
    const workspace = w === OWN ? (a.workspace as WorkspaceId | undefined) : undefined
    const it: Kept = { project, sandbox, ...(workspace && { workspace }) }
    const mine: Held = { ...it, owner: w, name, build }
    held.set(k, mine)
    awake.add(w)
    const release = () => {
      if (held.get(k) !== mine) return
      held.delete(k)
      const now = new Date()
      if (timeOf(w, name) !== undefined) utimesSync(file(w, name), now, now)
      for (const f of freed) f()
      freed.clear()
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
          else if (!held.has(own)) idle.push({ owner: x, name: b.name, at: timeOf(x, b.name) ?? 0 })
        }
      idle.sort((x, y) => x.at - y.at)
      if (!build)
        for (const b of idle.slice(0, Math.max(0, idle.length + same() - max))) await engineOf(b.owner).down(b.name)
      known.add(k)
      // a build has none: whatever cuts it, the sweep finds a container that is for nothing
      if (!build) writeFileSync(file(w, name), JSON.stringify(it))
      return { there, release }
    } catch (e) {
      release()
      throw e
    }
  }
  // there: the container is there already. The caller calls release, once it has it.
  async function place(w: Owner, a: Parameters<typeof placeNow>[1], signal: AbortSignal) {
    const got = placing(a.build ? 'build' : 'place', () => placeNow(w, a, signal))
    try {
      return await orAbort(got, signal)
    } catch (e) {
      got.then(
        (x) => x.release(),
        () => {},
      )
      throw e
    }
  }

  // Before and after what runs in one: it has a place, and nothing here ended it.
  function check(w: Owner, name: string) {
    const h = held.get(key(w, name))
    if (!h) throw new HostError('refused', 'the command has no place on that host')
    if (h.why) throw h.why
    return h
  }
  async function end(w: Owner, name: string, why: HostError) {
    const h = held.get(key(w, name))
    if (h) h.why ??= why
    await engineOf(w).down(name)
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
  async function room(w: Owner, name: string) {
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

  // What is idle stops, then goes. What is for nothing goes: a workspace that is no more, a build that was cut.
  async function sweep(w: Owner) {
    const e = engineOf(w)
    const there = new Map((await e.boxes()).map((b) => [b.name, b.up]))
    if ([...there.values()].some(Boolean)) awake.add(w)
    const { keepDays } = await allow()
    for (const b of kept(w)) {
      const up = there.get(b.name)
      there.delete(b.name)
      const busy = held.has(key(w, b.name)),
        gone = !!b.workspace && !o.alive(b.workspace),
        idle = Date.now() - b.at
      if (gone || (!busy && idle > keepDays * DAY_MS)) await remove(w, b.name)
      else if (up && !busy && (idle > (e.idleMs ?? limits.boxIdleMs) || !known.has(key(w, b.name))))
        await e.down(b.name)
    }
    for (const name of there.keys()) if (!held.has(key(w, name))) await remove(w, name)
    if (kept(w).length || [...held.values()].some((h) => h.owner === w)) return
    // The images too, once the last container is gone as long: the next one starts from them.
    if (Date.now() - statSync(join(dir, w)).mtimeMs < keepDays * DAY_MS) return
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
        const state = held.has(key(w, name)) ? 'run' : up.has(name) ? 'idle' : 'stopped'
        out.push({ ...more(name), project, ...(workspace && { workspace }), sandbox, state, at })
      }
      for (const h of held.values())
        if (h.build && h.owner === w)
          out.push({ ...more(h.name), project: h.project, sandbox: true, state: 'build', at: Date.now() })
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
    room,
    remove,
    state,
    async list(refresh?: boolean): Promise<Pick<BoxList, 'engine' | 'limits' | 'boxes'>> {
      const { cpus, memory, ...engine } = await state(refresh)
      return {
        engine,
        limits: boxLimits(o.settings(), { cpus, memory }),
        boxes: engine.state === 'docker' ? [] : await rows(),
      }
    },
    stop: (w: Owner, name: string) =>
      end(w, name, new HostError('refused', 'the human of the host that runs it stopped the command')),
    // The human's: a list may be old, so never one that runs a command.
    async drop(w: Owner, name: string) {
      if (held.has(key(w, name))) throw new HostError('busy', 'a command runs there: stop it first')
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
