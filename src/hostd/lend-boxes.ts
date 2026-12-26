// The environments that this host keeps for others, over all sources (lend-docker.ts makes each one): how many run
// commands at one time, when an idle one stops and when it goes, and what this machine's human sees and ends.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Lifetime } from '../lifetime.ts'
import { HostError, type LendRow, lendLimits, letsIn, type MachineId } from '../protocol.ts'
import { type LendSettings, machineId, parse } from '../settings-schema.ts'
import { lendDocker } from './lend-docker.ts'
import { limits } from './limits.ts'
import { runFile } from './proc.ts'
import { dockerEngine } from './sandbox-docker.ts'
import { orAbort } from './sessions-box.ts'

const DAY_MS = 24 * 3_600_000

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

export function createLendBoxes(o: { home: string; lend: () => LendSettings | undefined; log: (s: string) => void }) {
  const dir = join(o.home, 'lend')
  const lim = () => lendLimits(o.lend())
  const engines = new Map<MachineId, ReturnType<typeof lendDocker>>()
  const engineOf = (source: MachineId) =>
    engines.get(source) ?? engines.set(source, lendDocker({ source, home: o.home })).get(source)!

  const any = dockerEngine({ id: 'lend', engine: '', home: o.home, beside: (n) => n }) // asked of its state alone

  // A file for each environment: what it is for, and by its time the last use. Without one no docker runs here.
  type Box = { machine: MachineId; name: string; project: string; at: number }
  const file = (m: MachineId, name: string) => join(dir, m, `${name}.json`)
  const boxesOf = (m: MachineId): Box[] =>
    readdirSync(join(dir, m)).flatMap((f) => {
      const at = statSync(join(dir, m, f), { throwIfNoEntry: false })?.mtimeMs
      if (at === undefined) return []
      const { project } = JSON.parse(readFileSync(join(dir, m, f), 'utf8')) as { project: string }
      return [{ machine: m, name: f.replace(/\.json$/, ''), project, at }]
    })
  const sources = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return readdirSync(dir).map((m) => parse(machineId, m, 'source'))
  }

  // Those with a place: a command runs in one, or its files go in or out. why: what ended it here.
  type Held = { why?: string; room: ReturnType<typeof setInterval> }
  const held = new Map<string, Held>()
  const key = (m: MachineId, name: string) => `${m}/${name}`
  const freed = new Set<() => void>()
  const known = new Set<string>() // placed by this hostd: in another one a command of the hostd before may run on
  async function end(m: MachineId, name: string, why: string) {
    const h = held.get(key(m, name))
    if (h) h.why ??= why
    await engineOf(m).down(name)
  }
  const full = async (m: MachineId, name: string) => {
    const room = await engineOf(m).room(name)
    if (room === null || room >= limits.sandboxRoom) return
    await end(m, name, 'the disk of the host that runs the command is almost full')
  }

  // One at a time, in the order they came. An idle one stops for the new one.
  let placing: Promise<unknown> = Promise.resolve()
  function place(m: MachineId, name: string, project: string, cut: AbortSignal) {
    const next = placing.then(async () => {
      cut.throwIfAborted()
      if (!lim().battery && (await onBattery()))
        throw new HostError('refused', 'that host runs on its battery, and takes no command then')
      const k = key(m, name)
      while (held.size >= lim().max || held.has(k)) await orAbort(new Promise<void>((r) => freed.add(r)), cut)
      const e = engineOf(m)
      const release = () => {
        clearInterval(held.get(k)?.room)
        held.delete(k)
        const now = new Date()
        if (statSync(file(m, name), { throwIfNoEntry: false })) utimesSync(file(m, name), now, now)
        for (const f of freed) f()
        freed.clear()
      }
      held.set(k, { room: setInterval(() => void full(m, name).catch(() => {}), limits.sandboxRoomMs) })
      try {
        mkdirSync(join(dir, m), { recursive: true, mode: 0o700 })
        writeFileSync(file(m, name), JSON.stringify({ project }))
        for (const s of sources())
          for (const b of await engineOf(s).boxes())
            if (b.up && !(held.has(key(s, b.name)) && known.has(key(s, b.name)))) await engineOf(s).down(b.name)
        known.add(k)
        return { there: (await e.boxes()).some((b) => b.name === name), release }
      } catch (err) {
        release()
        throw err
      }
    })
    placing = next.catch(() => {})
    return next
  }
  // Before and after what runs in one: it has a place, and nothing here ended it.
  function check(m: MachineId, name: string) {
    const h = held.get(key(m, name))
    if (!h) throw new HostError('refused', 'the command has no place on that host')
    if (h.why) throw new HostError('refused', h.why)
  }

  async function remove(m: MachineId, name: string) {
    await engineOf(m).remove(name)
    rmSync(file(m, name), { force: true })
  }
  let swept = false
  async function sweep() {
    const first = !swept
    swept = true
    for (const m of sources()) {
      const e = engineOf(m),
        all = letsIn(o.lend(), m) ? boxesOf(m) : []
      if (!all.length) {
        if ([...held.keys()].some((k) => k.startsWith(`${m}/`))) continue // the next one finds it ended
        await e.clear() // the images too
        rmSync(join(dir, m), { recursive: true, force: true })
        continue
      }
      const up = new Set((await e.boxes()).flatMap((b) => (b.up ? [b.name] : [])))
      for (const { name, at } of all) {
        if (held.has(key(m, name))) continue
        const idle = Date.now() - at
        if (idle > lim().keepDays * DAY_MS) await remove(m, name)
        // first: a hostd that died left what ran in it
        else if (up.has(name) && (first || idle > limits.sandboxIdleMs)) await e.down(name)
      }
    }
  }

  async function list(): Promise<LendRow[]> {
    const rows: LendRow[] = []
    for (const m of sources()) {
      const [there, disk] = await Promise.all([engineOf(m).boxes(), engineOf(m).disk()])
      const from = o.lend()?.from?.find((x) => x.machine === m)?.name ?? m
      for (const { name, project, at } of boxesOf(m)) {
        const state = held.has(key(m, name)) ? 'run' : there.some((b) => b.name === name && b.up) ? 'idle' : 'stopped'
        rows.push({ machine: m, name, from, project, state, at, disk: disk.get(name) ?? 0 })
      }
    }
    return rows
  }

  return {
    engineOf,
    allow: () => ({ ...lim(), network: true }),
    place,
    check,
    full,
    async status() {
      const engine = await any.state()
      return { engine, boxes: engine.state === 'ready' ? await list() : [] }
    },
    list,
    stop: (m: MachineId, name: string) => end(m, name, 'the human of that host stopped the command'),
    // The human's: a list may be old, so never one that runs a command.
    async drop(m: MachineId, name: string) {
      if (held.has(key(m, name))) throw new HostError('busy', 'a command runs there: stop it first')
      await remove(m, name)
    },
    remove,
    sweep: (life: Lifetime) => {
      life.every(limits.sandboxTickMs, () => void sweep().catch((e: Error) => o.log(e.message)), { name: 'lend' })
      life.add(() => {
        for (const h of held.values()) clearInterval(h.room)
      })
    },
  }
}
