// The load of this host (CPU, memory, GPU, disks, network), read and kept as a history.
import { existsSync } from 'node:fs'
import { readFile, statfs } from 'node:fs/promises'
import { cpus, freemem, hostname, networkInterfaces, release, totalmem, uptime } from 'node:os'

import { z } from 'zod'

import { ttlCache } from '../lib/cache.ts'
import { Duration } from '../lib/time.ts'
import { runFile } from '../node/proc.ts'
import {
  type HostDisk,
  type HostLoad,
  type HostProc,
  type HostProcs,
  type HostSystem,
  LOAD_HISTORY,
  VERSION,
} from '../protocol.ts'
import { type HostGpu, nvidiaSmiGpu } from '../schema/external/external.ts'
import { buildProcs, ownTotals, sampleProcs, type ProcRow } from './procs.ts'

const startedAt = Date.now()
let osName: Promise<string> | undefined

function snapCpu() {
  let busy = 0,
    total = 0
  for (const c of cpus()) {
    const t = c.times
    const b = t.user + t.nice + t.sys + t.irq
    busy += b
    total += b + t.idle
  }
  return { busy, total }
}
// The host's cpu use (0..1) since this reader's previous read, from os.cpus() tick deltas.
export function cpuMeter() {
  let prev = snapCpu()
  return () => {
    const next = snapCpu(),
      dTotal = next.total - prev.total,
      dBusy = next.busy - prev.busy
    prev = next
    return dTotal > 0 ? Math.max(0, Math.min(1, dBusy / dTotal)) : 0
  }
}
const hostCpuUsage = cpuMeter()

async function readOs(): Promise<string> {
  if (process.platform === 'darwin') {
    const r = await runFile(['sw_vers', '-productVersion'], { timeoutMs: 5000 }).catch(() => null)
    return `macOS ${r?.stdout.trim() || release()}`
  }
  const f = await readFile('/etc/os-release', 'utf8').catch(() => '')
  return f.match(/^PRETTY_NAME="?([^"\n]*)"?$/m)?.[1] || process.platform
}

// Linux counts reclaimable cache in MemAvailable; macOS's free pages alone look near zero, so its inactive and
// speculative pages (dropped on demand) count too.
export async function available(): Promise<number> {
  if (process.platform === 'linux') {
    const kb = (await readFile('/proc/meminfo', 'utf8').catch(() => '')).match(/^MemAvailable:\s+(\d+) kB/m)?.[1]
    if (kb) return Number(kb) * 1024
  }
  if (process.platform === 'darwin') {
    const r = await runFile(['vm_stat'], { timeoutMs: 5000 }).catch(() => null)
    const page = Number(r?.stdout.match(/page size of (\d+) bytes/)?.[1])
    const n = (k: string) => Number(r?.stdout.match(new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'm'))?.[1] ?? 0)
    if (page) return (n('free') + n('inactive') + n('speculative')) * page
  }
  return freemem()
}

// Link-local IPv6 (fe80::) says nothing a reader can use; IPv4 sorts first.
const ips = () =>
  Object.entries(networkInterfaces())
    .flatMap(([iface, as]) =>
      (as ?? [])
        .filter((a) => !a.internal && !a.address.startsWith('fe80:'))
        .map((a) => ({ iface, address: a.address, v4: a.family === 'IPv4' })),
    )
    .sort((a, b) => Number(b.v4) - Number(a.v4))
    .map(({ iface, address }) => ({ iface, address }))

// nvidia-smi's CSV, a line a GPU, as one. null: no GPU, or a line it can't read ([N/A]).
export function parseNvidiaSmi(out: string): HostGpu | null {
  const lines = out.trim().split('\n').filter(Boolean)
  const gs = z.array(nvidiaSmiGpu).safeParse(lines.map((l) => l.split(',').map((x) => x.trim()))).data
  if (!gs?.length) return null
  const sum = (k: 'util' | 'memUsed' | 'memTotal') => gs.reduce((a, g) => a + g[k], 0)
  return {
    model: gs.length > 1 ? `${gs.length} × ${gs[0]!.model}` : gs[0]!.model,
    util: sum('util') / gs.length,
    memUsed: sum('memUsed'),
    memTotal: sum('memTotal'),
  }
}

let noSmi = process.platform !== 'linux' // macOS has no NVIDIA GPU; on Linux, set once nvidia-smi is missing
async function gpu(): Promise<HostGpu | null> {
  if (noSmi) return null
  const q = '--query-gpu=name,utilization.gpu,memory.used,memory.total'
  const r = await runFile(['nvidia-smi', q, '--format=csv,noheader,nounits'], { timeoutMs: 5000 }).catch(() => null)
  if (r?.code === 127) noSmi = true
  return r?.code === 0 ? parseNvidiaSmi(r.stdout) : null
}

const mac = process.platform === 'darwin'
const text = async (file: string, argv: string[]) => {
  if (!mac) return readFile(file, 'utf8').catch(() => '')
  const r = await runFile(argv, { timeoutMs: 5000 }).catch(() => null)
  return r?.code === 0 ? r.stdout : ''
}

// Where the local file systems are mounted, / first, one mount for each device: a bind mount repeats its device, and an
// APFS container's volumes share their space. Network ones stay out: statfs hangs while their server is down.
export function parseMounts(out: string, darwin: boolean): string[] {
  const at = new Map<string, string>()
  const rows = out.split('\n').flatMap((l) => {
    const m = l.match(darwin ? /^(\S+) on (.+) \((.*)\)$/ : /^(\S+) (\S+) /)
    if (!m) return []
    // Linux writes a space in a path as \040
    const mount = darwin ? m[2]! : m[2]!.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)))
    return [{ dev: m[1]!, mount, flags: m[3] ?? '' }]
  })
  for (const { dev, mount, flags } of rows.sort((a, b) => (a.mount < b.mount ? -1 : 1))) {
    // macOS: the system's own volumes and simulator images are elsewhere; a read-only one is an opened disk image
    const shown = darwin
      ? dev.startsWith('/dev/') && mount.startsWith('/Volumes/') && !/\bread-only\b/.test(flags)
      : /^\/dev\/(?!loop)/.test(dev) && !mount.startsWith('/etc/') // a container's bind-mounted files
    const key = flags.startsWith('apfs') ? dev.replace(/(disk\d+)s.*$/, '$1') : dev
    if ((mount === '/' || shown) && !at.has(key)) at.set(key, mount)
  }
  return [...at.values()]
}
const mounted = ttlCache<Promise<string[]>>(Duration.Minute, 1) // a disk comes and goes rarely
async function disks(): Promise<HostDisk[]> {
  const mounts = await mounted.once('mounts', false, async () =>
    parseMounts(await text('/proc/self/mounts', ['mount']), mac),
  )
  if (!mounts.length) mounted.delete('mounts') // a failed read
  const all = await Promise.all(
    mounts.map(async (mount) => {
      const s = await statfs(mount).catch(() => null)
      // ext4 keeps blocks for root: neither used nor free, as in df's share
      return s?.blocks ? [{ mount, total: (s.blocks - s.bfree + s.bavail) * s.bsize, free: s.bavail * s.bsize }] : []
    }),
  )
  return all.flat()
}

// Bytes in and out since the boot. null: nothing to count.
type Bytes = [number, number]
const sumBytes = (xs: Bytes[]): Bytes | null =>
  xs.length ? xs.reduce<Bytes>(([a, b], [x, y]) => [a + x, b + y], [0, 0]) : null

// Linux's /proc/diskstats: partitions, dm and md count the bytes of their disk again, so only what physical says is one.
export const parseDiskstats = (out: string, physical: (name: string) => boolean) =>
  sumBytes(
    out.split('\n').flatMap((l): Bytes[] => {
      const f = l.trim().split(/\s+/)
      return f.length > 9 && physical(f[2]!) ? [[Number(f[5]) * 512, Number(f[9]) * 512]] : [] // its sector is always 512
    }),
  )
// macOS's ioreg, a block a driver with its media's name below: a disk image's bytes are its disk's too.
export const parseIoreg = (out: string) =>
  sumBytes(
    out.split(/^\+-o /m).flatMap((b): Bytes[] => {
      const n = (k: string) => b.match(new RegExp(`"Bytes \\(${k}\\)"=(\\d+)`))?.[1]
      const read = n('Read'),
        write = n('Write')
      return read && write && !/disk image media/i.test(b) ? [[Number(read), Number(write)]] : []
    }),
  )
export const parseNetDev = (out: string, physical: (name: string) => boolean) =>
  sumBytes(
    out.split('\n').flatMap((l): Bytes[] => {
      const [name = '', rest] = l.split(':')
      const f = rest?.trim().split(/\s+/)
      return f && physical(name.trim()) ? [[Number(f[0]), Number(f[8])]] : []
    }),
  )
// macOS's netstat -ibn: an interface's <Link#> row counts it whole; its address may be missing, so from the end.
export const parseNetstat = (out: string) =>
  sumBytes(
    out.split('\n').flatMap((l): Bytes[] => {
      const f = l.trim().split(/\s+/)
      return /^en\d+\*?$/.test(f[0]!) && f[2]?.startsWith('<Link#') ? [[Number(f.at(-5)), Number(f.at(-2))]] : []
    }),
  )

// A reader of bytes/s since its previous read; null on the first one and after a failed one.
function rates(read: () => Promise<Bytes | null>) {
  let prev: { at: number; n: Bytes } | null = null
  return async (): Promise<Bytes | null> => {
    const n = await read(),
      was = prev,
      at = performance.now()
    prev = n && { at, n }
    if (!n || !was) return null
    const per = (i: 0 | 1) => Math.max(0, ((n[i] - was.n[i]) * 1000) / (at - was.at)) // less: a disk or interface went
    return [per(0), per(1)]
  }
}
const ioRate = rates(async () => {
  const out = await text('/proc/diskstats', ['ioreg', '-rc', 'IOBlockStorageDriver', '-w0', '-d2'])
  return mac ? parseIoreg(out) : parseDiskstats(out, (x) => existsSync(`/sys/block/${x}/device`))
})
const netRate = rates(async () => {
  const out = await text('/proc/net/dev', ['netstat', '-ibn'])
  const card = (x: string) => existsSync(`/sys/class/net/${x}/device`)
  // a card under another card (Azure's VF): the upper one counts its bytes too
  return mac ? parseNetstat(out) : parseNetDev(out, (x) => card(x) && !card(`${x}/master`))
})

async function sampleLoad(): Promise<{ load: HostLoad; rows: ProcRow[] }> {
  const [rows, memAvailable, hostGpu, fs, io, net] = await Promise.all([
    sampleProcs(),
    available(),
    gpu(),
    disks(),
    ioRate(),
    netRate(),
  ])
  const cpuUsage = hostCpuUsage(),
    cores = cpus().length,
    c0 = cpus()[0]
  return {
    rows,
    load: {
      cpus: cores,
      cpuModel: c0?.model.trim() ?? '',
      cpuSpeed: c0?.speed ?? 0,
      cpuUsage,
      ...ownTotals(rows, cores),
      memTotal: totalmem(),
      memAvailable,
      gpu: hostGpu,
      ...(fs.length && { disks: fs }),
      ...(io && { io: { read: io[0], write: io[1] } }),
      ...(net && { net: { rx: net[0], tx: net[1] } }),
    },
  }
}

// One sample a second at most: host.system, host.procs and their clients share it; Linux's cpu needs a gap.
const loads = ttlCache<ReturnType<typeof sampleLoad>>(1000, 1)
const readLoad = () => loads.once('load', false, sampleLoad)

// The last LOAD_HISTORY loads, oldest first, while a client asks for them (on): a reader that opens shows a spark at
// once. Off, nothing is sampled and the history goes: a later one would show a gap as a step.
const hist: HostLoad[] = []
export async function sampleHist(on: boolean): Promise<HostLoad | null> {
  if (!on) return ((hist.length = 0), null)
  const { load } = await readLoad()
  hist.push(load)
  if (hist.length > LOAD_HISTORY) hist.shift()
  return load
}

export async function hostSystem(): Promise<HostSystem> {
  const [os, { load }] = await Promise.all([(osName ??= readOs()), readLoad()])
  return {
    ...load,
    hist: [...hist],
    hostname: hostname(),
    os,
    kernel: release(),
    arch: process.arch,
    uptimeS: Math.round(uptime()),
    ips: ips(),
    hostd: { version: VERSION, pid: process.pid, startedAt },
  }
}

export async function hostProcs(
  sessions: ReadonlyMap<number, NonNullable<HostProc['session']>>,
  scripts: ReadonlyMap<number, NonNullable<HostProc['script']>>,
): Promise<HostProcs> {
  const { load, rows } = await readLoad()
  return { procs: buildProcs(rows, load.cpus, sessions, scripts), load, hist: [...hist] }
}
