import { expect, test } from 'bun:test'

import { t } from '../i18n/index.ts'
import { asGroupId } from '../ids.ts'
import type { FoundMcp, HostGroups, SettingsView, VaultHostState } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import {
  canDropCopy,
  envList,
  envWrite,
  foundRows,
  groupMcp,
  hostRows,
  hostSum,
  putMcp,
  relayRows,
  saveKey,
} from './env-list.ts'
import { kitSyncClient as kitSync } from './kit-sync.ts'
import { createMockClient } from './mock.ts'
import type { HostState } from './types.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')
const main = (env: Record<string, string>): HostGroups => ({
  main: G,
  groups: { [G]: { name: 'Main', env, mcp: {}, at: 1 } },
})

const host = (name: string, x: Partial<HostState> = {}): HostState => ({
  name,
  connected: true,
  projects: [],
  workspaces: [],
  sessions: [],
  ...x,
})

test("the shared list: the vault's secrets and the groups' variables; «Into all chats» on and off writes its groups' env", async () => {
  const c = createMockClient()
  const w = envWrite(c.call)
  await w.setSecret('GH_TOKEN', 'gh-value')
  await w.setVar('NODE_ENV', 'development') // main's
  const env = async () => {
    const g = await c.call('local', 'group.list', {})
    return g.groups[g.main]!.env
  }
  const list = async () =>
    envList({
      entries: (await c.call('local', 'vault.list', { groups: true })).entries,
      groups: await c.call('local', 'group.list', {}),
      group: {},
      hosts: [],
      st: {},
      views: {},
    })
  const rows = async () =>
    (await list()).map((r) => (r.kind === 'secret' ? `${r.name}:secret:${r.allChats}` : `${r.name}=${r.value}`))
  expect(await rows()).toEqual(['GH_TOKEN:secret:false', 'NODE_ENV=development'])
  await w.allChats('GH_TOKEN', true, (await list())[0]!.groups)
  expect(await env()).toEqual({ NODE_ENV: 'development', GH_TOKEN: '${secret:GH_TOKEN}' })
  expect(await rows()).toEqual(['GH_TOKEN:secret:true', 'NODE_ENV=development']) // its line is no variable of its own
  await w.allChats('GH_TOKEN', false, (await list())[0]!.groups)
  expect(await env()).toEqual({ NODE_ENV: 'development' })
})

// The All hosts MCP page writes the groups' servers: it edited dock.json, which no host reads after the move into main.
test('an MCP server for all hosts goes into its groups by name: a rename and a group left take it out there', async () => {
  const c = createMockClient()
  const g = await c.call('local', 'group.list', {})
  const { id: review } = await c.call('local', 'group.put', {
    name: 'Review',
    mcp: { web: { command: 'w', repos: [] } },
  })
  const docs = { command: 'd', repos: ['github.com/acme/app'] }
  const rows = async () =>
    [...groupMcp(await c.call('local', 'group.list', {}))].map(([n, r]) => `${n}:${r.def.command}:${r.groups.length}`)
  await putMcp(c.call, 'docs', docs, [g.main, review])
  expect(await rows()).toEqual(['docs:d:2', 'web:w:1'])
  await putMcp(c.call, 'notes', docs, [review], { name: 'docs', groups: [g.main, review] })
  expect(await rows()).toEqual(['web:w:1', 'notes:d:1'])
  await putMcp(c.call, 'notes', null, [], { name: 'notes', groups: [review] })
  expect(await rows()).toEqual(['web:w:1'])
})

test("each name's state on each host: the host's own over the shared one, a secret that a shared variable names missing, off line", () => {
  const sha = 'a'.repeat(64)
  const st = (x: VaultHostState['secrets']): VaultHostState => ({
    secrets: x,
    files: {},
    owned: { secrets: [], files: [] },
  })
  const rows = envList({
    entries: [{ id: 's1', kind: 'secret', name: 'GH_TOKEN', sha256: sha, groups: [G], at: 1 }],
    groups: main({ NODE_ENV: 'development', DB_URL: 'postgres://app:${secret:DB_PASS}@db/app' }),
    group: { local: G, gpu: G },
    hosts: [host('local'), host('gpu'), host('pi', { connected: false })],
    st: { local: st({ GH_TOKEN: { sha256: sha } }), gpu: st({ GH_TOKEN: { sha256: '', own: true } }) },
    views: {
      local: { env: {}, app: {} },
      gpu: {
        env: { NODE_ENV: 'production' },
        app: { DB_URL: 'postgres://app:${secret:DB_PASS}@db/app' },
        missing: ['DB_PASS'],
      },
    },
  })
  expect(rows.map((r) => [r.name, r.looks.map((x) => x.l.k).join(' ')])).toEqual([
    ['GH_TOKEN', 'ok own off'],
    ['NODE_ENV', 'ok own off'],
    ['DB_URL', 'ok missing off'],
  ])
  expect(rows[2]!.looks[1]!.lacks).toEqual(['DB_PASS'])
  expect([hostSum(rows, 'local'), hostSum(rows, 'gpu')]).toEqual([
    null,
    `${t('env.ownCount', { n: 2 })} · ${t('env.missingCount', { n: 1 })}`,
  ])
})

test('an older secret on no group is held, not sent; a secret whose name its group holds as a variable of its own is taken', () => {
  const sha = 'a'.repeat(64)
  const rows = envList({
    entries: [
      { id: 'o', kind: 'secret', name: 'OLD', sha256: sha, groups: [], at: 1 },
      { id: 'n', kind: 'secret', name: 'NPM', sha256: sha, groups: [G], at: 1 },
    ],
    groups: main({ NPM: 'literal' }),
    group: {},
    hosts: [host('local')],
    st: {},
    views: {},
  })
  expect(rows.map((r) => [r.kind, r.name, r.kind === 'secret' && !!r.held, r.kind === 'secret' && !!r.taken])).toEqual([
    ['secret', 'OLD', true, false],
    ['secret', 'NPM', false, true],
    ['var', 'NPM', false, false],
  ])
})

// A host's tab's one list: a shared name with the host's own value is one row (not a shared row and an own one), and
// the host's copy of a vault secret is the shared row, never an own one. Regression (review): rows keyed by name alone
// hid an own secret behind its own variable GH_TOKEN=${secret:GH_TOKEN}, and a taken secret's variable.
test("a host's list: its group's shared names, each one row with the host's own over it; then its own names", () => {
  const sha = 'a'.repeat(64),
    other = asGroupId('11111111-1111-4111-8111-111111111111')
  const g: HostGroups = {
    main: G,
    groups: {
      [G]: { name: 'Main', env: { NODE_ENV: 'development', CUDA: '/opt/cuda', NPM: 'literal' }, mcp: {}, at: 1 },
      [other]: { name: 'GPU', env: { GPU_ONLY: '1' }, mcp: {}, at: 1 },
    },
  }
  const shared = envList({
    entries: [
      { id: 'o', kind: 'secret', name: 'OLD', sha256: sha, groups: [], at: 1 }, // held: on no host
      { id: 'g', kind: 'secret', name: 'GH_TOKEN', sha256: sha, groups: [G], at: 1 },
      { id: 'h', kind: 'secret', name: 'HF_TOKEN', sha256: sha, groups: [G], at: 1 },
      { id: 'n', kind: 'secret', name: 'NPM', sha256: sha, groups: [G], at: 1 }, // its group holds NPM as a variable too
    ],
    groups: g,
    group: {},
    hosts: [],
    st: {},
    views: {},
  })
  const env = {
    CUDA: '/home/cuda',
    MINE: 'x',
    GPU_ONLY: '2',
    GH_TOKEN: '${secret:GH_TOKEN}',
    LINEAR_KEY: '${secret:LINEAR_KEY}',
  }
  const rows = hostRows(shared, G, env, [
    { name: 'GH_TOKEN', from: 'vault' }, // the shared copy
    { name: 'HF_TOKEN' }, // own over the shared
    { name: 'LINEAR_KEY' },
    { name: 'OLD' }, // own: the held one is no host's
  ])
  expect(rows.map((r) => [r.name, r.kind, r.from, r.value])).toEqual([
    ['GH_TOKEN', 'secret', 'group', undefined],
    ['HF_TOKEN', 'secret', 'over', undefined],
    ['NPM', 'secret', 'group', undefined],
    ['NODE_ENV', 'var', 'group', 'development'],
    ['CUDA', 'var', 'over', '/home/cuda'],
    ['NPM', 'var', 'group', 'literal'], // the taken secret's variable: a row of its own
    ['MINE', 'var', 'own', 'x'],
    ['GPU_ONLY', 'var', 'own', '2'], // another group's name: the host's own here
    ['GH_TOKEN', 'var', 'own', '${secret:GH_TOKEN}'], // beside the shared secret
    ['LINEAR_KEY', 'var', 'own', '${secret:LINEAR_KEY}'], // an own variable and an own secret of one name: two rows
    ['LINEAR_KEY', 'secret', 'own', undefined],
    ['OLD', 'secret', 'own', undefined],
  ])
  // its group not known yet: its own names alone
  expect(hostRows(shared, undefined, { MINE: 'x' }, [{ name: 'GH_TOKEN', from: 'vault' }])).toEqual([
    { name: 'MINE', kind: 'var', from: 'own', value: 'x' },
  ])
})

test("a host's copy of a shared secret may go only while its hub, the source, does not answer", () => {
  const ok = { k: 'ok' } as const
  const cases: [string, HostState[], HostState, { k: 'ok' | 'own' }, boolean][] = [
    [
      'hub down, member',
      [host('box', { hub: ['vps'], connected: false })],
      host('vps', { member: { name: 'box', epoch: 1 } }),
      ok,
      true,
    ],
    ['hub up', [host('box', { hub: ['vps'] })], host('vps', { member: { name: 'box', epoch: 1 } }), ok, false],
    [
      'its own value',
      [host('box', { hub: ['vps'], connected: false })],
      host('vps', { member: { name: 'box', epoch: 1 } }),
      { k: 'own' },
      false,
    ],
    ['no hub: the Mac is the source', [host('local', { connected: false })], host('vps'), ok, false],
  ]
  expect(cases.map(([why, others, h, l]) => [why, canDropCopy(h, l, [...others, h])])).toEqual(
    cases.map(([why, , , , want]) => [why, want]),
  )
})

test("an agent key for all hosts goes to the vault; the host's own one goes once the shared copy is there", async () => {
  const c = createMockClient()
  const K = 'CLAUDE_API_KEY'
  const own = async () => (await c.call('server-1', 'secret.list', {})).filter((x) => !x.from).map((x) => x.name)
  const shared = async () =>
    (await c.call('local', 'vault.list', { groups: true })).entries.map(
      (e) => `${e.name}:${e.groups.length ? 'all' : 'none'}`,
    )
  await saveKey(c.call, c.on, 'server-1', K, 'host-key', false)
  expect([await own(), await shared()]).toEqual([[K], []])
  await saveKey(c.call, c.on, 'server-1', K, 'all-key', true)
  // the shared copy has not reached the host: its own key still acts
  expect([await own(), await shared()]).toEqual([[K], [`${K}:all`]])
  const s = kitSync({ client: c, log: () => {} })
  s.sync('server-1')
  await until(async () => !(await own()).length)
  s.stop()
  // a later save keeps the entry's groups: it put an entry of another group back to main
  const { id: review } = await c.call('local', 'group.put', { name: 'Review' })
  await c.call('local', 'vault.set', { kind: 'secret', name: K, groups: [review] })
  await saveKey(c.call, c.on, 'server-1', K, 'all-2', true)
  const groups = (await c.call('local', 'vault.list', { groups: true })).entries.find((e) => e.name === K)?.groups
  expect(groups).toEqual([review])
})

// B2: the wait dropped the own value saved after it, the only copy; two saves for all hosts left the first wait on.
test("a key's wait for the shared copy keeps an own value saved after it, and one save for all hosts waits at a time", async () => {
  const c = createMockClient()
  const K = 'CLAUDE_API_KEY'
  let live = 0
  const onOf =
    (x: typeof c): typeof c.on =>
    (fn) => {
      const off = x.on(fn)
      live++
      return () => (live--, off())
    }
  const on = onOf(c)
  const own = async () => (await c.call('server-1', 'secret.list', {})).filter((x) => !x.from).map((x) => x.name)
  const landed = async () => {
    const e = (await c.call('local', 'vault.list', { groups: true })).entries.find((x) => x.name === K)!
    return (await c.call('server-1', 'vault.state', { secrets: [K], files: [] })).secrets[K]?.sha256 === e.sha256
  }
  const s = kitSync({ client: c, log: () => {} })
  await saveKey(c.call, on, 'server-1', K, 'old-own', false)
  await saveKey(c.call, on, 'server-1', K, 'all-key', true)
  await c.call('server-1', 'secret.set', { name: K, value: 'NEW-OWN-B' }) // as another frontend saves it
  s.sync('server-1')
  await until(async () => (await landed()) && !live)
  expect(await own()).toEqual([K])
  s.stop()
  // two saves for all hosts before the copy lands (no sync yet: a client of its own): the second's wait alone
  const d = createMockClient()
  const ownD = async () => (await d.call('server-1', 'secret.list', {})).filter((x) => !x.from).map((x) => x.name)
  await d.call('server-1', 'secret.set', { name: K, value: 'own' })
  await saveKey(d.call, onOf(d), 'server-1', K, 'all-1', true)
  await saveKey(d.call, onOf(d), 'server-1', K, 'all-2', true)
  expect(live).toBe(1)
  const s2 = kitSync({ client: d, log: () => {} })
  s2.sync('server-1')
  await until(async () => !live && !(await ownD()).length)
  s2.stop()
})

test('MCP Relay: one row a name over all hosts, with its hosts and where it is set; found servers one row a name and command', () => {
  const gh = { command: 'npx', args: ['-y', '@mcp/github'], repos: ['*'] }
  const g: HostGroups = { main: G, groups: { [G]: { name: 'Main', env: {}, mcp: { figma: gh }, at: 1 } } }
  const view = (x: Pick<SettingsView, 'app' | 'host' | 'mcpMissing'>): SettingsView => ({
    effective: { branchPrefix: '' },
    source: null,
    ...x,
  })
  const relay = relayRows(g, [
    // a group's server and a host's own of its name: one row, both sources; another account: its own row
    ['a', view({ app: { mcp: { figma: gh } }, host: { mcp: { figma: gh, 'github-work': gh } } })],
    ['b', view({ app: { mcp: { figma: gh } }, host: { mcp: { 'github-work': gh } }, mcpMissing: { figma: ['T'] } })],
  ])
  expect(relay.map((r) => [r.name, r.hosts, r.from, r.missing])).toEqual([
    [
      'figma',
      ['a', 'b'],
      [
        { k: 'group', groups: [G] },
        { k: 'host', host: 'a' },
      ],
      [{ host: 'b', names: ['T'] }],
    ],
    [
      'github-work',
      ['a', 'b'],
      [
        { k: 'host', host: 'a' },
        { k: 'host', host: 'b' },
      ],
      [],
    ],
  ])
  const f = (name: string, agent: FoundMcp['agent'], args?: string[]): FoundMcp => ({
    name,
    agent,
    from: '~/.claude.json',
    command: 'npx',
    ...(args && { args }),
  })
  const found = foundRows([
    ['a', [f('github', 'claude', ['-y', 'gh']), f('github-work', 'claude', ['-y', 'gh'])]],
    ['b', [f('github', 'codex', ['-y', 'gh']), f('github', 'claude', ['-y', 'other'])]],
  ])
  // one server on two hosts: one row; one command under two names: two; one name, other args: another
  expect(found.map((r) => [r.name, r.args, r.hosts, r.agents])).toEqual([
    ['github', ['-y', 'gh'], ['a', 'b'], ['claude', 'codex']],
    ['github-work', ['-y', 'gh'], ['a'], ['claude']],
    ['github', ['-y', 'other'], ['b'], ['claude']],
  ])
})
