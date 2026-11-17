import { expect, test } from 'bun:test'

import { FACTORY_KEYS } from '../../client/factory-keys.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import { AGENTS, type ModelInfo, type SettingsView } from '../../protocol.ts'
import { listings } from '../listing.ts'
import { factorySettingsItems, modelPickItems, type FacSettingsActions } from './factory-settings.ts'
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
      slots: undefined,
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

// The modelPick menu opened by an agent or gate row, in the given layer.
const picker = (pops: Pop[], calls: unknown[][], project: typeof p1 | 'host', id: string, layer: 'p' | 'h' | 'm') => {
  items(pops, calls, project).find((x) => x.id === id)!.run!()
  void choice(pops).opts[layer]!()
  return (q = '') => {
    const m = pops.at(-1)! // the latest: an effort or fast change keeps the menu on its new config
    if (m.k !== 'menu' || m.kind !== 'modelPick') throw new Error('the model menu')
    return modelPickItems(
      { host: 'box', project: project === 'host' ? undefined : project, q, pop: m },
      acts(pops, calls),
    )
  }
}

test("a gate: Off and TypeSafe over claude's models; off writes false on the host and in a project, over the layers under it", async () => {
  for (const a of AGENTS) for (const k of [`box/${a}/p1`, `box/${a}/`]) listings.set(k, { models: [], until: Infinity })
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const rows = picker(pops, calls, p1, 'key/decide.model/', 'p')()
  expect(rows.slice(0, 3).map((x) => x.left)).toEqual([
    'Off',
    'TypeSafe (jev-latest)',
    `claude · ${t('common.default')}`,
  ])
  expect(rows.some((x) => x.left.startsWith('codex'))).toBe(false) // never an agent with tools
  await rows[0]!.run!()
  expect(calls.at(-1)).toEqual([
    'box',
    'settings.setLocal',
    { project: p1, patch: { factory: { decide: { model: false } } } },
  ])
  await picker(pops, calls, 'host', 'key/decide.model/', 'h')()[0]!.run!()
  expect(calls.at(-1)).toEqual(['box', 'settings.setHost', { patch: { factory: { decide: { model: false } } } }])
  await picker(pops, calls, p1, 'key/watch.model/', 'p')()[1]!.run!()
  expect(calls.at(-1)).toEqual([
    'box',
    'settings.setLocal',
    { project: p1, patch: { factory: { watch: { model: { agent: 'typesafe' } } } } },
  ])
  listings.clear()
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

test('add reviewer picks from the listed models (default, listed, typed) and appends the entry', async () => {
  for (const a of AGENTS) listings.set(`box/${a}/p1`, { models: [], until: Infinity })
  listings.set('box/claude/p1', { models: [{ id: 'sonnet-5', name: 'Sonnet 5' } as never], until: Infinity })
  const pops: Pop[] = [],
    calls: unknown[][] = []
  items(pops, calls).find((x) => x.id === 'pool/add')!.run!()
  const m = pops.at(-1)!
  if (m.k !== 'menu' || m.kind !== 'modelPick') throw new Error('the model menu')
  const rows = (q: string) =>
    modelPickItems({ host: 'box', project: p1, q, pop: { ...m, q } }, { ...acts(pops, calls) })
  const claude = rows('').filter((x) => x.left.startsWith('claude'))
  expect(claude.map((x) => x.left)).toEqual([`claude · ${t('common.default')}`, 'claude · Sonnet 5'])
  calls.length = 0
  await claude[1]!.run!()
  expect(calls).toEqual([
    [
      'box',
      'settings.setLocal',
      {
        project: p1,
        patch: {
          factory: {
            reviewers: {
              pool: [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }, { agent: 'claude', model: 'sonnet-5' }],
            },
          },
        },
      },
    ],
  ])
  expect(rows('gpt-x').some((x) => x.left === `codex · ${t('models.use', { id: 'gpt-x' })}`)).toBe(true)
  listings.clear()
})

const OPUS: ModelInfo = { id: 'opus', name: 'Opus', efforts: ['low', 'high'], fast: 'fast' }

test("the builder's pick, as the chat's menu: effort and fast cycle in place, each written whole at once", async () => {
  for (const a of AGENTS) listings.set(`box/${a}/`, { models: a === 'claude' ? [OPUS] : [], until: Infinity })
  view.host.factory!.builder = { agent: 'claude', model: 'opus' }
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const rows = picker(pops, calls, 'host', 'key/builder/', 'h')
  const at = (left: string) => rows().find((x) => x.left.startsWith(left))!
  await at(t('models.effort')).run!()
  expect(calls.at(-1)).toEqual([
    'box',
    'settings.setHost',
    { patch: { factory: { builder: { agent: 'claude', model: 'opus', effort: 'low' } } } },
  ])
  expect(at(t('models.effort')).left).toBe(`${t('models.effort')}: low`) // the menu kept, on the new config
  await at(t('models.fast')).run!()
  expect(calls.at(-1)).toEqual([
    'box',
    'settings.setHost',
    { patch: { factory: { builder: { agent: 'claude', model: 'opus', effort: 'low', fast: true } } } },
  ])
  delete view.host.factory!.builder
  listings.clear()
})
