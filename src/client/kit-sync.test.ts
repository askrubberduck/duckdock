import { expect, test } from 'bun:test'

import { until } from '../test-hostd.ts'
import { kitSync } from './kit-sync.ts'
import { createMockClient } from './mock.ts'

test('kit-sync puts the library kits on each host, and drops one the library takes off it', async () => {
  const c = createMockClient()
  const log: string[] = []
  const s = kitSync({ client: c, log: (l) => log.push(l) })
  for (const h of c.hosts()) s.sync(h.name)
  const on = async (host: string) => (await c.call(host, 'kit.status', {})).kits.map((k) => k.name)
  await until(async () => (await on('server-1')).includes('vk-base'))
  expect(await on('local')).toEqual(['vk-base']) // notes is on no host
  await c.call('local', 'kit.assign', { name: 'vk-base', hosts: ['local'] })
  await until(async () => !(await on('server-1')).includes('vk-base'))
  expect(await on('local')).toEqual(['vk-base'])
  s.stop()
})
