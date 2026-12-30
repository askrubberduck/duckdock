import { expect, test } from 'bun:test'

import { asProjectId } from '../protocol/ids.ts'
import { modelsOf } from './agents/models.ts'
import { LIST_RETRY, LIST_TTL } from './scope.ts'
import type { Client } from './types.ts'

test('a refused listing is not asked again on every render, only after LIST_RETRY; a loaded one after LIST_TTL', async () => {
  let calls = 0,
    fail = true
  const call = (async () => {
    calls++
    if (fail) throw new Error('refused')
    return { models: [{ id: 'm', name: 'M', efforts: [] }] }
  }) as unknown as Client['call']
  const t0 = Date.now()
  for (let i = 0; i < 100; i++) modelsOf(call, 'h', 'claude', asProjectId('p'), t0) // renders while in flight
  await Bun.sleep(0)
  for (let i = 0; i < 100; i++) expect(modelsOf(call, 'h', 'claude', asProjectId('p'), t0 + 1000)).toEqual([]) // renders after the failure
  expect(calls).toBe(1)
  fail = false
  modelsOf(call, 'h', 'claude', asProjectId('p'), Date.now() + LIST_RETRY)
  await Bun.sleep(0)
  expect(calls).toBe(2)
  expect(modelsOf(call, 'h', 'claude', asProjectId('p')).map((m) => m.id)).toEqual(['m'])
  expect(calls).toBe(2)
  expect(modelsOf(call, 'h', 'claude', asProjectId('p'), Date.now() + LIST_TTL).map((m) => m.id)).toEqual(['m']) // stale: shown while it reloads
  expect(calls).toBe(3)
})
