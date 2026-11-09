import { expect, test } from 'bun:test'

import { FACTORY_KEYS } from '../../client/factory-keys.ts'
import { asProjectId } from '../../ids.ts'
import type { SettingsView } from '../../protocol.ts'
import { factorySettingsItems, type FacSettingsActions } from './factory-settings.ts'
import type { Pop } from './pop.ts'

const p1 = asProjectId('p1')
const view: SettingsView = {
  host: { factory: { maxUsd: 8, reviewers: { pool: [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }] } } },
  local: { factory: { maxUsd: 9 } },
  from: { 'factory.maxUsd': 'local', 'factory.reviewers.pool': 'host' },
  effective: { branchPrefix: 'duckdock/', factory: { maxUsd: 9 } },
  source: null,
}
function acts(pops: Pop[], calls: unknown[][]): FacSettingsActions {
  return {
    call: (...a) => (calls.push(a), Promise.resolve(undefined as never)),
    run: (p) => p,
    setPop: (p) => void pops.push(typeof p === 'function' ? p(pops.at(-1) ?? null)! : p!),
    clock: () => 0,
    load: async () => {},
  }
}
const items = (pops: Pop[], calls: unknown[][], project: typeof p1 | 'host' = p1) =>
  factorySettingsItems(
    {
      host: 'box',
      project: project === 'host' ? undefined : project,
      view,
      providers: [],
      projects: [{ id: p1, name: 'demo' }],
    },
    acts(pops, calls),
  )
const choice = (pops: Pop[]) => {
  const c = pops.at(-1)!
  if (c.k !== 'choose') throw new Error(`a choice, not ${c.k}`)
  return c
}

test('a row per factory key, from the descriptors', () => {
  expect(items([], []).filter((x) => x.id?.startsWith('key/')).length).toBe(FACTORY_KEYS.length)
  const row = items([], []).find((x) => x.id === 'key/maxUsd/')!
  expect(row.left).toMatch(/cost cap per task, \$\s+8\s+9/)
  expect(row.right).toBe('local')
  // a default host value shows with *
  expect(items([], []).find((x) => x.id === 'key/retries/')!.left).toMatch(/\s2\*\s/)
})

test('r resets the project value (setLocal with null); h writes the host value (setHost)', async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  items(pops, calls).find((x) => x.id === 'key/maxUsd/')!.run!()
  await choice(pops).opts.r!()
  expect(calls).toEqual([['box', 'settings.setLocal', { project: p1, patch: { factory: { maxUsd: null } } }]])
  void choice(pops).opts.h!()
  const r = pops.at(-1)!
  if (r.k !== 'rename') throw new Error(`a prompt, not ${r.k}`)
  await r.save('12')
  expect(calls.at(-1)).toEqual(['box', 'settings.setHost', { patch: { factory: { maxUsd: 12 } } }])
  await expect(r.save('x')).rejects.toThrow('Not a value')
})

test("a pool entry's move writes the whole list to the edited layer", async () => {
  const calls: unknown[][] = []
  await items([], calls, 'host').find((x) => x.id === 'pool/1')!.shift!(-1)
  expect(calls).toEqual([
    [
      'box',
      'settings.setHost',
      { patch: { factory: { reviewers: { pool: [{ agent: 'claude', model: 'opus' }, { agent: 'codex' }] } } } },
    ],
  ])
})
