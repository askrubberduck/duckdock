// The factory CLI's reports: of a route (factory.route's result as it comes over RPC), and of a line, over the mock.
import { expect, test } from 'bun:test'

import { lineView } from '../hostd/factory-path.ts'
import { asProjectId } from '../ids.ts'
import type { FactoryRoute } from '../protocol.ts'
import { lineNotes, lineReport, routeReport } from './factory-cli.ts'
import { createMockClient } from './mock.ts'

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

test("the CLI's line: each step with its layer and its outcomes, then what a ticket walks and why not", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  await c.call('local', 'settings.setLocal', {
    project,
    patch: { factory: { steps: { check: { off: true }, review: { when: { paths: 'src/**' } } } } },
  })
  const lines = async (key?: string) =>
    lineReport('web', await c.call('local', 'factory.line', { project, ...(key && { key }) })).split('\n')
  const bare = await lines()
  expect(bare[0]).toBe('web')
  expect(bare.find((x) => x.startsWith('  review\t'))).toContain('when {"paths":"src/**"}')
  const way = await lines('ENG-151')
  expect(way.find((x) => x.startsWith('  - check\t'))).toEndWith('off\tpassed over: off')
  expect(way.find((x) => x.startsWith('  ? review\t'))).toEndWith('not known yet: when paths')
  expect(way.at(-1)).toStartWith('ENG-151\tnot on the line\t')
  // a key of [factory] that is ignored fails a project's CI; one of another table is not the line's
  const s = await c.call('local', 'settings.get', { project }),
    bad = (warning?: string) => lineNotes(lineView({ ...s, ...(warning && { warning }) })).bad
  expect([
    bad(),
    bad('ignored unknown setting project.factory.wipp'),
    bad('ignored unknown setting project.gitt'),
  ]).toEqual([false, true, false])
})
