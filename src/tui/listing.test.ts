import { expect, test } from 'bun:test'

import type { Client } from '../client/types.ts'
import { asProjectId } from '../ids.ts'
import { LIST_RETRY, LIST_TTL, listing } from './listing.ts'

test('a refused listing is not asked again on every render, only after LIST_RETRY; a loaded one after LIST_TTL', async () => {
  let calls = 0,
    fail = true
  const call = (async () => {
    calls++
    if (fail) throw new Error('refused')
    return { models: [{ id: 'm' }] }
  }) as unknown as Client['call']
  const t0 = Date.now()
  for (let i = 0; i < 100; i++) listing(call, 'h', 'claude', asProjectId('p'), t0) // renders while in flight
  await Bun.sleep(0)
  for (let i = 0; i < 100; i++) expect(listing(call, 'h', 'claude', asProjectId('p'), t0 + 1000)).toEqual([]) // renders after the failure
  expect(calls).toBe(1)
  fail = false
  listing(call, 'h', 'claude', asProjectId('p'), Date.now() + LIST_RETRY)
  await Bun.sleep(0)
  expect(calls).toBe(2)
  expect(listing(call, 'h', 'claude', asProjectId('p')).map((m) => m.id)).toEqual(['m'])
  expect(calls).toBe(2)
  expect(listing(call, 'h', 'claude', asProjectId('p'), Date.now() + LIST_TTL).map((m) => m.id)).toEqual(['m']) // stale: shown while it reloads
  expect(calls).toBe(3)
})
