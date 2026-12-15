import { expect, test } from 'bun:test'

import { checkProject, effective, layersFrom, merge } from '../hostd/settings-layers.ts'
import { keyPatch, mergeLock, resetStops, type ProjectSettings } from '../protocol.ts'

test('a merge key is locked in a layer unless that layer is a local one with its own table', () => {
  // the layers with a merge table (an empty one merges too) -> the lock in the local layer, in the repo layer
  const admin = 'merge.admin',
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
  const k = 'merge.admin',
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
    resetStops({ host: {}, local: { factory: { intake: { status: 'R' } } } }, 'intake.status', false),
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
      const after = merge<object>(own, keyPatch({ host: {}, [layer]: own }, path, layer, null))
      expect(after).toEqual({ factory: left })
      expect(checkProject(after, 'local')).toEqual({ factory: left } as ProjectSettings)
    }
})
