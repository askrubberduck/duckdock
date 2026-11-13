import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryMetrics, FactoryRoute, HostSystem } from '../protocol.ts'
import { interval, metricsSections, weekOf } from './metrics.ts'

const m = (o: Partial<FactoryMetrics> = {}): FactoryMetrics => ({
  project: asProjectId('p'),
  days: 7,
  closed: { kept: 0, escaped: 0, closed: 0, dropped: 0 },
  held: null,
  usdPerKept: null,
  fpy: { k: 0, n: 0 },
  limited: { k: 0, n: 0 },
  humanMin: 0,
  inWindow: 0,
  daily: [],
  released: 0,
  reinspects: 0,
  rounds: { prs: 0, n: 0 },
  decisions: { decide: 0, product: 0, you: 0, shadow: 0, usd: 0 },
  ...o,
})
const route = (k: number, n: number, usd: number, model = 'opus'): FactoryRoute => ({
  project: asProjectId('p'),
  days: 30,
  minN: 5,
  auto: false,
  kinds: [{ kind: 'code', models: [{ agent: 'claude', model, k, n, lo: 0, hi: 1, usd, usdPerOk: null }], best: null }],
})
const sys = (load1: number): HostSystem => ({
  hostname: 'h',
  os: 'os',
  kernel: 'k',
  arch: 'arm64',
  cpus: 8,
  cpuModel: 'cpu',
  load: [load1, 0, 0],
  memTotal: 16 * 2 ** 30,
  memAvailable: 8 * 2 ** 30,
  uptimeS: 1,
  ips: [],
  hostd: { version: 'v', pid: 1, startedAt: 0 },
  gpu: null,
})

test('an interval, never a bare percent; none of none', () => {
  expect(interval(1, 1)).toBe('21–100%')
  expect(interval(12, 14)).toBe('60–96%')
  expect(interval(0, 0)).toBe('')
})

test("a week's spent against its cap: the bar, warn from 90%; no cap, the spent only", () => {
  expect(weekOf(14, 60)).toEqual({ value: '$14 / $60', meter: 14 / 60, warn: false })
  expect(weekOf(19, 20)).toMatchObject({ meter: 0.95, warn: true })
  expect(weekOf(30, 20)).toMatchObject({ meter: 1, warn: true })
  expect(weekOf(5.5, false)).toEqual({ value: '$5.5', warn: false })
})

test('a row a project, all summed over them; none dims, an escape is bad; router pooled; a hot host its cause', () => {
  const a = { key: 'h/a', label: 'a', week: 14, cap: 60 },
    b = { key: 'h/b', label: 'b', week: 6, cap: false as const }
  const ss = metricsSections(
    [
      {
        ...a,
        m: m({ closed: { kept: 1, escaped: 1, closed: 0, dropped: 0 }, held: { k: 1, n: 2, lo: 0, hi: 1 } }),
        route: route(1, 2, 3),
      },
      {
        ...b,
        m: m({ closed: { kept: 2, escaped: 0, closed: 0, dropped: 0 }, held: { k: 2, n: 2, lo: 0, hi: 1 } }),
        route: route(2, 4, 2),
      },
    ],
    [
      { name: 'mini', hist: [sys(2), sys(9)], check: 'DD-1' },
      {
        name: 'gpu',
        hist: [{ ...sys(1), gpu: { model: 'T4', util: 0.4, memUsed: 3 * 2 ** 30, memTotal: 16 * 2 ** 30 } }],
      },
    ],
  )
  const sec = (id: string) => ss.find((s) => s.id === id)!
  const fact = (id: string, label: string, name: string) =>
    sec(id)
      .rows.find((r) => r.label === label)!
      .facts.find((f) => f.name === name)!
  expect(sec('out').rows.map((r) => r.label)).toEqual(['a', 'b', 'all'])
  expect(fact('out', 'all', 'kept')).toMatchObject({ value: '3/4', x: `· ${interval(3, 4)}` })
  expect(fact('out', 'a', 'escaped')).toMatchObject({ value: '1', tone: 'bad' })
  expect(fact('out', 'b', 'escaped')).toMatchObject({ value: '0', tone: 'zero' })
  expect(fact('out', 'a', 'closed').tone).toBe('zero')
  // a project with no cap: all's has none either
  expect(fact('usd', 'a', 'week')).toMatchObject({ value: '$14 / $60', meter: 14 / 60 })
  expect(fact('usd', 'all', 'week')).toMatchObject({ value: '$20' })
  expect(fact('usd', 'all', 'week').meter).toBeUndefined()
  expect(fact('q', 'all', 'rounds/PR')).toMatchObject({ value: '—', tone: 'zero' })
  // the router: one row a kind, its model's runs over both projects
  expect(sec('rt').rows).toHaveLength(1)
  expect(sec('rt').rows[0]!.facts.map((f) => f.value)).toEqual(['claude opus', '3/6', '$1.67'])
  const h = sec('host').rows[0]!
  expect(h.hot).toBe('cpu · check DD-1')
  expect(h.facts.map((f) => [f.name, f.value, f.tone])).toEqual([
    ['cpu', '9.0/8', 'warn'],
    ['mem', '8.0/16G', undefined],
  ])
  // the gpu bar only on a host that has one
  expect(sec('host').rows[1]!.facts.find((f) => f.name === 'gpu')).toMatchObject({
    value: '40% 3.0/16G',
    meter: 0.4,
    spark: [0.4],
  })
  expect(h.facts[0]!.spark).toEqual([0.25, 9 / 8])
})

test("all's $/result: every project's spent over the kept summed, one that kept nothing too", () => {
  const day = (usd: number) => ({ kept: 0, usd, fpy: { k: 0, n: 0 }, humanMin: 0 })
  const ss = metricsSections(
    [
      {
        key: 'h/a',
        label: 'a',
        week: 0,
        cap: 20,
        m: m({ closed: { kept: 2, escaped: 0, closed: 0, dropped: 0 }, usdPerKept: 3, daily: [day(6)] }),
      },
      {
        key: 'h/b',
        label: 'b',
        week: 0,
        cap: 20,
        m: m({ closed: { kept: 0, escaped: 0, closed: 1, dropped: 0 }, daily: [day(4)] }),
      },
    ],
    [],
  )
  const usd = ss.find((s) => s.id === 'usd')!.rows
  expect(usd.map((r) => r.facts[0]!.value)).toEqual(['$3', '—', '$5'])
})

test('the pooled router: the smallest minN of the projects; none qualifies, no arrow to a model', () => {
  const r = (minN: number, k: number, n: number) => ({ ...route(k, n, 1), minN })
  const rt = (ps: FactoryRoute[]) =>
    metricsSections(
      ps.map((route, i) => ({ key: `h/${i}`, label: String(i), week: 0, cap: 20, m: m(), route })),
      [],
    )
      .find((s) => s.id === 'rt')!
      .rows[0]!.facts.map((f) => `${f.name} ${f.value}`)
  expect(rt([r(5, 1, 1), r(2, 1, 1)])).toEqual(['→ claude opus', ' 2/2', ' $1']) // 2 runs: enough under 2
  expect(rt([r(5, 1, 1), r(5, 1, 1)])).toEqual(['→ —', '+ 1']) // under 5: none
})
