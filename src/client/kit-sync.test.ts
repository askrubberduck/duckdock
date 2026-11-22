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

test('kit-sync sends no version that runs something before its approval; after it, it does', async () => {
  const c = createMockClient()
  const s = kitSync({ client: c, log: () => {} })
  const { encodeKit } = await import('../kit.ts')
  const { uploaded } = await import('./attach.ts')
  const text = (x: string) => ({ data: new TextEncoder().encode(x), x: false })
  const b = encodeKit(
    new Map([
      ['kit.toml', text('name = "tooled"\n[tools]\npkg = [{ name = "jq" }]\n')],
      ['skills/a/SKILL.md', text('---\nname: a\n---\n')],
    ]),
  )
  const up = await uploaded(c.call.bind(c), 'local', {
    files: [{ name: 'k', data: Buffer.from(b).toString('base64') }],
  })
  const k = await c.call('local', 'kit.put', { token: up.files![0]!.token, hosts: 'all' })
  for (const h of c.hosts()) s.sync(h.name)
  const on = async () => (await c.call('local', 'kit.status', {})).kits.map((x) => x.name)
  await Bun.sleep(400)
  expect(await on()).not.toContain('tooled')
  await c.call('local', 'kit.approve', { name: 'tooled', exec: k.exec })
  await until(async () => (await on()).includes('tooled'))
  s.stop()
})
