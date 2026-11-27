import { ttlCache } from '../cache.ts'
import { t, tn } from '../i18n/index.ts'
import type { FactoryItem, HostLoad, HostSystem } from '../protocol.ts'

export type LoadLevel = 'ok' | 'warn' | 'err'
type LoadCell = 'own' | 'all' | 'half' | 'off'
interface LoadRow {
  key: 'cpu' | 'mem' | 'gpu'
  label: 'CPU' | 'MEM' | 'GPU'
  ownText: string | null // null for GPU -> renders "—"
  ownShare: number // 0..1
  allText: string
  allShare: number // 0..1
  level: LoadLevel
  hot: boolean
  spec: string
}

// One owner of host load thresholds across resources, settings and factory: <50% ok, 50-79% warn, >=80% err (HOT).
const loadLevel = (share: number): LoadLevel => (share >= 0.8 ? 'err' : share >= 0.5 ? 'warn' : 'ok')

const G = 2 ** 30,
  M = 2 ** 20
// Compact memory for locked 5-char columns: 1.15G, 18.4G, 128G, 640M.
function compactMem(b: number) {
  if (b >= 100 * G) return `${Math.round(b / G)}G`
  if (b >= 10 * G) return `${(b / G).toFixed(1)}G`
  if (b >= G) return `${(b / G).toFixed(2)}G`
  return `${Math.round(b / M)}M`
}
const compactCap = (b: number) => `${Math.round(b / G)}G`

const cpuSpec = (s: Pick<HostLoad, 'cpus' | 'cpuModel' | 'cpuSpeed'>) =>
  [s.cpuModel, ...(s.cpuSpeed >= 100 ? [`${(s.cpuSpeed / 1000).toFixed(1)} GHz`] : []), tn('procs.cores', s.cpus)]
    .filter(Boolean)
    .join(' · ')

// One owner of the CPU / MEM / GPU rows shared by Resources, Factory › Hosts, Settings › System and TUI.
export function loadRows(s: HostLoad): LoadRow[] {
  const ownCpu = Math.min(1, Math.max(0, s.ownCpu)),
    allCpu = Math.min(1, Math.max(s.cpuUsage, ownCpu)),
    cpuLvl = loadLevel(allCpu)
  const ownMem = Math.max(0, s.ownMem),
    usedMem = Math.max(s.memTotal - s.memAvailable, ownMem, 0),
    ownMemShare = s.memTotal ? Math.min(1, ownMem / s.memTotal) : 0,
    allMemShare = s.memTotal ? Math.min(1, usedMem / s.memTotal) : 0,
    memLvl = loadLevel(allMemShare)
  const out: LoadRow[] = [
    {
      key: 'cpu',
      label: 'CPU',
      ownText: `${Math.round(ownCpu * 100)}%`,
      ownShare: ownCpu,
      allText: `${Math.round(allCpu * 100)}%`,
      allShare: allCpu,
      level: cpuLvl,
      hot: cpuLvl === 'err',
      spec: cpuSpec(s),
    },
    {
      key: 'mem',
      label: 'MEM',
      ownText: compactMem(ownMem),
      ownShare: ownMemShare,
      allText: compactMem(usedMem),
      allShare: allMemShare,
      level: memLvl,
      hot: memLvl === 'err',
      spec: compactCap(s.memTotal),
    },
  ]
  if (s.gpu) {
    const gpuShare = Math.min(1, Math.max(0, s.gpu.util)),
      gpuLvl = loadLevel(gpuShare)
    out.push({
      key: 'gpu',
      label: 'GPU',
      ownText: null,
      ownShare: 0,
      allText: `${Math.round(gpuShare * 100)}%`,
      allShare: gpuShare,
      level: gpuLvl,
      hot: gpuLvl === 'err',
      spec: `${s.gpu.model} · ${(s.gpu.memUsed / G).toFixed(1)}/${compactCap(s.gpu.memTotal)}`,
    })
  }
  return out
}

// Segment cells for the composite bar: duckdock's orange slice inside overall load.
export function loadCells(ownShare: number, allShare: number, count = 20): LoadCell[] {
  const allPos = Math.min(1, Math.max(0, allShare)) * count
  const full = Math.floor(allPos),
    hasHalf = allPos - full >= 0.25 && full < count
  const ownRaw = Math.min(1, Math.max(0, ownShare)) * count
  const own = ownShare > 0 ? Math.min(Math.max(1, Math.round(ownRaw)), Math.max(1, full + (hasHalf ? 1 : 0))) : 0
  return Array.from({ length: count }, (_, i) =>
    i < own ? 'own' : i < full ? 'all' : i === full && hasHalf ? 'half' : 'off',
  )
}

function since(s: number) {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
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
    { key: 'uptime', label: t('settings.sys.uptime'), value: since(s.uptimeS) },
    {
      key: 'hostd',
      label: 'hostd',
      value: `${s.hostd.version} · pid ${s.hostd.pid} · ${since((now - s.hostd.startedAt) / 1000)}`,
    },
  ]
  return facts
}
// host.system as label/value rows, for the TUI's host popup.
export const systemRows = (s: HostSystem, now = Date.now()): [string, string][] =>
  systemFacts(s, now).map((f) => [f.label, f.value])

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
    .filter((r) => r.hot)
    .map((r) => r.key)
  if (!parts.length) return undefined
  return [...parts, ...(check ? [`check ${check}`] : [])].join(' · ')
}

// A check started on a host (one of its items newly claimed): its cpu bar pulses for PULSE_MS. prev: the host's last
// list (none: the first read, no pulse).
export const PULSE_MS = 1500
const pulses = ttlCache<true>(PULSE_MS, 100)
export function notePulses(host: string, prev: FactoryItem[] | undefined, next: FactoryItem[], now = Date.now()) {
  if (!prev) return
  const was = new Set(prev.filter((i) => i.state === 'claimed').map((i) => `${i.project}/${i.key}`))
  if (next.some((i) => i.state === 'claimed' && !was.has(`${i.project}/${i.key}`))) pulses.set(host, true, now)
}
export const pulsing = (host: string, now = Date.now()) => pulses.get(host, now) === true

export const LOAD_HISTORY = 30
export type Loads = Record<string, HostSystem[]> // by host, its last LOAD_HISTORY host.system answers, oldest first
