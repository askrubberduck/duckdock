import { expect, test } from 'bun:test'

import { until } from '../test-hostd.ts'
import { kitSyncClient as kitSync, kitSync as core } from './kit-sync.ts'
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

test('a library that waits for its copy drops nothing; the copy brings its kits and hosts, its pending gone', async () => {
  const c = createMockClient()
  const s = kitSync({ client: c, log: () => {} })
  for (const h of c.hosts()) s.sync(h.name)
  const on = async (h: string) => (await c.call(h, 'kit.status', {})).kits.map((x) => x.name)
  await until(async () => (await on('server-1')).includes('vk-base'))
  // server-1's library waits for local's: as kit-sync's source it is empty, and drops nothing meanwhile
  await c.call('server-1', 'kit.pending', { from: 'local' })
  const { copyLibrary } = await import('./kit-sync.ts')
  expect((await c.call('server-1', 'kit.list', {})).pending).toBe('local')
  await copyLibrary((h, m, p) => c.call(h, m, p), 'local', 'server-1')
  const l = await c.call('server-1', 'kit.list', {})
  expect(l.pending).toBeUndefined()
  expect(l.kits.find((k) => k.name === 'vk-base')?.hosts).toBe('all')
  s.stop()
})

test('while the library is pending, a kit it does not list stays on the host', async () => {
  const calls: string[] = []
  const call = (async (h: string, m: string) => {
    calls.push(`${h} ${m}`)
    if (m === 'kit.list') return { dir: '/k', kits: [], pending: 'old' }
    if (m === 'kit.status') return { kits: [{ name: 'gone', version: 'v' }] }
    return {}
  }) as never
  const s = core({ call, targets: () => ['vps'], source: () => 'hub', log: () => {} })
  s.sync('vps')
  await until(async () => calls.includes('vps kit.status'))
  await Bun.sleep(50)
  expect(calls).not.toContain('vps kit.drop')
})
