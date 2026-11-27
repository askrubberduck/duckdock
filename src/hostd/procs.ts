import { readdir, readFile } from 'node:fs/promises'
import { basename } from 'node:path'

import { ttlCache } from '../cache.ts'
import type { HostProc } from '../protocol.ts'
import { runFile } from './proc.ts'

export type ProcRow = { pid: number; ppid: number; name: string; cpu: number; rss: number }

// ponytail: CLK_TCK 100 and 4 KiB pages assumed; read getconf if a host differs.
const TICK = 100,
  PAGE = 4096
// Linux: the cpu ticks each pid had at the last sample, and when.
let prev = { at: 0, ticks: new Map<number, number>() }

async function linux(): Promise<ProcRow[]> {
  const at = performance.now(),
    ticks = new Map<number, number>()
  // async reads: the whole system's pids, a sync read each would stall hostd's event loop
  const rows = (
    await Promise.all(
      (await readdir('/proc')).map(async (d) => {
        if (!/^\d+$/.test(d)) return []
        const s = await readFile(`/proc/${d}/stat`, 'utf8').catch(() => null)
        if (!s) return []
        const f = s.split(') ').at(-1)!.split(' '), // the fields after the command, from the state on
          pid = Number(d)
        ticks.set(pid, Number(f[11]) + Number(f[12])) // utime + stime
        return [{ pid, ppid: Number(f[1]), name: '', cpu: 0, rss: Number(f[21]) * PAGE }]
      }),
    )
  ).flat()
  const s = (at - prev.at) / 1000
  // a reused pid can have fewer ticks than the one before it
  for (const r of rows) r.cpu = Math.max(0, ((ticks.get(r.pid)! - (prev.ticks.get(r.pid) ?? 0)) / TICK / s) * 100)
  prev = { at, ticks }
  return rows
}

// macOS: ps's %cpu is the kernel's recent average, rss in KiB; comm is the full path, the last column.
async function darwin(): Promise<ProcRow[]> {
  // LC_ALL=C: a locale's decimal comma would break the %cpu column
  const r = await runFile(['ps', '-A', '-o', 'pid=,ppid=,rss=,%cpu=,comm='], {
    env: { LC_ALL: 'C' },
    timeoutMs: 10_000,
  })
  if (r.code !== 0) throw new Error(`ps failed: ${r.stderr.trim()}`)
  return r.stdout.split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*\S)/.exec(l)
    return m ? [{ pid: +m[1]!, ppid: +m[2]!, rss: +m[3]! * 1024, cpu: +m[4]!, name: basename(m[5]!) }] : []
  })
}

// root and its descendants by ppid, root first, each parent before its children.
function treeOf<R extends { pid: number; ppid: number }>(rows: R[], root: number): R[] {
  const kids = Map.groupBy(rows, (r) => r.ppid)
  const out = rows.filter((r) => r.pid === root)
  for (let i = 0; i < out.length; i++) out.push(...(kids.get(out[i]!.pid) ?? []))
  return out
}

async function sample(): Promise<ProcRow[]> {
  if (process.platform === 'darwin') return treeOf(await darwin(), process.pid)
  if (performance.now() - prev.at > 5000) {
    await linux() // no recent sample: the cpu takes a short one first
    await Bun.sleep(250)
  }
  const rows = treeOf(await linux(), process.pid)
  // comm is cut at 15 chars: the name is argv[0]'s basename
  for (const r of rows)
    r.name = basename((await readFile(`/proc/${r.pid}/cmdline`, 'utf8').catch(() => '')).split('\0')[0] || '?')
  return rows
}

// One sample a second at most: host.system, host.procs and multiple clients share it.
const cache = ttlCache<ReturnType<typeof sample>>(1000, 1)
export const sampleProcs = () => cache.once('procs', false, sample)

export function ownTotals(rows: ProcRow[], cores: number) {
  const cpuSum = rows.reduce((n, r) => n + r.cpu, 0)
  return {
    ownCpu: Math.min(1, Math.max(0, cpuSum / (cores * 100))),
    ownMem: rows.reduce((n, r) => n + r.rss, 0),
  }
}

export function buildProcs(
  rows: ProcRow[],
  cores: number,
  sessions: ReadonlyMap<number, NonNullable<HostProc['session']>>,
  scripts: ReadonlyMap<number, NonNullable<HostProc['script']>>,
): HostProc[] {
  return rows.map((r) => {
    const session = sessions.get(r.pid),
      script = scripts.get(r.pid)
    return {
      ...r,
      cpu: Math.min(100, Math.round((r.cpu / cores) * 10) / 10),
      ...(session && { session }),
      ...(script && { script }),
    }
  })
}
