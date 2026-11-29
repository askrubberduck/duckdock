import { readFile } from 'node:fs/promises'
import { cpus, freemem, hostname, networkInterfaces, release, totalmem, uptime } from 'node:os'

import { z } from 'zod'

import { ttlCache } from '../cache.ts'
import { type HostGpu, nvidiaSmiGpu } from '../external-schema.ts'
import { type HostLoad, type HostProc, type HostProcs, type HostSystem, LOAD_HISTORY, VERSION } from '../protocol.ts'
import { runFile } from './proc.ts'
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
let prevCpu = snapCpu()

// The host's cpu use (0..1) since the previous read, from os.cpus() tick deltas.
function hostCpuUsage(): number {
  const next = snapCpu(),
    dTotal = next.total - prevCpu.total,
    dBusy = next.busy - prevCpu.busy
  prevCpu = next
  return dTotal > 0 ? Math.max(0, Math.min(1, dBusy / dTotal)) : 0
}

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
async function available(): Promise<number> {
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

async function sampleLoad(): Promise<{ load: HostLoad; rows: ProcRow[] }> {
  const [rows, memAvailable, hostGpu] = await Promise.all([sampleProcs(), available(), gpu()])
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
