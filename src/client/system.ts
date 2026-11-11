import { ttlCache } from '../cache.ts'
import { t } from '../i18n/index.ts'
import type { FactoryItem, HostSystem, Params } from '../protocol.ts'

const gb = (n: number) => `${(n / 2 ** 30).toFixed(1)} GB`
function since(s: number) {
  const d = Math.floor(s / 86400),
    h = Math.floor((s % 86400) / 3600),
    m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

// host.system as label/value rows, for the app's System section and the TUI's host popup; panel (/factory's host
// panel): its load a / b / c, its memory as what is available of it.
export function systemRows(s: HostSystem, now = Date.now(), panel = false): [string, string][] {
  const used = s.memTotal - s.memAvailable
  if (panel)
    return systemRows(s, now).map(([k, v]): [string, string] =>
      k === t('settings.sys.load')
        ? [k, s.load.map((x) => x.toFixed(2)).join(' / ')]
        : k === t('settings.sys.mem')
          ? [t('factory.host.memory'), t('factory.host.available', { n: gb(s.memAvailable), of: gb(s.memTotal) })]
          : [k, v],
    )
  return [
    [t('settings.sys.host'), s.hostname],
    ...s.ips.map(({ iface, address }): [string, string] => [`IP · ${iface}`, address]),
    [t('settings.sys.os'), `${s.os} · ${s.arch} · ${s.kernel}`],
    [t('settings.sys.cpu'), `${s.cpus} × ${s.cpuModel}`],
    [
      t('settings.sys.load'),
      `${s.load.map((x) => x.toFixed(2)).join(' · ')}  (${Math.round((s.load[0] / s.cpus) * 100)}%)`,
    ],
    [t('settings.sys.mem'), `${gb(used)} / ${gb(s.memTotal)}  (${Math.round((used / s.memTotal) * 100)}%)`],
    [t('settings.sys.uptime'), since(s.uptimeS)],
    ['hostd', `${s.hostd.version} · pid ${s.hostd.pid} · ${since((now - s.hostd.startedAt) / 1000)}`],
  ]
}

// A host's cpu and memory as the factory's host boards draw them: each a share (1 full), its text and whether it is
// hot: the 1 min load past its cores, more than 90% of its memory taken.
export function loadOf(s: HostSystem) {
  const used = s.memTotal - s.memAvailable
  return {
    cpu: { v: s.cpus ? s.load[0] / s.cpus : 0, text: `${s.load[0].toFixed(1)}/${s.cpus}`, hot: s.load[0] > s.cpus },
    mem: {
      v: s.memTotal ? used / s.memTotal : 0,
      text: `${(used / 2 ** 30).toFixed(1)}/${Math.round(s.memTotal / 2 ** 30)}G`,
      hot: used > 0.9 * s.memTotal,
    },
  }
}
// A host is hot when its cpu or its memory is.
export const hot = (s: HostSystem) => {
  const l = loadOf(s)
  return l.cpu.hot || l.mem.hot
}
// The slots a host's factory holds, over all its projects.
export const heldOf = (slots: { held: Record<string, number> }) => Object.values(slots.held).reduce((a, b) => a + b, 0)
export const hotLine = (host: string, s: HostSystem) =>
  t('factory.hot', {
    host,
    load: s.load[0].toFixed(1),
    cpus: s.cpus,
    mem: s.memTotal ? Math.round(((s.memTotal - s.memAvailable) / s.memTotal) * 100) : 0,
  })

// A host's history as its boards draw it: cpu and memory shares (loadOf), oldest first.
export const seriesOf = (h: HostSystem[] = []) => {
  const ls = h.map(loadOf)
  return { cpu: ls.map((l) => l.cpu.v), mem: ls.map((l) => l.mem.v) }
}
// A series' way: its last share against its first, ±0.05; under two values, flat.
export const trendOf = (xs: number[]): '↑' | '↓' | '→' => {
  const d = xs.length > 1 ? xs.at(-1)! - xs[0]! : 0
  return d > 0.05 ? '↑' : d < -0.05 ? '↓' : '→'
}
// A check started on a host (one of its items newly claimed): its cpu bar pulses for PULSE_MS. prev: the host's last
// list (none: the first read, no pulse).
export const PULSE_MS = 1500
const pulses = ttlCache<true>(PULSE_MS)
export function notePulses(host: string, prev: FactoryItem[] | undefined, next: FactoryItem[], now = Date.now()) {
  if (!prev) return
  const was = new Set(prev.filter((i) => i.state === 'claimed').map((i) => `${i.project}/${i.key}`))
  if (next.some((i) => i.state === 'claimed' && !was.has(`${i.project}/${i.key}`))) pulses.set(host, true, now)
}
export const pulsing = (host: string, now = Date.now()) => pulses.get(host, now) === true

export const LOAD_HISTORY = 30
export type Loads = Record<string, HostSystem[]> // by host, its last LOAD_HISTORY host.system answers, oldest first

// host.system of each of hosts(), now and every ms, till the returned stop; a host still answering is skipped, so one
// call per host at a time. Each answer goes to its host's history, the whole to on.
export function pollLoads(
  call: (host: string, method: 'host.system', params: Params<'host.system'>) => Promise<HostSystem>,
  hosts: () => string[],
  on: (l: Loads) => void,
  ms = 5000,
) {
  let loads: Loads = {},
    live = true
  const busy = new Set<string>()
  const one = (h: string) => {
    if (busy.has(h)) return
    busy.add(h)
    void call(h, 'host.system', {})
      .then(
        (s) => live && ((loads = { ...loads, [h]: [...(loads[h] ?? []), s].slice(-LOAD_HISTORY) }), on(loads)),
        () => {},
      )
      .finally(() => busy.delete(h))
  }
  const tick = () => hosts().forEach(one)
  tick()
  const id = setInterval(tick, ms)
  return () => ((live = false), clearInterval(id))
}
