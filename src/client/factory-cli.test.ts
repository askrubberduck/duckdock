// The factory CLI's route report (factory-cli.ts routeReport) on factory.route's result as it comes over RPC.
import { expect, test } from 'bun:test'

import type { FactoryRoute } from '../protocol.ts'
import { routeReport } from './factory-cli.ts'

test("the CLI's route report marks the best model by agent and model (a JSON copy, as it comes over RPC)", () => {
  const m = (model: string, k: number) => ({ agent: 'claude' as const, model, k, n: 5, lo: k / 10, hi: 1, usdPerOk: 1 })
  const r: FactoryRoute = JSON.parse(
    JSON.stringify({
      project: 'p',
      days: 30,
      minN: 5,
      auto: false,
      kinds: [{ kind: 'code', models: [m('sonnet', 4), m('opus', 3)], best: m('sonnet', 4) }],
    }),
  )
  expect(
    routeReport('p', r)
      .split('\n')
      .filter((x) => x.includes('*')),
  ).toEqual(['    * claude sonnet\t4/5 [40–100%]\t$1.00/ok'])
})
