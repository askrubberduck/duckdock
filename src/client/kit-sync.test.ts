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
  // each host's pass runs on its own: wait for both (a flake read local before its pass ended)
  await until(async () => (await on('server-1')).includes('vk-base') && (await on('local')).includes('vk-base'))
  expect(await on('local')).toEqual(['vk-base']) // notes is on no host
  await c.call('local', 'kit.assign', { name: 'vk-base', hosts: ['local'] })
  await until(async () => !(await on('server-1')).includes('vk-base'))
  expect(await on('local')).toEqual(['vk-base'])
  s.stop()
})

test('kit-sync sends no version that runs something before its approval; after it, it does', async () => {
  const c = createMockClient()
  const log: string[] = []
  const s = kitSync({ client: c, log: (l) => log.push(l) })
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
  // A pass goes by name: once vk-base is on local, tooled's turn has come and gone.
  await until(() => log.some((l) => l.startsWith('kit vk-base ') && l.endsWith(' on local')))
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

test('while the library is pending, nothing is placed or dropped', async () => {
  const calls: string[] = []
  const call = (async (h: string, m: string) => {
    calls.push(`${h} ${m}`)
    if (m === 'kit.list') return { dir: '/k', kits: [], pending: 'old' }
    if (m === 'kit.status') return { kits: [{ name: 'gone', version: 'v' }] }
    return {}
  }) as never
  const s = core({ call, targets: () => ['vps'], source: () => 'hub', log: () => {} })
  s.sync('vps')
  s.sync('vps') // a second round, run only after the first pass ends: its kit.list marks that end
  await until(async () => calls.filter((c) => c === 'hub kit.list').length === 2)
  expect(calls).toEqual(['hub kit.list', 'hub kit.list'])
})

test("kit-sync puts the vault's secrets and files on their hosts, leaves a host's own, takes the vault's off once unassigned", async () => {
  const c = createMockClient()
  const s = kitSync({ client: c, log: () => {} })
  await c.call('server-1', 'secret.set', { name: 'OWN', value: 'mine' })
  const a = await c.call('local', 'vault.set', { kind: 'secret', name: 'TOK', value: 't', hosts: 'all' })
  await c.call('local', 'vault.set', { kind: 'secret', name: 'OWN', value: 'vault', hosts: 'all' })
  await c.call('local', 'vault.set', {
    kind: 'file',
    name: '~/.netrc',
    value: Buffer.from('n').toString('base64'),
    hosts: ['server-1'],
  })
  for (const h of c.hosts()) s.sync(h.name)
  const secrets = async () => (await c.call('server-1', 'secret.list', {})).map((x) => `${x.name}:${x.from ?? 'own'}`)
  await until(async () => (await secrets()).includes('TOK:vault'))
  expect(await secrets()).toContain('OWN:own') // a conflict: the human's to take or keep
  await until(
    async () =>
      !!(await c.call('server-1', 'vault.state', { secrets: [], files: ['~/.netrc'] })).files['~/.netrc']?.ours,
  )
  await c.call('local', 'vault.set', { kind: 'secret', name: 'TOK', hosts: null })
  await until(async () => !(await secrets()).includes('TOK:vault'))
  expect(a.sha256).toMatch(/^[0-9a-f]{64}$/)
  s.stop()
})

test('a copy that a hub move left undone goes on once the old source, a member by then, is back', async () => {
  const name = (n: string, x: object = {}) => ({
    name: n,
    connected: true,
    projects: [],
    workspaces: [],
    sessions: [],
    ...x,
  })
  const b = name('b', { hub: ['a'] }),
    a = name('a', { connected: false, member: { name: 'b', epoch: 2 } })
  const calls: string[] = []
  let on = (_: unknown) => {}
  const s = kitSync({
    client: {
      hosts: () => [b, a],
      on: (fn: typeof on) => ((on = fn), () => {}),
      call: async (h: string, m: string) => {
        calls.push(`${h} ${m}`)
        if (m === 'kit.list') return { dir: '/k', kits: [], pending: 'a' }
        throw new Error('no snapshot here')
      },
    } as never,
    log: () => {},
  })
  on({ type: 'hosts' })
  await until(() => calls.includes('b kit.list'))
  a.connected = true
  on({ type: 'hosts' })
  await until(() => calls.includes('a library.export'))
  s.stop()
})
