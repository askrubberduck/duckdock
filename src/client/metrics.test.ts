import { expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import type { FactoryMetrics, FactoryRoute } from '../protocol.ts'
import { metricsSections } from './metrics.ts'

const m = (o: Partial<FactoryMetrics> = {}): FactoryMetrics => ({
  project: asProjectId('p'),
  days: 7,
  closed: { kept: 0, escaped: 0, closed: 0, dropped: 0 },
  held: null,
  usdPerKept: null,
  fpy: { k: 0, n: 0 },
  defects: { k: 0, n: 0 },
  lead: null,
  stays: [],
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
  kinds: [{ kind: 'code', models: [{ agent: 'claude', model, k, n, lo: 0, hi: 1, usd, usdPerOk: null }], best: null }],
  reviewers: [{ agent: 'codex', model: 'x', judged: n, passed: k, missed: 1 }],
})

test('a row a project, all summed over them; a project with no cap leaves the sum without one; the router pooled', () => {
  const day = (usd: number) => ({ kept: 0, usd, fpy: { k: 0, n: 0 }, humanMin: 0 })
  const ss = metricsSections(
    [
      {
        key: 'h/a',
        label: 'a',
        week: 14,
        cap: 60,
        m: m({
          closed: { kept: 1, escaped: 1, closed: 0, dropped: 0 },
          held: { k: 1, n: 2, lo: 0, hi: 1 },
          usdPerKept: 6,
          defects: { k: 1, n: 2 },
          lead: { n: 2, median: 95, p90: 200 },
          stays: [
            { place: 'queued', n: 3, median: 30, p90: 120 },
            { place: 'build', n: 3, median: 5.7, p90: 10 },
          ],
          daily: [day(6)],
        }),
        route: route(1, 2, 3),
      },
      {
        key: 'h/b',
        label: 'b',
        week: 6,
        cap: false,
        m: m({
          closed: { kept: 2, escaped: 0, closed: 0, dropped: 0 },
          held: { k: 2, n: 2, lo: 0, hi: 1 },
          usdPerKept: 2.5,
          daily: [day(5)],
        }),
        route: route(2, 4, 2),
      },
      // one that kept nothing: what it spent is in all's $/result
      {
        key: 'h/c',
        label: 'c',
        week: 0,
        cap: 20,
        m: m({ closed: { kept: 0, escaped: 0, closed: 1, dropped: 0 }, daily: [day(4)] }),
      },
    ],
    [],
  )
  const sec = (id: string) => ss.find((s) => s.id === id)!
  const fact = (id: string, label: string, name: string) =>
    sec(id)
      .rows.find((r) => r.label === label)!
      .facts.find((f) => f.name === name)!
  // the speed and the place that takes the most: a project's own, no sum
  expect(sec('main').rows.map((r) => r.facts.map((f) => f.value))).toEqual([
    ['1h 35m', '1/2'],
    ['—', '0/0'],
    ['—', '0/0'],
  ])
  expect(sec('time').rows.map((r) => r.facts.map((f) => [f.name, f.value, f.x, f.tone]))).toEqual([
    [
      ['queued', '30m', '· p90 2h', 'warn'],
      ['build', '6m', '· p90 10m', undefined],
    ],
  ])
  expect(fact('out', 'all', 'kept').value).toBe('3/4')
  expect(sec('usd').rows.map((r) => r.facts[0]!.value)).toEqual(['$6', '$2.5', '—', '$5'])
  expect(fact('usd', 'a', 'week')).toMatchObject({ value: '$14 / $60', meter: 14 / 60 })
  expect(fact('usd', 'all', 'week').value).toBe('$20')
  expect(fact('usd', 'all', 'week').meter).toBeUndefined()
  // the router: one row a kind, its model's runs over the projects
  expect(sec('rt').rows).toHaveLength(1)
  expect(sec('rt').rows[0]!.facts.map((f) => f.value)).toEqual(['claude opus', '3/6', '$1.67'])
  expect(sec('rev').rows.map((r) => [r.label, ...r.facts.map((f) => f.value)])).toEqual([['codex', 'x', '6', '3', '2']])
})
