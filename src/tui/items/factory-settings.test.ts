import { expect, test } from 'bun:test'

import { scope } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { AGENTS, type GroupId, type SettingsView } from '../../protocol.ts'
import { factorySettingsItems, modelPickItems, type FacSettingsModel } from './factory-settings.ts'
import type { Pop } from './pop.ts'

const view: SettingsView = {
  host: { factory: { tasks: { review: [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }] } } },
  app: {
    factory: {
      tasks: { code: [{ agent: 'claude' }, { agent: 'codex' }], review: [{ agent: 'claude', off: true }] },
    },
  },
  effective: { branchPrefix: 'duckdock/', factory: {} },
  source: null,
}
const groups: FacSettingsModel['groups'] = [
  { g: { id: 'main' as GroupId, name: 'Main' }, hosts: ['a', 'b'], wip: 2, on: 'on', busy: 1, total: 4, out: ['b'] },
  { g: { id: 'gpu' as GroupId, name: 'GPU' }, hosts: [], wip: undefined, on: 'off', busy: 0, total: 0, out: [] },
]

// Each row's pick, as what it writes: put (the app layer) or setHosts (each host of a group).
test('each pick writes the app layer or each host of a group, and keeps the other models of the list', async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const rows = factorySettingsItems(
    { host: 'box', view, groups, own: [], slots: undefined },
    {
      run: (p) => p,
      setPop: (p) => void pops.push(typeof p === 'function' ? p(pops.at(-1) ?? null)! : p!),
      clock: () => 0,
      put: async (patch) => void calls.push(['put', patch]),
      setHosts: async (hosts, f) => void calls.push(['hosts', hosts, f]),
      clearOwn: async (hosts) => void calls.push(['clear', hosts]),
    },
  )
  const row = (left: string) => rows.find((x) => x.left.startsWith(left))!
  const opt = async (left: string, key: string) => {
    row(left).run!()
    const c = pops.at(-1)!
    if (c.k !== 'choose') throw new Error('a choice')
    await c.opts[key]!()
  }
  await row(t('factorySettings.row.review')).run!() // on: the same reviewers on again
  await opt('Main', 'a') // by project: each host's own on cleared
  await opt('Main', '3')
  expect(row('GPU').run).toBeUndefined() // no hosts: nothing to set
  expect(calls).toEqual([
    ['put', { factory: { tasks: { review: [{ agent: 'claude' }] } } }],
    ['hosts', ['a', 'b'], { on: null }],
    ['hosts', ['a', 'b'], { wip: 3 }],
  ])

  // the builder: entry 1 of the list replaced, the rest kept; the pick goes back to this menu
  for (const a of AGENTS)
    void scope.emit('hosts.models', { host: 'box', key: `${a}/`, at: Infinity, r: { models: [] } })
  calls.length = 0
  row(t('factorySettings.row.builder')).run!()
  const m = pops.at(-1)!
  if (m.k !== 'menu' || m.kind !== 'modelPick') throw new Error('the model menu')
  const codex = modelPickItems(
    { host: 'box', q: '', pop: m },
    { call: async () => undefined as never, run: (p) => p, setPop: () => {} },
  ).find((x) => x.left === `Codex · ${t('common.default')}`)!
  await codex.run!()
  expect(calls).toEqual([['put', { factory: { tasks: { code: [{ agent: 'codex' }, { agent: 'codex' }] } } }]])
  void scope.emit('hosts.reset')
})
