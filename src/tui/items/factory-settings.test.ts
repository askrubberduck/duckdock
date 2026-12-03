import { expect, test } from 'bun:test'

import { scope } from '../../client/scope.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import { AGENTS, type ModelInfo, type SettingsView } from '../../protocol.ts'

// a listing answered, as the hosts domain keeps it, by "host/agent/project"; never asked again (at: Infinity)
const listings = {
  set: (k: string, l: { models: ModelInfo[]; until: number }) =>
    void scope.emit('hosts.models', {
      host: k.slice(0, k.indexOf('/')),
      key: k.slice(k.indexOf('/') + 1),
      at: Infinity,
      r: { models: l.models },
    }),
  clear: () => void scope.emit('hosts.reset'),
}
import {
  factorySettingsItems,
  modelPickItems,
  type FacSettingsActions,
  type FacSettingsModel,
} from './factory-settings.ts'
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
    dock: async (patch, ifEmpty) => void calls.push(['dock', patch, ...(ifEmpty ? [true] : [])]),
  }
}
const items = (pops: Pop[], calls: unknown[][], project: typeof p1 | 'host' = p1) =>
  factorySettingsItems(
    {
      host: 'box',
      project: project === 'host' ? undefined : project,
      view,
      providers: [],
      projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
      slots: undefined,
    },
    acts(pops, calls),
  )
const choice = (pops: Pop[]) => {
  const c = pops.at(-1)!
  if (c.k !== 'choose') throw new Error(`a choice, not ${c.k}`)
  return c
}

test("the project column shows a repo layer's value with its source", () => {
  const v: SettingsView = {
    ...view,
    repo: { factory: { retries: 3 } },
    from: { ...view.from, 'factory.retries': 'repo' },
  }
  const row = factorySettingsItems(
    {
      host: 'box',
      project: p1,
      view: v,
      providers: [],
      projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
      slots: undefined,
    },
    acts([], []),
  ).find((x) => x.id === 'key/retries/')!
  expect(row.left).toMatch(/\s3 repo\s/)
  expect(row.right).toBe('repo')
  // Held (the copy neither trusted nor opted in): marked so, the role too.
  const held: SettingsView = {
    ...view,
    repo: { factory: { retries: 3 }, roles: { pm: { agent: 'claude', brief: 'b' } } },
    repoHeld: true,
  }
  const its = factorySettingsItems(
    {
      host: 'box',
      project: p1,
      view: held,
      providers: [],
      projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
      slots: undefined,
    },
    acts([], []),
  )
  expect(its.find((x) => x.id === 'key/retries/')!.left).toContain(`3 ${t('factorySettings.held')}`)
  expect(its.find((x) => x.id === 'role/pm')!.right).toBe(t('factorySettings.held'))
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

test('a merge row: no edit where nothing merges, nor in the repo layer; a local reset of its last key drops its table', async () => {
  const at = (factory: object, repo: boolean) => {
    const pops: Pop[] = [],
      calls: unknown[][] = []
    const v = { ...view, local: { factory }, effective: { ...view.effective, factory } } as SettingsView
    factorySettingsItems(
      {
        host: 'box',
        project: p1,
        repoKey: 'github.com/o/r',
        repo,
        view: v,
        providers: [],
        projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
        slots: undefined,
      },
      { ...acts(pops, calls), call: (...a) => (a[1] !== 'settings.get' && calls.push(a), Promise.resolve(v as never)) },
    ).find((x) => x.id === 'key/merge.admin/project')!.run!()
    return { c: choice(pops), calls }
  }
  const off = at({}, false)
  expect([Object.keys(off.c.opts), off.c.text.endsWith(t('factorySettings.mergeOff'))]).toEqual([[], true])
  const repo = at({ merge: { admin: true } }, true)
  expect([Object.keys(repo.c.opts), repo.c.text.endsWith(t('factorySettings.mergeLocal', { copy: 'box' }))]).toEqual([
    [],
    true,
  ])
  const on = at({ merge: { admin: true } }, false)
  expect(Object.keys(on.c.opts)).toEqual(['p', 'r'])
  expect(on.c.hint).toContain(`r ${t('factorySettings.resetStops')}`)
  expect(at({ merge: { admin: true, serial: true } }, false).c.hint).not.toContain(t('factorySettings.resetStops'))
  await on.c.opts.r!()
  expect(on.calls).toEqual([['box', 'settings.setLocal', { project: p1, patch: { factory: { merge: null } } }]])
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

// All hosts: the host column edits the app layer through dock (dock.json), never settings.setHost.
const appItems = (pops: Pop[], a: FacSettingsActions) =>
  factorySettingsItems(
    {
      host: 'box',
      app: true,
      view: { ...view, app: { factory: { maxUsd: 3 } } },
      providers: [],
      projects: [],
      slots: undefined,
    },
    a,
  )
const prompted = (pops: Pop[], rows: ReturnType<typeof appItems>, id: string) => {
  rows.find((x) => x.id === id)!.run!()
  void choice(pops).opts.h!()
  const r = pops.at(-1)!
  if (r.k !== 'rename') throw new Error(`a prompt, not ${r.k}`)
  return r
}

test('dock.json missing while a host keeps a copy: a save into it asks first, y saves, any other key writes nothing', async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const takes = [{ hosts: ['box'], app: { branchPrefix: 'box/' } }]
  const menu: Pop = { k: 'menu', kind: 'facSettings', q: '', idx: 0, host: 'box' }
  const rows = factorySettingsItems(
    {
      host: 'box',
      app: true,
      view: { ...view, app: { factory: { maxUsd: 3 } } },
      dockNote: { takes, missing: true },
      providers: [],
      projects: [],
      slots: undefined,
    },
    acts(pops, calls),
  )
  const r = prompted(pops, rows, 'key/maxUsd/')
  pops.push({ ...r, up: menu })
  await r.save('5')
  const ask = choice(pops)
  expect(ask.text).toBe(t('settings.dockSaveNone', { host: 'box' }))
  expect(Object.keys(ask.opts)).toEqual(['y']) // n, esc or any other key: back, dock.json unchanged
  expect(ask.up).toBe(menu)
  expect(calls).toEqual([])
  await ask.opts.y!()
  expect(calls).toEqual([['dock', { factory: { maxUsd: 5 } }]])
})

test('All hosts: an edit is a dock patch; a gate off is null there (the bottom layer); no on, no host wip', async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const rows = appItems(pops, acts(pops, calls))
  expect(rows.some((x) => x.id === 'key/on/' || x.id === 'key/wip/host' || x.id === 'key/wip/project')).toBe(false)
  expect(rows.find((x) => x.id === 'key/maxUsd/')!.left).toMatch(/\s3\s/)
  const r = prompted(pops, rows, 'key/maxUsd/')
  expect(r.q).toBe('3')
  await r.save('5')
  expect(calls).toEqual([['dock', { factory: { maxUsd: 5 } }]])
  for (const a of AGENTS) listings.set(`box/${a}/`, { models: [], until: Infinity })
  rows.find((x) => x.id === 'key/decide.model/')!.run!()
  void choice(pops).opts.h!()
  const m = pops.at(-1)!
  if (m.k !== 'menu' || m.kind !== 'modelPick') throw new Error('the model menu')
  await modelPickItems({ host: 'box', q: '', pop: m }, acts(pops, calls))[0]!.run!()
  expect(calls.at(-1)).toEqual(['dock', { factory: { decide: { model: null } } }])
  listings.clear()
})

test("c clears the shown layer's value (the app's, the host's); r drops its pool; no provider rows for All hosts", async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const app = appItems(pops, acts(pops, calls))
  expect(app[0]!.left).toBe(`${t('factorySettings.layer')}: ${t('settings.allHosts')}`)
  app.find((x) => x.id === 'key/maxUsd/')!.run!()
  await choice(pops).opts.c!()
  expect(calls.at(-1)).toEqual(['dock', { factory: { maxUsd: null } }])
  app.find((x) => x.id === 'key/retries/')!.run!()
  expect(choice(pops).opts.c).toBeUndefined() // unset there: nothing to clear
  app.find((x) => x.id === 'pool/0')!.run!()
  expect(choice(pops).opts.r).toBeUndefined() // the app layer has no pool
  items(pops, calls, 'host').find((x) => x.id === 'key/maxUsd/')!.run!()
  await choice(pops).opts.c!()
  expect(calls.at(-1)).toEqual(['box', 'settings.setHost', { patch: { factory: { maxUsd: null } } }])
  items(pops, calls, 'host').find((x) => x.id === 'pool/0')!.run!()
  await choice(pops).opts.r!()
  expect(calls.at(-1)).toEqual(['box', 'settings.setHost', { patch: { factory: { reviewers: { pool: null } } } }])
  const out = { key: 'k', agent: 'codex', account: 'a', until: 0 } as never
  const rows = (a: boolean) =>
    factorySettingsItems(
      { host: 'box', app: a, view, providers: [out], projects: [], slots: undefined },
      acts(pops, calls),
    ).filter((x) => x.id?.startsWith('provider/')).length
  expect([rows(false), rows(true)]).toEqual([1, 0])
})

// A project with a repository: its column edits the repo layer (dock.json's repos) or, this host only, the local one.
const repoItems = (pops: Pop[], calls: unknown[][], v: SettingsView, repo = true) =>
  factorySettingsItems(
    {
      host: 'box',
      project: p1,
      repoKey: 'github.com/o/r',
      repo,
      view: v,
      providers: [],
      projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
      slots: undefined,
    },
    acts(pops, calls),
  )

test('the repo layer: on writes true, then Off false, into dock.json repos; this host only writes local', async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  repoItems(pops, calls, view).find((x) => x.id === 'key/on/')!.run!()
  await choice(pops).opts.p!()
  expect(calls.at(-1)).toEqual(['dock', { repos: { 'github.com/o/r': { factory: { on: true } } } }])
  const on: SettingsView = { ...view, repo: { factory: { on: true } }, from: { ...view.from, 'factory.on': 'repo' } }
  repoItems(pops, calls, on).find((x) => x.id === 'key/on/')!.run!()
  await choice(pops).opts.p!()
  expect(calls.at(-1)).toEqual(['dock', { repos: { 'github.com/o/r': { factory: { on: false } } } }])
  // the pool: the repo's own list, else the host's
  await repoItems(pops, calls, view).find((x) => x.id === 'pool/1')!.shift!(-1)
  expect(calls.at(-1)).toEqual([
    'dock',
    {
      repos: {
        'github.com/o/r': {
          factory: { reviewers: { pool: [{ agent: 'claude', model: 'opus' }, { agent: 'codex' }] } },
        },
      },
    },
  ])
  const local = repoItems(pops, calls, view, false)
  expect(local.find((x) => x.id === 'layer')!.left).toBe(
    `${t('settings.repo.layer')}: ${t('settings.repo.layerHere', { host: 'box' })}`,
  )
  local.find((x) => x.id === 'key/on/')!.run!()
  await choice(pops).opts.p!() // the effective on's opposite: view's factory is on
  expect(calls.at(-1)).toEqual(['box', 'settings.setLocal', { project: p1, patch: { factory: { on: false } } }])
})

test('the repo layer: a held copy shows held; a value another layer overrides, not applied here', () => {
  const v: SettingsView = {
    ...view,
    repo: { factory: { maxUsd: 4, retries: 3 }, roles: { pm: { agent: 'claude', brief: 'b' } } },
    from: { ...view.from, 'factory.retries': 'repo' },
  }
  const rows = repoItems([], [], v)
  expect(rows.find((x) => x.id === 'key/maxUsd/')!.right).toBe(`local · ${t('factorySettings.notApplied')}`)
  expect(rows.find((x) => x.id === 'key/retries/')!.right).toBe('repo')
  const held = repoItems([], [], { ...v, from: view.from, repoHeld: true }) // held: nothing comes from it
  expect(held.some((x) => x.left === t('settings.repo.held', { host: 'box' }))).toBe(true)
  expect(held.find((x) => x.id === 'key/retries/')!.right).toBe(
    `${t('factorySettings.from.default')} · ${t('factorySettings.held')}`,
  )
  expect(held.find((x) => x.id === 'role/pm')!.right).toContain(t('factorySettings.held'))
})

test("a copy's origin off the approved one: said, confirmed with the origin shown; a removed remote has nothing to confirm", async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = []
  const rows = (now: string | null) =>
    factorySettingsItems(
      {
        host: 'box',
        project: p1,
        repoKey: 'github.com/o/s',
        repo: true,
        view: { ...view, repoHeld: true, originChanged: { was: 'git@github.com:o/r.git', now } },
        providers: [],
        projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
        slots: undefined,
      },
      acts(pops, calls),
    )
  const moved = rows('https://github.com/o/s.git')
  expect(
    moved.some((x) => x.left.includes('git@github.com:o/r.git') && x.left.includes('https://github.com/o/s.git')),
  ).toBe(true)
  await moved.find((x) => x.id === 'approveOrigin')!.run!()
  expect(calls.at(-1)).toEqual(['box', 'settings.approveOrigin', { project: p1, now: 'https://github.com/o/s.git' }])
  expect(rows(null).find((x) => x.id === 'approveOrigin')).toBeUndefined()
})

test("the layer row and the opt-in keep the popup and run through run; a file-set key and a role it lacks are not the repo's to edit", async () => {
  const pops: Pop[] = [],
    calls: unknown[][] = [],
    ran: unknown[] = []
  const a = { ...acts(pops, calls), run: (p: Promise<unknown>) => (ran.push(p), p) }
  const v: SettingsView = {
    ...view,
    file: { factory: { stallTurns: 6 } },
    from: { ...view.from, 'factory.stallTurns': 'file' },
    host: { ...view.host, roles: { pm: { agent: 'claude', brief: 'h' } } },
    repoHeld: true,
  }
  const rows = factorySettingsItems(
    {
      host: 'box',
      project: p1,
      repoKey: 'github.com/o/r',
      repo: true,
      view: v,
      providers: [],
      projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
      slots: undefined,
    },
    a,
  )
  const layer = rows.find((x) => x.id === 'layer')!
  expect(layer.keep).toBe(true)
  await layer.run!()
  const opt = rows.find((x) => x.id === 'useRepo')!
  expect(opt.keep).toBe(true)
  await opt.run!()
  expect(calls.at(-1)).toEqual(['box', 'settings.useRepo', { project: p1, on: true }])
  expect(ran.length).toBe(2)
  rows.find((x) => x.id === 'key/stallTurns/')!.run!()
  expect(choice(pops).opts.p).toBeUndefined()
  rows.find((x) => x.id === 'role/pm')!.run!()
  expect(choice(pops).opts.d).toBeUndefined() // the host's role, not the repo's
})

test('dock.json missing while hosts keep a copy: Take writes one (only into an empty file); copies that differ, one each; unparseable: All hosts shows nothing, a project its local layer', async () => {
  const calls: unknown[][] = []
  const model = (dockNote: FacSettingsModel['dockNote'], app = true) =>
    factorySettingsItems(
      {
        host: 'box',
        app,
        project: app ? undefined : p1,
        repoKey: app ? undefined : 'github.com/me/demo',
        repo: !app,
        view,
        dockNote,
        providers: [],
        projects: [{ id: p1, name: 'demo', trustMode: 'ask' }],
        slots: undefined,
      },
      acts([], calls),
    )
  const take = { branchPrefix: 'box/', factory: { maxUsd: 3 } }
  const rows = model({ takes: [{ hosts: ['box', 'b2'], app: take }], missing: true })
  expect(rows.map((x) => x.left)).toContain(t('settings.dockNone', { host: 'box, b2' }))
  await rows.find((x) => x.id === 'takeDock/box,b2')!.run!()
  expect(calls).toEqual([['dock', take, true]])
  // Copies that differ: said, one Take each.
  const two = model({
    takes: [
      { hosts: ['box'], app: take },
      { hosts: ['b2'], app: {} },
    ],
    missing: false,
  })
  expect(two.find((x) => x.left.startsWith(t('settings.dockEmpty', { host: 'box, b2' })))?.left).toContain(
    t('settings.dockDiffer'),
  )
  expect(two.filter((x) => x.id?.startsWith('takeDock/')).map((x) => x.id)).toEqual(['takeDock/box', 'takeDock/b2'])
  const error = '/x/dock.json: JSON Parse error'
  expect(model({ error }).map((x) => x.left)).toEqual([
    `${t('factorySettings.layer')}: ${t('settings.allHosts')}`,
    t('settings.dockBad', { error }),
  ])
  // A project's column: its local layer, editable, the repository's layer not offered.
  const local = model({ error }, false)
  expect(local.map((x) => x.left)).toContain(t('settings.dockBad', { error }))
  expect(local.find((x) => x.id === 'layer')!.left).toContain(t('settings.repo.layerHere', { host: 'box' }))
  expect(local.find((x) => x.id === 'key/maxUsd/')!.left).toMatch(/\s8\s+9/)
})
