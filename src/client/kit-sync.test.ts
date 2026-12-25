import { expect, test } from 'bun:test'

import { until } from '../test-hostd.ts'
import { setHostGroup } from './kit-reads.ts'
import { kitSyncClient as kitSync, kitSync as core, moveLibrary } from './kit-sync.ts'
import { createMockClient } from './mock.ts'

test("a host gets its group's kits, secrets, env and MCP servers; moved to another group, the new group's, the old one's off", async () => {
  const c = createMockClient()
  const s = kitSync({ client: c, log: () => {} })
  const g = await c.call('local', 'group.list', {})
  const mcp = { docs: { command: 'docs-mcp', repos: [] } }
  await c.call('local', 'group.put', { id: g.main, env: { STAGE: 'main' }, mcp })
  await c.call('local', 'vault.set', { kind: 'secret', name: 'TOK', value: 't' }) // a new secret: main's
  const { id: review } = await c.call('local', 'group.put', { name: 'Review', env: { STAGE: 'review' } })
  await c.call('local', 'kit.assign', { name: 'notes', groups: [review] })
  // server-1 names no group: main's
  for (const h of c.hosts()) s.sync(h.name)
  const on = async (host: string) => {
    const kits = (await c.call(host, 'kit.status', {})).kits.map((k) => k.name)
    const secrets = (await c.call(host, 'secret.list', {})).filter((x) => x.from === 'vault').map((x) => x.name)
    const { app } = await c.call(host, 'settings.get', {})
    return { kits, secrets, env: app?.env, mcp: Object.keys(app?.mcp ?? {}) }
  }
  const mainHas = { kits: ['vk-base'], secrets: ['TOK'], env: { STAGE: 'main' }, mcp: ['docs'] }
  await until(async () => Bun.deepEquals(await on('server-1'), mainHas))
  // its kits notification runs its sync: no sync asked here
  await setHostGroup(c.call, 'server-1', review)
  await until(async () =>
    Bun.deepEquals(await on('server-1'), { kits: ['notes'], secrets: [], env: { STAGE: 'review' }, mcp: [] }),
  )
  await until(async () => Bun.deepEquals(await on('local'), mainHas))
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
  const { main } = await c.call('local', 'group.list', {})
  const k = await c.call('local', 'kit.put', { token: up.files![0]!.token, groups: [main] })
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
  const id = async (h: string) => (await c.call(h, 'library.state', {})).id
  const move = 'M'
  await c.call('server-1', 'kit.pending', { from: 'local', id: await id('local'), move })
  await c.call('local', 'kit.pending', {
    from: 'server-1',
    id: await id('server-1'),
    move,
    self: await id('local'),
    op: 'freeze',
  })
  expect((await c.call('server-1', 'kit.list', { groups: true })).pending).toBe('local')
  const old = (await c.call('local', 'group.list', {})).main
  await moveLibrary((h, m, p) => c.call(h, m, p), 'local', 'server-1')
  const l = await c.call('server-1', 'kit.list', { groups: true })
  expect(l.pending).toBeUndefined()
  // groups.json moves with the library: its main is the old source's
  const { main } = await c.call('server-1', 'group.list', {})
  expect([main, l.kits.find((k) => k.name === 'vk-base')?.groups]).toEqual([old, [main]])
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

test("kit-sync puts the vault's secrets and files on their hosts, leaves a host's own acting, takes the vault's off once unassigned", async () => {
  const c = createMockClient()
  const s = kitSync({ client: c, log: () => {} })
  await c.call('server-1', 'secret.set', { name: 'OWN', value: 'mine' })
  const a = await c.call('local', 'vault.set', { kind: 'secret', name: 'TOK', value: 't' }) // a new secret: main's
  await c.call('local', 'vault.set', { kind: 'secret', name: 'OWN', value: 'vault' })
  await c.call('local', 'vault.set', {
    kind: 'file',
    name: '~/.netrc',
    value: Buffer.from('n').toString('base64'),
    groups: [(await c.call('local', 'group.list', {})).main],
  })
  for (const h of c.hosts()) s.sync(h.name)
  const secrets = async () => (await c.call('server-1', 'secret.list', {})).map((x) => `${x.name}:${x.from ?? 'own'}`)
  await until(async () => (await secrets()).includes('TOK:vault'))
  expect(await secrets()).toEqual(['OWN:own', 'TOK:vault'])
  await c.call('server-1', 'secret.delete', { name: 'OWN' })
  expect(await secrets()).toContain('OWN:vault')
  await until(
    async () =>
      !!(await c.call('server-1', 'vault.state', { secrets: [], files: ['~/.netrc'] })).files['~/.netrc']?.ours,
  )
  // a secret off its group leaves the host; its delete takes it off the vault
  await c.call('local', 'vault.set', { kind: 'secret', name: 'TOK', groups: [] })
  for (const h of c.hosts()) s.sync(h.name)
  await until(async () => !(await secrets()).includes('TOK:vault'))
  await c.call('local', 'vault.delete', { id: a.id })
  expect(a.sha256).toMatch(/^[0-9a-f]{64}$/)
  expect(await secrets()).toContain('OWN:vault')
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
        if (m === 'library.state')
          return h === 'b' ? { id: 'B', format: 1, pending: 'a', move: 'M' } : { id: 'A', format: 1 }
        if (m === 'kit.pending') return {}
        throw new Error('no snapshot here')
      },
    } as never,
    log: () => {},
  })
  on({ type: 'hosts' })
  await until(() => calls.includes('b library.state'))
  expect(calls.filter((x) => x.startsWith('a '))).toEqual([])
  a.connected = true
  on({ type: 'hosts' })
  await until(() => calls.includes('a library.export'))
  s.stop()
})

test('folder sync: the center hears of its hosts and this computer of its hub, once each, over a hub, its move and a reconnect', async () => {
  const name = (n: string, x: object = {}) => ({
    name: n,
    connected: true,
    projects: [],
    workspaces: [],
    sessions: [],
    ...x,
  })
  let hosts = [name('local'), name('a'), name('b', { connected: false })],
    off = ['c']
  const calls: string[] = []
  let on = (_: unknown) => {}
  const s = kitSync({
    client: {
      hosts: () => hosts,
      on: (fn: typeof on) => ((on = fn), () => {}),
      call: async (h: string, m: string, p: object) => {
        if (m.startsWith('folders.')) return void calls.push(`${h} ${m} ${JSON.stringify(Object.values(p)[0])}`)
        throw new Error('not here')
      },
    } as never,
    off: () => off,
    log: () => {},
  })
  const said = () => (on({ type: 'hosts' }), on({ type: 'hosts' }), calls.splice(0))
  // b may be the hub: this computer is not told of "no hub" till b answers
  expect(said()).toEqual(['local folders.hosts [{"host":"a"},{"host":"b"},{"host":"c","off":true}]'])
  hosts = [name('local'), name('a'), name('b')]
  expect(said()).toEqual(['local folders.hub null'])
  hosts = [name('local'), name('a', { hub: ['b'] }), name('b', { member: { name: 'a', epoch: 1 } })]
  expect(said()).toEqual(['a folders.hosts [{"host":"b"},{"host":"c","off":true}]', 'local folders.hub "a"'])
  // c is on again
  off = []
  hosts = [...hosts, name('c')]
  expect(said()).toEqual(['a folders.hosts [{"host":"b"},{"host":"c"}]'])
  // the hub moves to b
  hosts = [name('local'), name('a', { member: { name: 'b', epoch: 2 } }), name('b', { hub: ['a'] }), name('c')]
  expect(said()).toEqual(['b folders.hosts [{"host":"a"},{"host":"c"}]', 'local folders.hub "b"'])
  // b restarts: it keeps no list of hosts over that
  const [local, a, , c] = hosts
  hosts = [local!, a!, name('b', { hub: ['a'], connected: false }), c!]
  expect(said()).toEqual([])
  hosts = [local!, a!, name('b', { hub: ['a'] }), c!]
  expect(said()).toEqual(['b folders.hosts [{"host":"a"},{"host":"c"}]'])
  // to this computer, which forgets the hub that it joined, and back to b
  hosts = [name('local', { hub: ['a', 'b', 'c'] }), name('a'), name('b'), name('c')]
  expect(said()).toEqual(['local folders.hosts [{"host":"a"},{"host":"b"},{"host":"c"}]'])
  hosts = [name('local'), name('a'), name('b', { hub: ['a', 'c'] }), name('c')]
  expect(said()).toEqual(['local folders.hub "b"'])
  s.stop()
})
