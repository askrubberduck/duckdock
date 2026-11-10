import { expect, test } from 'bun:test'

import { FACTORY_KEYS } from '../../client/factory-keys.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import { AGENTS, type ModelInfo, type ReviewerEntry, type SettingsView } from '../../protocol.ts'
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

test("a decision key: project off writes 'off' (over the host's), host off removes it, a pick writes its spec", async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const pick = async (project: typeof p1 | 'host', layer: 'p' | 'h', key: string) => {
    items(pops, calls, project).find((x) => x.id === 'key/decide.model/')!.run!()
    void choice(pops).opts[layer]!()
    await choice(pops).opts[key]!()
    return calls.at(-1)
  }
  expect(await pick(p1, 'p', 'o')).toEqual([
    'box',
    'settings.setLocal',
    { project: p1, patch: { factory: { decide: { model: 'off' } } } },
  ])
  expect(await pick('host', 'h', 'o')).toEqual([
    'box',
    'settings.setHost',
    { patch: { factory: { decide: { model: null } } } },
  ])
  // no loadout: the aliases, opus the first claude one
  expect(await pick(p1, 'p', '1')).toEqual([
    'box',
    'settings.setLocal',
    { project: p1, patch: { factory: { decide: { model: 'claude:opus' } } } },
  ])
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

const OPUS: ModelInfo = { id: 'opus', name: 'Opus', efforts: ['low', 'high'] },
  HAIKU: ModelInfo = { id: 'haiku', name: 'Haiku', efforts: [] }

test("a pool entry's e cycles its model's listed efforts, blank last; unlisted: typed; not loaded: nothing", async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const pool = (effort?: string): ReviewerEntry[] => [
    { agent: 'codex' },
    { agent: 'claude', model: 'opus', ...(effort && { effort }) },
  ]
  listings.set('box/claude/', { models: null, until: Infinity })
  items(pops, calls, 'host').find((x) => x.id === 'pool/1')!.run!()
  await choice(pops).opts.e!()
  expect(calls).toEqual([])
  listings.set('box/claude/', { models: [HAIKU], until: Infinity })
  items(pops, calls, 'host').find((x) => x.id === 'pool/1')!.run!()
  void choice(pops).opts.e!()
  const typed = pops.at(-1)!
  if (typed.k !== 'rename') throw new Error(`a prompt, not ${typed.k}`)
  await typed.save('max')
  expect(calls.at(-1)).toEqual([
    'box',
    'settings.setHost',
    { patch: { factory: { reviewers: { pool: pool('max') } } } },
  ])
  listings.set('box/claude/', { models: [OPUS], until: Infinity })
  items(pops, calls, 'host').find((x) => x.id === 'pool/1')!.run!()
  await choice(pops).opts.e!()
  expect(calls.at(-1)).toEqual([
    'box',
    'settings.setHost',
    { patch: { factory: { reviewers: { pool: pool('low') } } } },
  ])
  view.host.factory!.reviewers!.pool = pool('high')
  items(pops, calls, 'host').find((x) => x.id === 'pool/1')!.run!()
  await choice(pops).opts.e!()
  expect(calls.at(-1)).toEqual(['box', 'settings.setHost', { patch: { factory: { reviewers: { pool: pool() } } } }])
  view.host.factory!.reviewers!.pool = pool()
  listings.clear()
})

test("a pool entry's new model keeps its effort if listed with it (or unlisted), else drops it", async () => {
  listings.set('box/claude/', {
    models: [OPUS, HAIKU],
    until: Infinity,
  })
  view.host.factory!.reviewers!.pool = [{ agent: 'codex' }, { agent: 'claude', model: 'sonnet', effort: 'high' }]
  const pick = async (id: string) => {
    const pops: Pop[] = [],
      calls: unknown[][] = []
    items(pops, calls, 'host').find((x) => x.id === 'pool/1')!.run!()
    void choice(pops).opts.m!()
    const m = pops.at(-1)!
    if (m.k !== 'menu' || !m.pick) throw new Error('the model menu')
    await m.pick.set('claude', id)
    return (calls.at(-1)![2] as { patch: { factory: { reviewers: { pool: unknown[] } } } }).patch.factory.reviewers
      .pool[1]
  }
  expect(await pick('opus')).toEqual({ agent: 'claude', model: 'opus', effort: 'high' })
  expect(await pick('haiku')).toEqual({ agent: 'claude', model: 'haiku' })
  expect(await pick('gpt-x')).toEqual({ agent: 'claude', model: 'gpt-x', effort: 'high' })
  view.host.factory!.reviewers!.pool = [{ agent: 'codex' }, { agent: 'claude', model: 'opus' }]
  listings.clear()
})
