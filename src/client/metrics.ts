// The Factory's numbers (⚙: the app's panel, the TUI's m), as sections the two frontends only render: Outcomes, Spend,
// Quality and Autonomy a row per project shown (factory.metrics) and an all row over them when more than one shows;
// Router and Hosts factory-wide (factory.route pooled over the projects, host.system's last LOAD_HISTORY answers).
// A fact is a code, a value and its tail (an interval, never a bare percent); w: its least width in characters, so a
// value that changes moves nothing. tone: zero (none: dims), bad (an escape, a closed PR), warn (a host hot, a week
// near its cap).
import { t } from '../i18n/index.ts'
import {
  FACTORY_DEFAULTS,
  FACTORY_ROUTE,
  rankRoute,
  type FactoryMetrics,
  type FactoryRoute,
  type FactoryRouteModel,
  type HostSystem,
} from '../protocol.ts'
import { wilson } from '../stats.ts'
import { trimDollars } from './lane.ts'
import { LOAD_HISTORY, loadOf, type Loads } from './system.ts'
import type { Client } from './types.ts'

export interface MetFact {
  k: string
  name: string
  value: string
  x?: string
  tone?: 'zero' | 'bad' | 'warn'
  w?: number
  meter?: number // 0–1
  spark?: number[] // 0–1 each, oldest first
}
export interface MetRow {
  key: string // unique in its section: a project's host/id, all, a kind, a host
  label: string
  pc?: string // its project's colour
  all?: boolean
  hot?: string // a hot host's cause
  facts: MetFact[]
}
export interface MetSection {
  id: 'out' | 'usd' | 'q' | 'auto' | 'rt' | 'host'
  rows: MetRow[]
  notes: MetFact[][]
}
// key: its host/id; cap: the project's weekUsd (false: none).
export interface MetProject {
  key: string
  label: string
  pc?: string
  m: FactoryMetrics
  route?: FactoryRoute
  week: number
  cap: number | false | undefined
}
export interface MetHost {
  name: string
  hist: HostSystem[]
  check?: string // the key of a check running on it
}

// What the numbers are read from while they show: each host's factory.metrics, factory.route and host.system (the last
// LOAD_HISTORY answers, its spark); at: the last metrics read.
export type MetricsData = {
  metrics: Record<string, FactoryMetrics[]> // by host
  routes: Record<string, FactoryRoute[]> // by host
  loads: Loads
  at: number
}
export const NO_METRICS: MetricsData = { metrics: {}, routes: {}, loads: {}, at: 0 }
const METRICS_MS = 5000
// Read each of hosts() now and every METRICS_MS into set; its stop.
export function readMetrics(
  call: Client['call'],
  hosts: () => string[],
  set: (f: (m: MetricsData) => MetricsData) => void,
) {
  let live = true
  const read = () =>
    hosts().forEach((h) => {
      call(h, 'factory.metrics', {}).then(
        (r) => live && set((x) => ({ ...x, metrics: { ...x.metrics, [h]: r }, at: Date.now() })),
        () => {},
      )
      call(h, 'factory.route', {}).then(
        (r) => live && set((x) => ({ ...x, routes: { ...x.routes, [h]: r } })),
        () => {},
      )
      call(h, 'host.system', {}).then(
        (r) =>
          live && set((x) => ({ ...x, loads: { ...x.loads, [h]: [...(x.loads[h] ?? []), r].slice(-LOAD_HISTORY) } })),
        () => {},
      )
    })
  read()
  const timer = setInterval(read, METRICS_MS)
  return () => void ((live = false), clearInterval(timer))
}

// k of n's Wilson 95% interval, "21–100%"; none: "".
export function interval(k: number, n: number) {
  if (!n) return ''
  const [lo, hi] = wilson(k, n)
  return `${Math.round(lo * 100)}–${Math.round(hi * 100)}%`
}
// A week's spent against its cap: the text, the bar's share, warn from 90% on; no cap: the spent only.
export function weekOf(spent: number, cap: number | false) {
  const v = cap ? spent / cap : 0
  return {
    value: cap === false ? trimDollars(spent) : `${trimDollars(spent)} / ${trimDollars(cap)}`,
    ...(cap !== false && { meter: Math.min(1, v) }),
    warn: cap !== false && v >= 0.9,
  }
}
const kn = (k: string, name: string, kk: number, n: number, w: number): MetFact => ({
  k,
  name,
  value: `${kk}/${n}`,
  ...(n && { x: `· ${interval(kk, n)}` }),
  ...(!n && { tone: 'zero' as const }),
  w,
})
const count = (k: string, name: string, n: number, w: number, bad = false): MetFact => ({
  k,
  name,
  value: String(n),
  ...(n ? bad && { tone: 'bad' as const } : { tone: 'zero' as const }),
  w,
})
const modelName = (m: Pick<FactoryRouteModel, 'agent' | 'model'>) => `${m.agent} ${m.model ?? t('common.default')}`

export function metricsSections(ps: MetProject[], hosts: MetHost[]): MetSection[] {
  const tot = ps.length > 1
  const sum = (f: (m: FactoryMetrics) => number) => ps.reduce((n, p) => n + f(p.m), 0)
  // the dollars of the runs that ended in the period, each project's whether it kept any or not ($/result's)
  const spent = (m: FactoryMetrics) => m.daily.reduce((t, d) => t + d.usd, 0)
  // a row a project, then all's: f of its label and its numbers (all's summed by sum)
  type Num = {
    kept: number
    held: number
    escaped: number
    closed: number
    released: number
    usd: number
    week: number
    cap: number | false
    decideUsd: number
    fpy: { k: number; n: number }
    reinspects: number
    rounds: { prs: number; n: number }
    by: { decide: number; product: number; you: number }
  }
  const numOf = (p: MetProject): Num => ({
    kept: p.m.closed.kept,
    held: p.m.held?.n ?? 0,
    escaped: p.m.closed.escaped,
    closed: p.m.closed.closed,
    released: p.m.released,
    usd: spent(p.m),
    week: p.week,
    cap: p.cap ?? FACTORY_DEFAULTS.weekUsd,
    decideUsd: p.m.decisions.usd,
    fpy: p.m.fpy,
    reinspects: p.m.reinspects,
    rounds: p.m.rounds,
    by: p.m.decisions,
  })
  const all: Num = {
    kept: sum((m) => m.closed.kept),
    held: sum((m) => m.held?.n ?? 0),
    escaped: sum((m) => m.closed.escaped),
    closed: sum((m) => m.closed.closed),
    released: sum((m) => m.released),
    usd: sum(spent),
    week: ps.reduce((n, p) => n + p.week, 0),
    cap: ps.map(numOf).every((x) => x.cap !== false) ? ps.reduce((n, p) => n + (numOf(p).cap as number), 0) : false, // a project without a cap: all's has none
    decideUsd: sum((m) => m.decisions.usd),
    fpy: { k: sum((m) => m.fpy.k), n: sum((m) => m.fpy.n) },
    reinspects: sum((m) => m.reinspects),
    rounds: { prs: sum((m) => m.rounds.prs), n: sum((m) => m.rounds.n) },
    by: {
      decide: sum((m) => m.decisions.decide),
      product: sum((m) => m.decisions.product),
      you: sum((m) => m.decisions.you),
    },
  }
  const rows = (f: (x: Num, k: string) => MetFact[]): MetRow[] => [
    ...ps.map((p) => ({ key: p.key, label: p.label, ...(p.pc && { pc: p.pc }), facts: f(numOf(p), p.key) })),
    ...(tot ? [{ key: 'all', label: t('factory.met.all'), all: true, facts: f(all, 'all') }] : []),
  ]

  const out = rows((x, k) => [
    kn(`${k}/kept`, 'kept', x.kept, x.held, 22),
    count(`${k}/escaped`, 'escaped', x.escaped, 10, true),
    count(`${k}/closed`, 'closed', x.closed, 9, true),
    count(`${k}/released`, 'released', x.released, 11),
  ])
  const usd = rows((x, k) => {
    const wk = weekOf(x.week, x.cap)
    return [
      {
        k: `${k}/result`,
        name: '$/result',
        value: x.kept ? trimDollars(x.usd / x.kept) : '—',
        ...(!x.kept && { tone: 'zero' as const }),
        w: 15,
      },
      {
        k: `${k}/week`,
        name: 'week',
        value: wk.value,
        ...(wk.warn ? { tone: 'warn' as const } : !x.week && { tone: 'zero' as const }),
        ...(wk.meter !== undefined && { meter: wk.meter }),
        w: 25,
      },
      {
        k: `${k}/decide`,
        name: 'decide',
        value: trimDollars(x.decideUsd),
        ...(!x.decideUsd && { tone: 'zero' as const }),
        w: 12,
      },
    ]
  })
  const q = rows((x, k) => [
    kn(`${k}/fpy`, 'fpy', x.fpy.k, x.fpy.n, 22),
    count(`${k}/reinspects`, 'reinspects', x.reinspects, 13),
    {
      k: `${k}/rounds`,
      name: 'rounds/PR',
      value: x.rounds.prs ? (x.rounds.n / x.rounds.prs).toFixed(1) : '—',
      ...(!x.rounds.prs && { tone: 'zero' as const }),
      w: 13,
    },
  ])
  const auto = rows((x, k) => [
    count(`${k}/decide`, 'decide', x.by.decide, 10),
    count(`${k}/product`, 'product', x.by.product, 11),
    count(`${k}/you`, 'you', x.by.you, 7),
  ])
  // decide's shadow answers over the projects, then each decide model's admission by question (a shadow one dims)
  const shadow = sum((m) => m.decisions.shadow)
  const autoNotes: MetFact[][] = [
    [{ ...count('shadow', 'shadow', shadow, 0), ...(tot && { x: t('factory.met.allProjects') }) }],
    ...ps.flatMap((p) =>
      p.m.decide
        ? [
            [
              { k: `${p.key}/model`, name: 'model', value: p.m.decide.model, ...(tot && { x: p.label }) },
              ...p.m.decide.questions.map((x) => ({
                k: `${p.key}/${x.q}`,
                name: x.q,
                value: `${x.k}/${x.n}`,
                x: [`· ${interval(x.k, x.n)}`, ...(x.admitted ? [] : ['· shadow'])].join(' '),
                ...(!x.admitted && { tone: 'zero' as const }),
              })),
            ],
          ]
        : [],
    ),
  ]

  // The router factory-wide: each kind's builder models pooled over the projects, ranked as hostd ranks them. minN:
  // the smallest of the pooled projects' (each its route.minN, else FACTORY_ROUTE's): pooled, a model a project would
  // take is never hidden for want of runs. No model with minN runs and an ok: no best (→ —).
  const routes = ps.flatMap((p) => (p.route ? [p.route] : []))
  const minN = Math.min(...routes.map((r) => r.minN), ...(routes.length ? [] : [FACTORY_ROUTE.minN]))
  const kinds = [...new Set(routes.flatMap((r) => r.kinds.map((x) => x.kind)))]
  const rt: MetRow[] = kinds.map((kind) => {
    const by = new Map<string, Pick<FactoryRouteModel, 'agent' | 'model' | 'k' | 'n' | 'usd'>>()
    for (const m of routes.flatMap((r) => r.kinds.find((x) => x.kind === kind)?.models ?? [])) {
      const g = modelName(m),
        o = by.get(g)
      by.set(g, o ? { ...o, k: o.k + m.k, n: o.n + m.n, usd: o.usd + m.usd } : m)
    }
    const r = rankRoute([...by.values()], minN),
      b = r.best,
      more: MetFact[] =
        r.models.length > (b ? 1 : 0)
          ? [{ k: `${kind}/more`, name: '+', value: String(r.models.length - (b ? 1 : 0)), tone: 'zero' }]
          : []
    return {
      key: kind,
      label: kind,
      facts: b
        ? [
            { k: `${kind}/model`, name: '→', value: modelName(b), w: 22 },
            kn(`${kind}/kn`, '', b.k, b.n, 18),
            {
              k: `${kind}/usd`,
              name: '',
              value: b.usdPerOk === null ? '—' : trimDollars(b.usdPerOk),
              ...(b.usdPerOk === null && { tone: 'zero' as const }),
              w: 6,
            },
            ...more,
          ]
        : [{ k: `${kind}/model`, name: '→', value: '—', tone: 'zero' as const, w: 22 }, ...more],
    }
  })

  const host: MetRow[] = hosts.flatMap(({ name, hist, check }) => {
    const s = hist.at(-1)
    if (!s) return []
    const l = loadOf(s),
      hot = l.cpu.hot || l.mem.hot
    return [
      {
        key: name,
        label: name,
        ...(hot && { hot: [l.cpu.hot ? 'cpu' : 'mem', ...(check ? [`check ${check}`] : [])].join(' · ') }),
        facts: [
          {
            k: `${name}/cpu`,
            name: 'cpu',
            value: l.cpu.text,
            ...(l.cpu.hot && { tone: 'warn' as const }),
            spark: hist.map((x) => loadOf(x).cpu.v),
            w: 23,
          },
          {
            k: `${name}/mem`,
            name: 'mem',
            value: l.mem.text,
            ...(l.mem.hot && { tone: 'warn' as const }),
            spark: hist.map((x) => loadOf(x).mem.v),
            w: 25,
          },
          ...(l.gpu
            ? [
                {
                  k: `${name}/gpu`,
                  name: 'gpu',
                  value: l.gpu.text,
                  meter: l.gpu.v,
                  spark: hist.map((x) => loadOf(x).gpu?.v ?? 0),
                  w: 23,
                },
              ]
            : []),
        ],
      },
    ]
  })

  return [
    { id: 'out', rows: out, notes: [] },
    { id: 'usd', rows: usd, notes: [] },
    { id: 'q', rows: q, notes: [] },
    { id: 'auto', rows: auto, notes: autoNotes },
    { id: 'rt', rows: rt, notes: [] },
    { id: 'host', rows: host, notes: [] },
  ]
}
