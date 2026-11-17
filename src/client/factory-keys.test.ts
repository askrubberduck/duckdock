import { expect, test } from 'bun:test'

import { effective, merge } from '../hostd/settings.ts'
import type { SettingsView } from '../protocol.ts'
import { configPatch, FACTORY_KEYS, patchAt, poolOf, rolesOf, rowOf, valueOf, type FacKey } from './factory-keys.ts'

const key = (path: string, scope?: FacKey['scope']) => FACTORY_KEYS.find((k) => k.path === path && k.scope === scope)!
const view: Pick<SettingsView, 'host' | 'local' | 'file' | 'from' | 'effective'> = {
  host: { factory: { on: true, maxUsd: 8, wip: 4 }, roles: { pm: { agent: 'claude', brief: 'h' } } },
  file: { factory: { maxUsd: 12, stallTurns: 6 } },
  local: { factory: { maxUsd: 9 } },
  from: { 'factory.on': 'host', 'factory.maxUsd': 'local', 'factory.stallTurns': 'file', 'roles.pm': 'host' },
  effective: { branchPrefix: 'duckdock/', factory: { on: true, maxUsd: 9, stallTurns: 6 } },
}

test('a row reads each layer and the layer hostd names; a file value a local one beats is struck', () => {
  expect(rowOf(view, key('maxUsd'))).toEqual({
    app: undefined,
    host: 8,
    repo: undefined,
    file: 12,
    local: 9,
    eff: 9,
    from: 'local',
    struck: true,
  })
  expect(rowOf(view, key('stallTurns'))).toMatchObject({ eff: 6, from: 'file', struck: false })
  expect(rowOf(view, key('retries'))).toMatchObject({ eff: 2, from: 'default' })
  expect(rowOf(view, key('on'))).toMatchObject({ eff: true, from: 'host' })
  // The host's wip is the host's shared ceiling, a project's wip its own.
  expect(rowOf(view, key('wip', 'host'))).toMatchObject({ eff: 4, from: 'host' })
  expect(rowOf(view, key('wip', 'project'))).toMatchObject({ eff: 1, from: 'default' })
})

test('a key is one entry: a row of its own, a patch at its path, its value parsed by its kind', () => {
  const k: FacKey = { path: 'classes.huge.maxUsd', group: 'classes', kind: 'usd', min: 0.01, label: 'classes.maxUsd' }
  expect(rowOf({ ...view, local: { factory: { classes: { huge: { maxUsd: 40 } } } } }, k).local).toBe(40)
  expect(patchAt(k.path, null)).toEqual({ factory: { classes: { huge: { maxUsd: null } } } })
  expect([valueOf(k, '2.5'), valueOf(k, '0'), valueOf(k, 'x')]).toEqual([2.5, undefined, undefined])
  expect([valueOf(key('weekUsd'), 'off'), valueOf(key('retries'), '1.5')]).toEqual([false, undefined])
})

test("the pool is one value: the project's replaces the host's; roles list every layer's names", () => {
  expect(poolOf(view)).toMatchObject({ from: 'default', list: [{ agent: 'codex' }, { agent: 'claude' }] })
  const pool = [{ agent: 'claude' as const, model: 'opus' }]
  expect(
    poolOf({ ...view, local: { factory: { reviewers: { pool } } }, from: { 'factory.reviewers.pool': 'local' } }).list,
  ).toBe(pool)
  expect(rolesOf({ ...view, local: { roles: { qa: { agent: 'claude', brief: 'l' } } } }).map((r) => r.name)).toEqual([
    'pm',
    'qa',
  ])
})

test("a gate's off is false over a lower layer's gate, so a host turns off the app's; null only in the app layer", () => {
  const k = key('decide.model'),
    app = { factory: { decide: { model: { agent: 'typesafe' as const } } } }
  expect(configPatch(k, true, null)).toEqual(patchAt(k.path, null))
  const host = merge({ factory: { on: true } }, configPatch(k, false, null))
  expect(effective(host, null, undefined, app).factory?.decide?.model).toBe(false)
})
