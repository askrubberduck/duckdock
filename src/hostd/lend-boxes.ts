// The environments that this host keeps for others, over all sources (lend-docker.ts makes each one): whom each is for,
// and what this machine's human sees and ends. How many run at one time and when one goes is box-host.ts'.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Lifetime } from '../lifetime.ts'
import { HostError, type LendRow, lendLimits, letsIn, type MachineId } from '../protocol.ts'
import { type LendSettings, machineId, parse } from '../settings-schema.ts'
import { createBoxHost } from './box-host.ts'
import { lendDocker } from './lend-docker.ts'
import { runFile } from './proc.ts'
import { dockerEngine } from './sandbox-docker.ts'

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

  const host = createBoxHost<MachineId>({
    engine: engineOf,
    engines: sources,
    file,
    max: () => lim().max,
    keepMs: () => lim().keepDays * DAY_MS,
    noRoom: 'the disk of the host that runs the command is almost full',
    strangers: 'stop',
    async may() {
      if (!lim().battery && (await onBattery()))
        throw new HostError('refused', 'that host runs on its battery, and takes no command then')
    },
    stop: (m, b) => engineOf(m).down(b.name),
    drop: (m, b) => remove(m, b.name),
    complain: (e) => o.log((e as Error).message),
  })
  async function place(m: MachineId, name: string, project: string, cut: AbortSignal) {
    const got = await host.place(m, name, cut)
    try {
      mkdirSync(join(dir, m), { recursive: true, mode: 0o700 })
      writeFileSync(file(m, name), JSON.stringify({ project }))
      return got
    } catch (e) {
      got.release()
      throw e
    }
  }

  async function remove(m: MachineId, name: string) {
    await engineOf(m).remove(name)
    rmSync(file(m, name), { force: true })
  }
  async function sweep(m: MachineId) {
    const e = engineOf(m),
      all = letsIn(o.lend(), m) ? boxesOf(m) : []
    if (!all.length) {
      if (host.busy(m)) return // the next one finds it ended
      await e.clear() // the images too
      rmSync(join(dir, m), { recursive: true, force: true })
      return
    }
    const up = new Set((await e.boxes()).flatMap((b) => (b.up ? [b.name] : [])))
    await host.age(
      m,
      all.map(({ name }) => ({ name, up: up.has(name), workspace: null })),
    )
  }

  async function list(): Promise<LendRow[]> {
    const rows: LendRow[] = []
    for (const m of sources()) {
      const [there, disk] = await Promise.all([engineOf(m).boxes(), engineOf(m).disk()])
      const from = o.lend()?.from?.find((x) => x.machine === m)?.name ?? m
      for (const { name, project, at } of boxesOf(m)) {
        const state = host.holds(m, name) ? 'run' : there.some((b) => b.name === name && b.up) ? 'idle' : 'stopped'
        rows.push({ machine: m, name, from, project, state, at, disk: disk.get(name) ?? 0 })
      }
    }
    return rows
  }

  return {
    engineOf,
    allow: () => ({ ...lim(), network: true }),
    place,
    check: host.check,
    started: host.started,
    async status() {
      const engine = await any.state()
      return { engine, boxes: engine.state === 'ready' ? await list() : [] }
    },
    list,
    stop: (m: MachineId, name: string) =>
      host.end(
        m,
        { name, up: true, workspace: null },
        new HostError('refused', 'the human of that host stopped the command'),
      ),
    // The human's: a list may be old, so never one that runs a command.
    async drop(m: MachineId, name: string) {
      if (host.holds(m, name)) throw new HostError('busy', 'a command runs there: stop it first')
      await remove(m, name)
    },
    remove,
    sweep: (life: Lifetime) => host.start(life, 'lend', sources, sweep),
  }
}
