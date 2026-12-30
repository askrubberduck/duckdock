import { expect, test } from 'bun:test'

import { t } from '../../i18n/index.ts'
import type { VaultHostState } from '../../protocol.ts'
import { vaultLoad } from './vault.ts'

// The one load rule of both frontends: the list first, then each host connected when it comes; on a failed list
// no host is asked, and the caller keeps its last list and shows the message.
test('vaultLoad asks the hosts after the list, and none when the list fails', async () => {
  let down = false
  const calls: string[] = []
  const call = ((host: string, method: string) => {
    calls.push(`${host} ${method}`)
    if (method === 'vault.list') return down ? Promise.reject(new Error('down')) : Promise.resolve({ entries: [] })
    return Promise.resolve({ secrets: {}, files: {} })
  }) as never
  const seen: string[] = []
  const on = (h: string, _s: VaultHostState) => void seen.push(h)
  let hosts = ['a']
  const loaded = vaultLoad(call, 'hub', () => hosts, on)
  hosts = ['a', 'b'] // b connects while the list is on its way
  await loaded
  await Promise.resolve()
  expect(calls).toEqual(['hub vault.list', 'a vault.state', 'b vault.state'])
  expect(seen).toEqual(['a', 'b'])

  calls.length = 0
  seen.length = 0
  down = true
  await expect(vaultLoad(call, '', () => hosts, on)).rejects.toThrow(t('kits.sourceUnknown'))
  await expect(vaultLoad(call, 'hub', () => hosts, on)).rejects.toThrow('down')
  expect(calls).toEqual(['hub vault.list'])
  expect(seen).toEqual([])
})
