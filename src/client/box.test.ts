import { expect, test } from 'bun:test'

import { asMachineId } from '../ids.ts'
import { HostError } from '../protocol.ts'
import { withBox } from './box.ts'
import type { Client } from './types.ts'

// Two hosts of this client, local and devbox; check: what the chat's host hears from the other one.
function hosts(check: () => unknown, fresh = true) {
  const did: [string, string, object][] = []
  const call = (async (host: string, method: string, p: object) => {
    if (method === 'box.list')
      return {
        machine: asMachineId(`${host}-id`),
        hostname: 'macbook',
        engine: { state: 'ready' },
        boxes: [],
        from: [],
      }
    did.push([host, method, p])
    return method === 'box.check' ? check() : { fresh }
  }) as Client['call']
  return { call, did, revoked: () => did.filter(([, m]) => m === 'box.revoke').map(([h, , p]) => [h, p]) }
}
const ready = () => ({ state: 'ready' })

// The break: this machine is told to be called by a name that leads nowhere, so the two hosts never meet.
test('the host that has a way to the other one gets its alias', async () => {
  const out = hosts(ready)
  const box = await withBox(out.call, 'local', { to: 'devbox' }, async (x) => x)
  expect(box.host).toEqual({ machine: asMachineId('devbox-id'), name: 'devbox', host: 'devbox' })
  expect(out.did[0]).toEqual(['devbox', 'box.grant', { from: { machine: asMachineId('local-id'), name: 'macbook' } }])
  const back = hosts(ready)
  const home = await withBox(back.call, 'devbox', { to: 'local', sandbox: true }, async (x) => x)
  expect(home).toEqual({ host: { machine: asMachineId('local-id'), name: 'macbook' }, sandbox: true })
  expect(back.did[0]).toEqual([
    'local',
    'box.grant',
    { from: { machine: asMachineId('devbox-id'), name: 'devbox', host: 'devbox' } },
  ])
})

// The break: a choice that failed leaves the other host open, or shuts it for the chats that use it already.
test('a choice that fails takes back the access it gave, and no other', async () => {
  const bad = () => {
    throw new HostError('refused', 'no')
  }
  const pick = (h: ReturnType<typeof hosts>, f = async () => {}) => withBox(h.call, 'local', { to: 'devbox' }, f)
  const one = hosts(bad)
  await expect(pick(one)).rejects.toThrow('no')
  expect(one.revoked()).toEqual([['devbox', { machine: asMachineId('local-id') }]])
  const two = hosts(bad, false)
  await expect(pick(two)).rejects.toThrow('no')
  expect(two.revoked()).toEqual([])
  const three = hosts(ready)
  await expect(pick(three, async () => bad())).rejects.toThrow('no')
  expect(three.revoked()).toHaveLength(1)
  const gvisor = hosts(() => ({ state: 'gvisor' }))
  await expect(withBox(gvisor.call, 'local', { to: 'devbox', sandbox: true }, async () => {})).rejects.toThrow('gVisor')
  expect(gvisor.revoked()).toHaveLength(1)
})
