import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { groups, inProjOrder } from '../client/sidebar.ts'
import type { HostState } from '../client/types.ts'
import { merge } from '../hostd/settings.ts'
import { asProjectId } from '../ids.ts'
import { navProjects, setPrefs } from './prefs.ts'
import { facOf, factoryNext } from './settings-factory.tsx'
import { diffPatch, patch, prune } from './settings-kit.tsx'

test('diffPatch + prune: the patch merges the old settings into the edited ones', () => {
  const old = {
    env: { A: '1', B: '2' },
    scripts: { setup: 'x', run: { dev: { command: 'd', default: true } } },
    files: ['a'],
  }
  const edited = {
    env: { A: '1', C: '', D: '4' },
    scripts: { setup: '', run: { dev: { command: 'd2' } } },
    files: ['b'],
    prompt: '',
  }
  const p = diffPatch(prune(old), prune(edited))
  expect(p).toEqual({
    env: { B: null, D: '4' },
    scripts: { setup: null, run: { dev: { command: 'd2', default: null } } },
    files: ['b'],
  })
  expect(merge(old, p)).toEqual({
    env: { A: '1', D: '4' },
    scripts: { run: { dev: { command: 'd2' } } },
    files: ['b'],
  })
  expect(diffPatch({}, {})).toEqual({})
})

test('the factory section: on writes the whole table with the defaults, off writes null, an edit only itself', () => {
  const on = patch({}, { factory: factoryNext({}, undefined, true, facOf()) })
  expect(on).toEqual({
    factory: { wip: 1, maxTurns: 30, maxUsd: 10, retries: 2, stallTurns: 3, heldDays: 7, weekUsd: 20, tracker: true },
  })
  const cur = { factory: { wip: 1, maxTurns: 30, maxUsd: 10, retries: 2, stallTurns: 3 } }
  expect(patch(cur, { factory: factoryNext(cur, cur.factory, false, facOf(cur.factory)) })).toEqual({ factory: null })
  expect(
    patch(cur, { factory: factoryNext(cur, cur.factory, true, { ...facOf(cur.factory), wip: 2, agent: 'codex' }) }),
  ).toEqual({ factory: { wip: 2, agent: 'codex' } })
  // [factory] from the trusted file, none local: nothing written until an edit, then only the edit
  const file = { wip: 3, maxUsd: 20 }
  expect(patch({}, { factory: factoryNext({}, file, true, facOf(file)) })).toEqual({})
  expect(patch({}, { factory: factoryNext({}, file, true, { ...facOf(file), maxTurns: 50 }) })).toEqual({
    factory: { maxTurns: 50 },
  })
})

test('every Settings section title is in sentence case, en and ru', async () => {
  const { en } = await import('../i18n/en.ts')
  const { ru } = await import('../i18n/ru.ts')
  const files = readdirSync(import.meta.dir).filter((f) => /^settings(-\w+)?\.tsx$/.test(f))
  const src = [...files, 'agents.tsx'].map((f) => readFileSync(join(import.meta.dir, f), 'utf8')).join('\n')
  const keys = [...src.matchAll(/<Sec\s+id="\w+"\s+title=\{t\('([\w.]+)'/g)].map((m) => m[1] as keyof typeof en)
  expect(keys.length).toBeGreaterThan(15)
  for (const k of keys) for (const s of [en[k], ru[k]]) expect([k, s[0]]).toEqual([k, s[0]!.toUpperCase()])
})

test("the settings nav lists a host's projects in the sidebar's dragged order, the undragged after in host order", () => {
  const p = (id: string, origin?: string) => ({ id, name: id, path: `/r/${id}`, git: !!origin, origin })
  const h = {
    name: 'box',
    projects: [p('a'), p('b', 'git@github.com:x/b.git'), p('c'), p('d')],
  } as unknown as HostState
  const [a, b, c, d] = groups([h]).map((g) => g.key)
  setPrefs({ projOrder: [c!, 'gone', b!] })
  expect(navProjects(h).map((x) => x.id)).toEqual([
    asProjectId('c'),
    asProjectId('b'),
    asProjectId('a'),
    asProjectId('d'),
  ])
  expect(inProjOrder(groups([h]), (g) => g.key, [c!, 'gone', b!]).map((g) => g.name)).toEqual(['c', 'b', 'a', 'd']) // main.tsx's sidebar
  setPrefs({ projOrder: [d!, a!] })
  expect(navProjects(h).map((x) => x.id)).toEqual([
    asProjectId('d'),
    asProjectId('a'),
    asProjectId('b'),
    asProjectId('c'),
  ])
  setPrefs({ projOrder: undefined })
})
