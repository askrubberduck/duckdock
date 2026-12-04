import { afterEach, expect, test } from 'bun:test'

import { checkProject, effective, layersFrom, merge } from '../hostd/settings.ts'
import { t } from '../i18n/index.ts'
import { asProjectId } from '../ids.ts'
import type { ProjectSettings, SettingsView } from '../protocol.ts'
import {
  autoCap,
  autoOf,
  configPatch,
  editableIn,
  FACTORY_KEYS,
  keyPatch,
  mergeLock,
  notApplied,
  patchAt,
  poolOf,
  resetStops,
  repoFirst,
  rolesOf,
  withCap,
  rowOf,
  shown,
  valueOf,
  valueWarn,
  writeKey,
  type FacKey,
} from './factory-keys.ts'
import { createMockClient } from './mock.ts'
import { resetStore } from './store.ts'

afterEach(resetStore)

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
  expect(poolOf(view, 'review')).toMatchObject({ from: 'default', list: [{ agent: 'codex' }, { agent: 'claude' }] })
  const pool = [{ agent: 'claude' as const, model: 'opus' }]
  expect(
    poolOf(
      { ...view, local: { factory: { tasks: { review: pool } } }, from: { 'factory.tasks.review': 'local' } },
      'review',
    ).list,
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

test("a key the trusted file sets is read-only in a project's layers, the repo's and the local one", () => {
  const r = rowOf(view, key('stallTurns'))
  expect([editableIn(r, 'repo'), editableIn(r, 'local'), editableIn(r, 'host'), editableIn(r, 'app')]).toEqual([
    false,
    false,
    true,
    true,
  ])
  expect(editableIn(rowOf(view, key('maxUsd')), 'repo')).toBe(true)
})

test('the repo layer: not applied where its own value does not win; first unless the local layer sets factory or roles', () => {
  expect([notApplied(3, 'local'), notApplied(3, 'repo'), notApplied(undefined, 'host')]).toEqual([true, false, false])
  expect([repoFirst(undefined), repoFirst({}), repoFirst({ roles: {} }), repoFirst({ factory: {} })]).toEqual([
    true,
    true,
    false,
    false,
  ])
  expect(poolOf({ host: { factory: { tasks: { review: [{ agent: 'codex' }] } } } }, 'review').under).toEqual([
    { agent: 'codex' },
  ])
})

test('the auto-pass rules are one list per layer, none by default; a cap is over 0, its turns whole', () => {
  expect(autoOf(view)).toMatchObject({ from: 'default', list: [] })
  const auto = [{ from: 'agent' as const, maxUsd: 3 }]
  expect(autoOf({ ...view, local: { factory: { auto } }, from: { 'factory.auto': 'local' } }).list).toBe(auto)
  expect([
    autoCap('maxUsd', '2.5'),
    autoCap('maxTurns', '2.5'),
    autoCap('maxUsd', '0'),
    autoCap('maxTurns', ''),
  ]).toEqual([2.5, undefined, undefined, null])
  expect([withCap(auto[0]!, 'maxTurns', 4), withCap(auto[0]!, 'maxUsd', null)]).toEqual([
    { from: 'agent', maxUsd: 3, maxTurns: 4 },
    { from: 'agent' },
  ])
})

test('no unlocked edit, in any layer, writes the first merge table of that layer; merge rows: the local layer that has one', () => {
  const sample = (k: FacKey) =>
    ({
      bool: true,
      int: 2,
      usd: 2,
      pick: k.picks?.[0],
      text: 'Ready',
      list: ['x'],
      agent: { agent: 'claude' },
      gate: false,
    })[k.kind]
  const edits = FACTORY_KEYS.flatMap((k) => (['app', 'host', 'repo', 'local'] as const).map((layer) => ({ k, layer })))
  const bases = { host: { factory: { on: true } }, app: {}, repo: {}, local: {} }
  const of = (b: typeof bases) => effective(b.host, null, b.local, b.app, b.repo)
  expect(edits.filter(({ k }) => k.path.startsWith('merge.')).length).toBe(8)
  for (const { k, layer } of edits) {
    const v = { ...bases, effective: of(bases) }
    if (mergeLock(v, k, layer)) continue
    expect(k.path.startsWith('merge.')).toBe(false)
    const x = { ...bases, [layer]: merge<object>(bases[layer], keyPatch(v, k, layer, sample(k))) }
    expect([k.path, layer, of(x).factory?.merge]).toEqual([k.path, layer, undefined])
  }
  // the layers with a merge table (an empty one merges too) -> the lock in the local layer, in the repo layer
  const admin = key('merge.admin', 'project'),
    on = { factory: { on: true } },
    m = { factory: { merge: {} } }
  const locks = (app: object, host: object, repo: object, file: object, local: object) => {
    const v = {
      local,
      from: layersFrom(host, file, local, app, repo),
      effective: effective(host, file, local, app, repo),
    }
    return [mergeLock(v, admin, 'local'), mergeLock(v, admin, 'repo')]
  }
  expect([
    locks({}, on, {}, {}, {}),
    locks(m, on, {}, {}, {}),
    locks({}, { factory: { on: true, merge: {} } }, {}, {}, {}),
    locks({}, on, m, {}, {}),
    locks({}, on, m, m, {}),
    locks({}, on, {}, {}, m),
    locks({}, on, m, m, m),
    locks({}, { factory: { on: false } }, {}, {}, m),
  ]).toEqual([
    ['mergeOff', 'mergeOff'],
    ['mergeIn.app', 'mergeIn.app'],
    ['mergeIn.host', 'mergeIn.host'],
    ['mergeIn.repo', 'mergeIn.repo'],
    ['mergeIn.file', 'mergeIn.file'],
    [undefined, 'mergeLocal'],
    [undefined, 'mergeLocal'],
    ['mergeOff', 'mergeOff'],
  ])
})

test('a reset warns when its table goes and no applied layer under it merges: a held repo layer, an untrusted file do not', () => {
  const k = key('merge.admin', 'project'),
    m = { factory: { merge: { signoff: 'always' as const } } },
    local = { factory: { merge: { admin: true } } },
    trust = (state: 'trusted' | 'changed') => ({ trust: { state, hash: 'h', source: 'duckdock' as const } })
  const stops = (v: object, unsafe = false) => resetStops({ host: {}, local, ...v }, k, unsafe)
  expect([
    stops({}),
    stops({ repo: m, repoHeld: true }),
    stops({ file: m, ...trust('changed') }),
    stops({ file: m }),
    stops({ file: m, ...trust('trusted') }, true),
    stops({ repo: m }, true),
  ]).toEqual(Array(6).fill(true))
  expect([
    stops({ app: m }),
    stops({ host: m }),
    stops({ repo: m }),
    stops({ file: m, ...trust('trusted') }),
    stops({ local: { factory: { merge: { admin: true, serial: true } } } }),
    stops({ local: { factory: { merge: { serial: true } } } }), // nothing of its own to reset
    stops({ local: { factory: { merge: {} } } }),
    resetStops({ host: {}, local: { factory: { intake: { status: 'R' } } } }, key('intake.status', 'project'), false),
  ]).toEqual(Array(8).fill(false))
})

test("a reset of a merge or intake table's last key drops the table in that layer; another key of it stays", () => {
  const cases = [
    ['merge.signoff', { merge: { signoff: 'always' } }, {}],
    ['merge.admin', { merge: { admin: true, serial: true } }, { merge: { serial: true } }],
    ['merge.admin', { merge: { signoff: 'always', admin: true } }, { merge: { signoff: 'always' } }],
    ['intake.status', { intake: { status: 'Ready' } }, {}],
    ['merge.admin', { merge: { serial: true } }, { merge: { serial: true } }], // an unset key's reset
    ['merge.admin', { merge: {} }, { merge: {} }],
  ] as const
  for (const [path, factory, left] of cases)
    for (const layer of ['repo', 'local'] as const) {
      const own = { factory } as ProjectSettings
      const after = merge<object>(own, keyPatch({ host: {}, [layer]: own }, key(path, 'project'), layer, null))
      expect(after).toEqual({ factory: left })
      expect(checkProject(after, 'local')).toEqual({ factory: left } as ProjectSettings)
    }
})

test('a list is one text and back: braces keep their commas, any value survives', () => {
  const k = key('protected')
  for (const xs of [
    ['src/**/*.{ts,tsx}', '.github/**'],
    ['{a,{b,c}}/*', 'x'],
    ['a,b', '{', '}', '"q"', 'a"b', 'c"d', ' s ', 'x\ny', 'back\\slash', '[]'],
    ['a{', 'b'],
    ['a}', '{b,c}'],
    ['my test', 'test'],
    ['[]'],
    [],
  ])
    expect(valueOf(k, shown(xs))).toEqual(xs)
  expect(valueOf(k, 'a/**, b/{x,y}\nc,')).toEqual(['a/**', 'b/{x,y}', 'c'])
  expect([valueOf(k, ''), valueOf(k, ' , ')]).toEqual([undefined, undefined])
  // braces it cannot keep whole: refused, never cut into other paths
  for (const x of ['{a,{b,{c,d}}}/**', 'a/{b,c', 'a}, b', '{a\nb}', 'ok/**, {']) expect(valueOf(k, x)).toBeUndefined()
  expect([valueOf(k, '["a", " "]'), valueOf(k, '[""]')]).toEqual([undefined, undefined]) // a blank glob guards nothing
  expect(valueOf(k, '[ab]/**, c')).toEqual(['[ab]/**', 'c'])
})

test('hostd names the layer of a list and of a nested key; a held or untrusted layer sets neither', () => {
  const repo = {
    factory: { check: ['t'], protected: ['a/**'], intake: { status: 'R' }, merge: { signoff: 'always' as const } },
  }
  const host = { factory: { on: true, protected: ['h/**'] } }
  const row = (applied: ProjectSettings | undefined, path: string) => {
    const k = key(path, path === 'protected' ? undefined : 'project')
    return rowOf(
      { host, repo, from: layersFrom(host, null, {}, {}, applied), effective: effective(host, null, {}, {}, applied) },
      k,
    )
  }
  const paths = ['check', 'protected', 'intake.status', 'merge.signoff']
  expect(paths.map((p) => [row(repo, p).from, row(repo, p).eff])).toEqual([
    ['repo', ['t']],
    ['repo', ['a/**']],
    ['repo', 'R'],
    ['repo', 'always'],
  ])
  expect(paths.map((p) => [row(undefined, p).from, row(undefined, p).eff])).toEqual([
    ['default', undefined],
    ['host', ['h/**']],
    ['default', undefined],
    ['default', 'protected'],
  ])
})

// The mock's merging project (local's demo): edits through writeKey, each reload counted; local: its stored layer.
async function merging(factory: object) {
  const c = createMockClient(),
    project = asProjectId('p1'),
    errs: unknown[] = []
  const get = () => c.call('local', 'settings.get', { project })
  const other = (f: object | null) => c.call('local', 'settings.setLocal', { project, patch: { factory: f } })
  await other(null)
  await other({ on: true, ...factory })
  let reloads = 0
  const edit = (path: string, x: unknown, seen = false, layer: 'local' | 'repo' = 'local') =>
    writeKey(
      c.call,
      { host: 'local', project, k: key(path, 'project'), layer, x, seen, unsafe: false },
      (patch) => c.call('local', 'settings.setLocal', { project, patch: patch as ProjectSettings }),
      async () => void reloads++,
    ).catch((e: Error) => void errs.push(e.message))
  return { other, edit, errs, reloads: () => reloads, merge: async () => (await get()).local?.factory?.merge }
}

test('two clients: an edit judged by the settings as they are now, not by the page', async () => {
  // the other client reset merge; this page still shows it on
  const a = await merging({ merge: { signoff: 'always' } })
  await a.other({ merge: null })
  await a.edit('merge.signoff', 'protected')
  expect([await a.merge(), a.errs, a.reloads()]).toEqual([undefined, [t('factorySettings.changed')], 1])
  // the other client added a key: the reset (its warning seen) drops its own key alone
  const b = await merging({ merge: { signoff: 'always' } })
  await b.other({ merge: { serial: true } })
  await b.edit('merge.signoff', null, true)
  expect([await b.merge(), b.errs]).toEqual([{ serial: true }, []])
})

test('two quick resets: the second would turn merging off unsaid, so it is refused; seen, it drops the table', async () => {
  const a = await merging({ merge: { signoff: 'always', admin: true } })
  await Promise.all([a.edit('merge.signoff', null), a.edit('merge.admin', null)])
  expect([await a.merge(), a.errs, a.reloads()]).toEqual([{ admin: true }, [t('factorySettings.changed')], 1])
  await a.edit('merge.admin', null, true)
  expect(await a.merge()).toBeUndefined()
})

test('a rejected write does not block the next one of its copy', async () => {
  const a = await merging({ merge: { signoff: 'always' } })
  await Promise.all([a.edit('intake.status', ''), a.edit('merge.admin', true)]) // hostd refuses a blank status
  expect([await a.merge(), a.errs.length]).toEqual([{ signoff: 'always', admin: true }, 1])
})

test("a repo layer's own value under the trusted file's is reset, never edited", async () => {
  const layer = { factory: { intake: { status: 'R' } } },
    host = { factory: { on: true } },
    puts: unknown[] = []
  const v = {
    host,
    repo: layer,
    file: layer,
    from: layersFrom(host, layer, {}, {}, layer),
    effective: effective(host, layer, {}, {}, layer),
  }
  const edit = (x: unknown) =>
    writeKey(
      (async () => v) as never,
      {
        host: 'h',
        project: asProjectId('p1'),
        k: key('intake.status', 'project'),
        layer: 'repo',
        x,
        seen: false,
        unsafe: false,
      },
      async (p) => void puts.push(p),
      async () => {},
    )
  await edit(null)
  await expect(edit('S')).rejects.toThrow(t('factorySettings.changed'))
  expect(puts).toEqual([patchAt('intake', null)])
})

test('a warning: an empty protected list, a check naming no run script', () => {
  const v = { effective: { branchPrefix: 'd/', scripts: { run: { test: { command: 'x' } } } } }
  const warn = (path: string, x: unknown) => valueWarn(v, key(path, path === 'check' ? 'project' : undefined), x)
  expect([
    warn('protected', []),
    warn('protected', ['a']),
    warn('protected', undefined),
    warn('check', ['test']),
    warn('check', ['test', 'lint', 'toString']),
  ]).toEqual([
    ['factorySettings.noProtected', {}],
    undefined,
    undefined,
    undefined,
    ['factorySettings.noScript', { names: 'lint, toString' }],
  ])
})
