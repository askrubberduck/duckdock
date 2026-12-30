// A host's load as both frontends show it: levels, rows and history cells.
import { t, tn } from '../i18n/index.ts'
import type { HostLoad, HostSystem } from '../protocol.ts'
import { heatAt } from './agents/models.ts'
import { span } from './format.ts'

export type LoadLevel = 'ok' | 'warn' | 'err'
type LoadCell = 'own' | 'all' | 'half' | 'off'
interface LoadRow {
  key: 'cpu' | 'mem' | 'gpu'
  ownText: string | null // null for GPU -> renders "—"
  ownShare: number // 0..1
  allText: string
  allShare: number // 0..1
  level: LoadLevel // err: HOT
  spec: string
}

// One owner of host load thresholds across resources, settings and factory: <50% ok, 50-79% warn, >=80% err (HOT).
const LOAD_AT = [50, 80] as const
// A disk's: half full is normal, and a full one stops the work.
export const DISK_AT = [80, 90] as const
type LoadAt = readonly [number, number]
const loadLevel = (share: number, at: LoadAt = LOAD_AT): LoadLevel =>
  share * 100 >= at[1] ? 'err' : share * 100 >= at[0] ? 'warn' : 'ok'

const T = 2 ** 40,
  G = 2 ** 30,
  M = 2 ** 20
// Compact bytes for locked 5-char columns: 1.15G, 18.4G, 128G, 640M, 1.8T.
function compactMem(b: number) {
  if (b >= 1000 * G) return `${(b / T).toFixed(1)}T`
  if (b >= 100 * G) return `${Math.round(b / G)}G`
  if (b >= 10 * G) return `${(b / G).toFixed(1)}G`
  if (b >= G) return `${(b / G).toFixed(2)}G`
  return `${Math.round(b / M)}M`
}
const compactCap = (b: number) => `${Math.round(b / G)}G`
const pct = (x: number) => `${Math.round(x * 100)}%`

const cpuSpec = (s: Pick<HostLoad, 'cpus' | 'cpuModel' | 'cpuSpeed'>) =>
  [s.cpuModel, ...(s.cpuSpeed >= 100 ? [`${(s.cpuSpeed / 1000).toFixed(1)} GHz`] : []), tn('procs.cores', s.cpus)]
    .filter(Boolean)
    .join(' · ')

const row = (r: Omit<LoadRow, 'level'>): LoadRow => ({ ...r, level: loadLevel(r.allShare) })

// One owner of the CPU / MEM / GPU rows shared by Resources, Factory › Hosts, Settings › System and TUI. Overall shows
// what the host measured, even below duckdock's own: ps averages its cpu over time, rss counts shared pages again.
export function loadRows(s: HostLoad): LoadRow[] {
  const allCpu = s.cpuUsage,
    usedMem = s.memTotal - s.memAvailable,
    share = (b: number) => (s.memTotal ? Math.min(1, b / s.memTotal) : 0)
  return [
    row({
      key: 'cpu',
      ownText: pct(s.ownCpu),
      ownShare: s.ownCpu,
      allText: pct(allCpu),
      allShare: allCpu,
      spec: cpuSpec(s),
    }),
    row({
      key: 'mem',
      ownText: compactMem(s.ownMem),
      ownShare: share(s.ownMem),
      allText: compactMem(usedMem),
      allShare: share(usedMem),
      spec: compactCap(s.memTotal),
    }),
    ...(s.gpu
      ? [
          row({
            key: 'gpu',
            ownText: null,
            ownShare: 0,
            allText: pct(s.gpu.util),
            allShare: s.gpu.util,
            spec: `${s.gpu.model} · ${(s.gpu.memUsed / G).toFixed(1)}/${compactCap(s.gpu.memTotal)}`,
          }),
        ]
      : []),
  ]
}

// A row for each of the host's disks, / first. No history: a disk fills too slowly for a spark.
export const diskRows = (s: HostLoad) =>
  (s.disks ?? []).map(({ mount, total, free }) => {
    const share = total ? 1 - free / total : 0
    return {
      mount,
      allText: compactMem(total - free),
      allShare: share,
      level: loadLevel(share, DISK_AT),
      spec: t('procs.diskFree', { free: compactMem(free), total: compactMem(total) }),
    }
  })

const rate = (b: number) =>
  t('procs.perSec', {
    n: b >= 100 * M ? compactMem(b) : b >= M ? `${(b / M).toFixed(1)}M` : `${Math.round(b / 1024)}K`,
  })
// Disk I/O and network as both directions' rates. They have no full load, so no meter: the series is each sample's sum
// against the history's highest.
export function flowRows(hist: readonly HostLoad[]) {
  const row = (key: 'io' | 'net', labels: [string, string], of: (s: HostLoad) => [number, number] | undefined) => {
    const last = hist.at(-1)
    const now = last && of(last)
    if (!now) return []
    const sums = hist.flatMap((s) => {
      const x = of(s)
      return x ? [x[0] + x[1]] : []
    })
    const top = Math.max(...sums, 1)
    return [
      { key, facts: labels.map((label, i) => ({ label, value: rate(now[i]!) })), series: sums.map((x) => x / top) },
    ]
  }
  return [
    ...row('io', [t('procs.read'), t('procs.write')], (s) => s.io && [s.io.read, s.io.write]),
    ...row('net', [t('procs.rx'), t('procs.tx')], (s) => s.net && [s.net.rx, s.net.tx]),
  ]
}

// Ticks for the composite bar: duckdock's accent slice inside overall load; each tick's heat by its position.
export function loadCells(
  ownShare: number,
  allShare: number,
  count = 20,
  at: LoadAt = LOAD_AT,
): { c: LoadCell; heat: number }[] {
  const allPos = Math.min(1, Math.max(0, allShare)) * count
  const full = Math.floor(allPos),
    hasHalf = allPos - full >= 0.25 && full < count
  const ownRaw = Math.min(1, Math.max(0, ownShare)) * count
  const own = ownShare > 0 ? Math.min(Math.max(1, Math.round(ownRaw)), Math.max(1, full + (hasHalf ? 1 : 0))) : 0
  return Array.from({ length: count }, (_, i) => ({
    c: i < own ? 'own' : i < full ? 'all' : i === full && hasHalf ? 'half' : 'off',
    heat: heatAt(((i + 0.5) / count) * 100, at),
  }))
}

// Non-duplicated host identity facts shown under <HostLoad /> in Settings › System and TUI's host popup.
type SystemKey = 'host' | 'ip' | 'os' | 'uptime' | 'hostd'
export function systemFacts(s: HostSystem, now = Date.now()) {
  const facts: { key: SystemKey; label: string; value: string; lines?: string[] }[] = [
    { key: 'host', label: t('settings.sys.host'), value: s.hostname },
    ...(s.ips.length
      ? [
          {
            key: 'ip' as const,
            label: 'IP',
            value: s.ips.map(({ iface, address }) => `${iface} ${address}`).join(' · '),
            lines: s.ips.map(({ iface, address }) => `${iface} · ${address}`),
          },
        ]
      : []),
    { key: 'os', label: t('settings.sys.os'), value: `${s.os} · ${s.arch} · ${s.kernel}` },
    { key: 'uptime', label: t('settings.sys.uptime'), value: span(s.uptimeS * 1000) },
    {
      key: 'hostd',
      label: 'hostd',
      value: `${s.hostd.version} · pid ${s.hostd.pid} · ${span(now - s.hostd.startedAt)}`,
    },
  ]
  return facts
}
// host.system as label/value rows, for the TUI's host popup.
export const systemRows = (s: HostSystem): [string, string][] =>
  systemFacts(s, Date.now()).map((f) => [f.label, f.value])

// Latest load rows with their per-sample overall and duckdock share series in one pass over hist.
export function loadHistory(hist: readonly HostLoad[]) {
  if (!hist.length) return []
  const samples = hist.map(loadRows)
  return samples.at(-1)!.map((r, i) => ({
    ...r,
    allSeries: samples.map((x) => x[i]?.allShare ?? 0),
    ownSeries: r.ownText !== null ? samples.map((x) => x[i]?.ownShare ?? 0) : null,
  }))
}

// A host's hot cause ("cpu · check DD-1") when any load row (cpu, mem, gpu) is >=80%; undefined otherwise.
export function hotCause(s: HostLoad, check?: string) {
  const parts = loadRows(s)
    .filter((r) => r.level === 'err')
    .map((r) => r.key)
  if (!parts.length) return undefined
  return [...parts, ...(check ? [`check ${check}`] : [])].join(' · ')
}

export type Loads = Record<string, HostLoad[]> // by host, its host.system hist
