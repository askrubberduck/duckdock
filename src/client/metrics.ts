// The Factory's numbers (⚙: the app's panel, the TUI's m), as sections the two frontends only render: the speed and the
// defects, then the time in each place, a row per project; Outcomes, Spend,
// Quality and Autonomy a row per project shown (factory.metrics) and an all row over them when more than one shows;
// Router, Reviewers and Hosts factory-wide (factory.route pooled over the projects, hostd's last LOAD_HISTORY loads).
// A fact is a code, a value and its tail (an interval, never a bare percent); w: its least width in characters, so a
// value that changes moves nothing. tone: zero (none: dims), bad (an escape, a closed PR), warn (a host hot, a week
// near its cap, the place that takes the most time).
import { useEffect, useState } from 'react'

import { t } from '../i18n/index.ts'
import {
  FACTORY_DEFAULTS,
  FACTORY_ROUTE,
  rankRoute,
  type FactoryMetrics,
  type FactoryReviewer,
  type FactoryRoute,
  type FactorySpread,
  type FactoryRouteModel,
  type HostLoad,
} from '../protocol.ts'
import { wilson } from '../stats.ts'
import { missesOf } from './decisions.ts'
import type { HostEntry } from './host-domain.ts'
import { trimDollars } from './lane.ts'
import { useHostsLoad } from './scope.ts'
import { span } from './store.ts'
import { hotCause, type Loads } from './system.ts'
import type { Client } from './types.ts'

export interface MetFact {
  k: string
  name: string
  value: string
  x?: string
  tone?: 'zero' | 'bad' | 'warn'
  w?: number
  meter?: number // 0–1
}
interface MetRow {
  key: string // unique in its section: a project's host/id, all, a kind, a host
  label: string
  pc?: string // its project's colour
  all?: boolean
  hot?: string // a hot host's cause
  hist?: HostLoad[] // a host row's load history for unified HostLoad rendering
  facts: MetFact[]
}
export interface MetSection {
  id: 'main' | 'time' | 'out' | 'usd' | 'q' | 'auto' | 'rt' | 'rev' | 'host'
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
interface MetHost {
  name: string
  hist: HostLoad[]
  check?: string // the key of a check running on it
}

// What the numbers are read from while they show: each host's factory.metrics and factory.route (useMetrics), and
// host.system's hist, its spark (the hosts domain, loadsOf); at: the last metrics read.
export type MetricsData = {
  metrics: Record<string, FactoryMetrics[]> // by host
  routes: Record<string, FactoryRoute[]> // by host
  loads: Loads
  at: number
}
const NO_METRICS: MetricsData = { metrics: {}, routes: {}, loads: {}, at: 0 }
// useHostsLoad's entries as MetricsData's loads.
const loadsOf = (es: Record<string, HostEntry | undefined>): Loads =>
  Object.fromEntries(Object.entries(es).flatMap(([h, e]) => (e?.load.length ? [[h, e.load]] : [])))
const METRICS_MS = 5000
// The numbers of hosts while open (⚙ in the app, m in the TUI): each host's factory.metrics and factory.route now and
// every METRICS_MS, and its load history from the hosts domain; closed: gone, a reopen a first read.
export function useMetrics(client: Pick<Client, 'call'>, hosts: string[], open: boolean): MetricsData {
  const [m, setM] = useState<MetricsData>(NO_METRICS)
  const id = hosts.join('\n') // the effect's dependency: hosts by value
  useEffect(() => {
    if (!open) return
    let live = true
    const read = () =>
      hosts.forEach((h) => {
        client.call(h, 'factory.metrics', {}).then(
          (r) => live && setM((x) => ({ ...x, metrics: { ...x.metrics, [h]: r }, at: Date.now() })),
          () => {},
        )
        client.call(h, 'factory.route', {}).then(
          (r) => live && setM((x) => ({ ...x, routes: { ...x.routes, [h]: r } })),
          () => {},
        )
      })
    read()
    const timer = setInterval(read, METRICS_MS)
    return () => void ((live = false), clearInterval(timer), setM(NO_METRICS))
  }, [open, id])
  const loads = useHostsLoad(hosts, 'system', open)
  return { ...m, loads: loadsOf(loads) }
}

// k of n's Wilson 95% interval, "21–100%"; none: "".
export function interval(k: number, n: number) {
  if (!n) return ''
  const [lo, hi] = wilson(k, n)
  return `${Math.round(lo * 100)}–${Math.round(hi * 100)}%`
}
// A week's spent against its cap: the text, the bar's share, warn from 90% on; no cap: the spent only.
function weekOf(spent: number, cap: number | false) {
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
const spreadOf = (x: FactorySpread) => ({
  value: span(x.median * 60_000, ' '),
  x: `· p90 ${span(x.p90 * 60_000, ' ')}`,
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
    by: { decide: number; you: number }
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
  // The two numbers to steer by, then where the time goes: medians of a project, which no sum over projects has.
  const main: MetRow[] = ps.map((p) => ({
    key: p.key,
    label: p.label,
    ...(p.pc && { pc: p.pc }),
    facts: [
      p.m.lead
        ? { k: `${p.key}/lead`, name: 'go→merge', ...spreadOf(p.m.lead), w: 30 }
        : { k: `${p.key}/lead`, name: 'go→merge', value: '—', tone: 'zero' as const, w: 30 },
      {
        ...kn(`${p.key}/defects`, 'defects', p.m.defects.k, p.m.defects.n, 22),
        ...(p.m.defects.k && { tone: 'bad' as const }),
      },
    ],
  }))
  const time: MetRow[] = ps.flatMap((p) => {
    const top = Math.max(...p.m.stays.map((x) => x.median))
    const facts = p.m.stays.map((x) => ({
      k: `${p.key}/${x.place}`,
      name: x.place,
      ...spreadOf(x),
      ...(x.median === top && { tone: 'warn' as const }),
      w: 30,
    }))
    // two places a row, so a line of many fits a narrow screen: the project's name on its first row only
    return Array.from({ length: Math.ceil(facts.length / 2) }, (_, n) => ({
      key: `${p.key}/${n}`,
      label: n ? '' : p.label,
      ...(!n && p.pc && { pc: p.pc }),
      facts: facts.slice(n * 2, n * 2 + 2),
    }))
  })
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
  const auto = rows((x, k) => [count(`${k}/decide`, 'decide', x.by.decide, 10), count(`${k}/you`, 'you', x.by.you, 7)])
  // decide's shadow answers over the projects, then each decide model and a line for each question evaluated (a shadow one dims)
  const shadow = sum((m) => m.decisions.shadow)
  const autoNotes: MetFact[][] = [
    [{ ...count('shadow', 'shadow', shadow, 0), ...(tot && { x: t('factory.met.allProjects') }) }],
    ...ps.flatMap((p) =>
      p.m.decide
        ? [
            [{ k: `${p.key}/model`, name: 'model', value: p.m.decide.model, ...(tot && { x: p.label }) }],
            ...p.m.decide.questions
              .filter((x) => x.n)
              .map((x) => [
                {
                  k: `${p.key}/${x.q}`,
                  name: x.q,
                  value: `${x.k}/${x.n}`,
                  x: [interval(x.k, x.n), ...missesOf(x.q, x), ...(x.admitted ? [] : ['shadow'])]
                    .map((w) => `· ${w}`)
                    .join(' '),
                  ...(!x.admitted && { tone: 'zero' as const }),
                },
              ]),
          ]
        : [],
    ),
  ]

  // The router factory-wide: each kind's builder models pooled over the projects, ranked as hostd ranks them. minN:
  // the smallest of the pooled projects' (FACTORY_ROUTE's; a 0.10 hostd's route.minN): pooled, a model a project would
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

  // The review models, pooled as the router's: what each passed, and the defects among it.
  const seen = new Map<string, FactoryReviewer>()
  for (const x of routes.flatMap((r) => r.reviewers)) {
    const o = seen.get(modelName(x))
    seen.set(
      modelName(x),
      o ? { ...x, judged: o.judged + x.judged, passed: o.passed + x.passed, missed: o.missed + x.missed } : x,
    )
  }
  const rev: MetRow[] = [...seen]
    .sort(([, a], [, b]) => b.judged - a.judged)
    .map(([k, x]) => ({
      key: k,
      label: x.agent,
      facts: [
        { k: `${k}/model`, name: '', value: x.model ?? t('common.default'), w: 22 },
        count(`${k}/judged`, 'judged', x.judged, 11),
        count(`${k}/passed`, 'passed', x.passed, 11),
        count(`${k}/missed`, 'missed', x.missed, 10, true),
      ],
    }))

  const host: MetRow[] = hosts.flatMap(({ name, hist, check }) => {
    const s = hist.at(-1)
    if (!s) return []
    const hot = hotCause(s, check)
    return [{ key: name, label: name, hist, ...(hot && { hot }), facts: [] }]
  })

  return [
    { id: 'main', rows: main, notes: [] },
    { id: 'time', rows: time, notes: [] },
    { id: 'out', rows: out, notes: [] },
    { id: 'usd', rows: usd, notes: [] },
    { id: 'q', rows: q, notes: [] },
    { id: 'auto', rows: auto, notes: autoNotes },
    { id: 'rt', rows: rt, notes: [] },
    { id: 'rev', rows: rev, notes: [] },
    { id: 'host', rows: host, notes: [] },
  ]
}
