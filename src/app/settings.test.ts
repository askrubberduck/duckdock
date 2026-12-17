import { expect, test } from 'bun:test'

import { effective, merge } from '../hostd/settings-layers.ts'
import { patchAt } from '../protocol.ts'
import { diffPatch, prune } from './settings-kit.tsx'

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

test("the factory page's writes: the switch sets on, an edit one key, a reset null; off holds against a host's on", () => {
  const local = { factory: { maxUsd: 5 } }
  expect(patchAt('on', false)).toEqual({ factory: { on: false } })
  expect(patchAt('product.revise.maxUsd', 30)).toEqual({ factory: { product: { revise: { maxUsd: 30 } } } })
  expect(merge<object>(local, patchAt('maxUsd', null))).toEqual({ factory: {} })
  // the old switch deleted the local [factory]: the host's on = true still ran the line
  const host = { factory: { on: true } }
  expect(effective(host, null, merge(local, patchAt('on', false))).factory).toBeUndefined()
  expect(effective(host, null, merge(local, patchAt('on', true))).factory).toMatchObject({ on: true, maxUsd: 5 })
})
