import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { t } from '../i18n/index.ts'
import { asGroupId } from '../ids.ts'
import type { VaultHostState } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { canDropCopy, envList, envWrite, hostSum, saveKey } from './env-list.ts'
import { kitSyncClient as kitSync } from './kit-sync.ts'
import { createMockClient } from './mock.ts'
import { patchDock, readDock } from './prefs.ts'
import type { HostState } from './types.ts'

const G = asGroupId('00000000-0000-4000-8000-000000000000')

const host = (name: string, x: Partial<HostState> = {}): HostState => ({
  name,
  connected: true,
  projects: [],
  workspaces: [],
  sessions: [],
  ...x,
})

test("the shared list: the vault's secrets and dock.env's variables; «Into all chats» on and off writes dock.env", async () => {
  const c = createMockClient()
  const file = join(mkdtempSync(join(tmpdir(), 'env-list-')), 'dock.json')
  const w = envWrite(c.call, async (p) => patchDock(p, file))
  await w.setSecret('GH_TOKEN', 'gh-value')
  await w.setVar('NODE_ENV', 'development')
  const rows = async () => {
    const { entries } = await c.call('local', 'vault.list', { groups: true })
    return envList({ entries, env: readDock(file)?.env ?? {}, hosts: [], st: {}, views: {} }).map((r) =>
      r.kind === 'secret' ? `${r.name}:secret:${r.allChats}` : `${r.name}=${r.value}`,
    )
  }
  expect(await rows()).toEqual(['GH_TOKEN:secret:false', 'NODE_ENV=development'])
  await w.allChats('GH_TOKEN', true)
  expect(readDock(file)?.env).toEqual({ NODE_ENV: 'development', GH_TOKEN: '${secret:GH_TOKEN}' })
  expect(await rows()).toEqual(['GH_TOKEN:secret:true', 'NODE_ENV=development']) // its line is no variable of its own
  await w.allChats('GH_TOKEN', false)
  expect(readDock(file)?.env).toEqual({ NODE_ENV: 'development' })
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
    env: { NODE_ENV: 'development', DB_URL: 'postgres://app:${secret:DB_PASS}@db/app' },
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
  expect(rows.map((r) => [r.name, r.looks.map((x) => x.l.k).join(' '), r.word])).toEqual([
    ['GH_TOKEN', 'ok own off', t('kits.onOf', { n: 2, of: 3 })],
    ['NODE_ENV', 'ok own off', t('kits.onOf', { n: 2, of: 3 })],
    ['DB_URL', 'ok missing off', `${t('vault.state.missing')} · gpu`],
  ])
  expect(rows[2]!.looks[1]!.lacks).toEqual(['DB_PASS'])
  expect([hostSum(rows, 'local'), hostSum(rows, 'gpu')]).toEqual([
    null,
    `${t('env.ownCount', { n: 2 })} · ${t('env.missingCount', { n: 1 })}`,
  ])
})

test('an older secret on no host is held, not sent; a secret whose name dock.env holds as a variable of its own is taken', () => {
  const sha = 'a'.repeat(64)
  const rows = envList({
    entries: [
      { id: 'o', kind: 'secret', name: 'OLD', sha256: sha, groups: [], at: 1 },
      { id: 'n', kind: 'secret', name: 'NPM', sha256: sha, groups: [G], at: 1 },
    ],
    env: { NPM: 'literal' },
    hosts: [host('local')],
    st: {},
    views: {},
  })
  expect(
    rows.map((r) => [r.kind, r.name, r.kind === 'secret' && !!r.held, r.kind === 'secret' && !!r.taken, r.word]),
  ).toEqual([
    ['secret', 'OLD', true, false, t('vault.held')],
    ['secret', 'NPM', false, true, t('kits.onOf', { n: 0, of: 1 })],
    ['var', 'NPM', false, false, t('kits.onOf', { n: 0, of: 1 })], // its host not read yet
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
})

// B2: the wait dropped the own value saved after it, the only copy; two saves for all hosts left the first wait on.
test("a key's wait for the shared copy keeps an own value saved after it, and one save for all hosts waits at a time", async () => {
  const c = createMockClient()
  const K = 'CLAUDE_API_KEY'
  let live = 0
  const on: typeof c.on = (fn) => {
    const off = c.on(fn)
    live++
    return () => (live--, off())
  }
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
  // two saves for all hosts before the copy lands: the second's wait alone
  await saveKey(c.call, on, 'server-1', K, 'all-1', true)
  await saveKey(c.call, on, 'server-1', K, 'all-2', true)
  expect(live).toBe(1)
  s.sync('server-1')
  await until(async () => !live && !(await own()).length)
  s.stop()
})
