// The containers that commands run in on this host, whoever asks for them: how many run at one time, which idle one
// stops for a new one, when an idle one goes, and what ends as the disk fills up. The chats' sandboxes
// (sessions-sandbox.ts) and what this host keeps for others (lend-boxes.ts) each have one, with limits of their own.
// on: the engine that a container is on, a sandbox's by its address, another host's by that host.
import { statSync, utimesSync } from 'node:fs'

import type { Lifetime } from '../lifetime.ts'
import { HostError } from '../protocol.ts'
import { turns } from './in-turn.ts'
import { limits } from './limits.ts'
import type { SandboxBox, SandboxEngine } from './sandbox-docker.ts'

type Box = Pick<SandboxBox, 'name' | 'up' | 'workspace'>

// p, or signal's abort before it: what p does goes on.
const orAbort = <T>(p: Promise<T>, signal: AbortSignal) =>
  new Promise<T>((done, fail) => {
    const end = () => fail(signal.reason as Error)
    if (signal.aborted) end()
    signal.addEventListener('abort', end, { once: true })
    p.then(done, fail).finally(() => signal.removeEventListener('abort', end))
  })

export function createBoxHost<K extends string>(o: {
  engine: (on: K) => Pick<SandboxEngine, 'boxes' | 'down' | 'room'>
  engines?: () => K[] // the others whose idle ones stop for a new one
  file: (on: K, name: string) => string // a container's record: its time is the last use
  max: () => number
  keepMs: () => number // one without a command so long goes
  noRoom: string
  // One that is up though this hostd gave it no place may still run a command of the hostd before: it stops.
  strangers: 'stop' | 'keep'
  builds?: (b: Box) => boolean // it makes an image: it takes no place and nothing stops it but its maker
  under?: (on: K) => { ctl: AbortController }[] // what else a full disk ends
  may?: () => Promise<void> // throws if the host takes no command now
  stop: (on: K, b: Box) => Promise<void> // out of place's own turn, so it can wait for the container's
  drop: (on: K, b: Box) => Promise<void> // with its record
  complain: (e: unknown) => void
}) {
  const boot = Date.now()
  const key = (on: K, name: string) => `${on} ${name}`
  const fileTime = (on: K, name: string) => statSync(o.file(on, name), { throwIfNoEntry: false })?.mtimeMs
  const usedAt = (on: K, name: string) => fileTime(on, name) ?? boot

  // Those with a place: a command runs in one, or its files go in or out. why: what ended it here.
  const held = new Map<string, { on: K; why?: HostError }>()
  const known = new Set<string>()
  const stranger = (k: string) => o.strangers === 'stop' && !known.has(k)
  const freed = new Set<() => void>()

  // One at a time, in the order they came: one that place stops is not one that another call has just taken.
  const placing = turns<'place'>()
  async function placeNow(on: K, name: string, signal: AbortSignal) {
    signal.throwIfAborted()
    await o.may?.()
    const k = key(on, name)
    while (held.size >= o.max() || held.has(k)) await orAbort(new Promise<void>((r) => freed.add(r)), signal)
    signal.throwIfAborted()
    const mine = { on }
    held.set(k, mine)
    awake.add(on)
    const release = () => {
      if (held.get(k) !== mine) return
      held.delete(k)
      const now = new Date()
      if (fileTime(on, name) !== undefined) utimesSync(o.file(on, name), now, now)
      for (const f of freed) f()
      freed.clear()
    }
    try {
      let there = false
      const idle: { on: K; name: string; at: number }[] = []
      for (const x of new Set([on, ...(o.engines?.() ?? [])]))
        for (const b of await o.engine(x).boxes()) {
          const own = key(x, b.name)
          if (own === k) there = true
          if (!b.up || o.builds?.(b)) continue
          if (stranger(own)) await o.engine(x).down(b.name)
          else if (!held.has(own)) idle.push({ on: x, name: b.name, at: usedAt(x, b.name) })
        }
      idle.sort((a, b) => a.at - b.at)
      for (const b of idle.slice(0, Math.max(0, idle.length + held.size - o.max()))) await o.engine(b.on).down(b.name)
      known.add(k)
      return { there, release }
    } catch (e) {
      release()
      throw e
    }
  }
  // there: the container is there already. The caller calls release, once it has it.
  async function place(on: K, name: string, signal: AbortSignal) {
    const got = placing('place', () => placeNow(on, name, signal))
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
  function check(on: K, name: string) {
    const h = held.get(key(on, name))
    if (!h) throw new HostError('refused', 'the command has no place on that host')
    if (h.why) throw h.why
  }
  async function end(on: K, b: Box, why: HostError) {
    const h = held.get(key(on, b.name))
    if (h) h.why ??= why
    await o.stop(on, b)
  }

  // The disk under them. No limit of Docker's holds what a container writes on each filesystem, so this looks as one
  // starts and while one is up, and stops them all in time. An idle one counts: what a command left in the background
  // still writes.
  const awake = new Set<K>() // the engines that may have one up
  const low = async (on: K, name: string) => ((await o.engine(on).room(name)) ?? Infinity) < limits.sandboxRoom
  const noRoom = () => new HostError('refused', o.noRoom)
  // One that is just up: it stops again if the disk is almost full.
  async function started(on: K, name: string) {
    if (!(await low(on, name))) return
    await o.engine(on).down(name)
    throw noRoom()
  }
  const under = (on: K) => o.under?.(on) ?? []
  const busy = (on: K) => under(on).length > 0 || [...held.values()].some((h) => h.on === on)
  async function guardOne(on: K) {
    const e = o.engine(on)
    const up = (await e.boxes()).filter((b) => b.up)
    if (!up.length && !busy(on)) return void awake.delete(on)
    // One disk under all: the first that answers tells it.
    let room: number | null = null
    for (const b of up) if ((room ??= await e.room(b.name)) !== null) break
    if ((room ?? Infinity) >= limits.sandboxRoom) return
    for (const x of under(on)) x.ctl.abort(noRoom())
    // Not awaited: a turn may hold an image's pull for minutes, and the next look must not wait for it.
    for (const b of up) if (!o.builds?.(b)) end(on, b, noRoom()).catch(o.complain)
  }

  // What is idle stops, then goes. fate, asked at its turn: what it was for is gone, or its maker ends it itself.
  async function age(on: K, boxes: Box[], fate: (b: Box) => 'gone' | 'leave' | undefined = () => undefined) {
    for (const b of boxes) {
      if (b.up) awake.add(on)
      const k = key(on, b.name),
        f = fate(b)
      if (f === 'leave' || (f !== 'gone' && held.has(k))) continue
      const idle = Date.now() - usedAt(on, b.name)
      if (f === 'gone' || idle > o.keepMs()) await o.drop(on, b)
      else if (b.up && (stranger(k) || idle > limits.sandboxIdleMs)) await o.stop(on, b)
    }
  }

  // Each engine on its own: one that does not answer holds no other up.
  const each = (all: () => Iterable<K>, f: (on: K) => Promise<void>, failed?: (on: K) => unknown) => {
    const looking = new Set<K>()
    return () => {
      try {
        for (const on of all()) {
          if (looking.has(on)) continue
          looking.add(on)
          void f(on)
            .catch((e) => {
              failed?.(on)
              o.complain(e)
            })
            .finally(() => looking.delete(on))
        }
      } catch (e) {
        o.complain(e)
      }
    }
  }
  return {
    place,
    check,
    end,
    age,
    started,
    low,
    noRoom,
    busy,
    holds: (on: K, name: string) => held.has(key(on, name)),
    // sweep: one engine's look at what is idle, by age.
    start(life: Lifetime, name: string, all: () => K[], sweep: (on: K) => Promise<void>) {
      life.every(limits.sandboxTickMs, each(all, sweep), { name })
      const guard = each(
        () => awake,
        guardOne,
        (on) => busy(on) || awake.delete(on), // no answer: the sweep brings it back
      )
      life.every(limits.sandboxRoomMs, guard, { name: `${name} disk` })
    },
  }
}
