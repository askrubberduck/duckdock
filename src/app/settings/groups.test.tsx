/** @jsxImportSource react */
// Settings › Hosts assembles a group: a host chip moves the host through setHostGroup (the host page's writer), one
// off line waits and moves once it connects, a kit chip assigns the kit as the Kits page does.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import type { HostMoves } from '../../client/domains/moves.ts'
import { followMoves, useHostMoves } from '../../client/kits/reads.ts'
import { scope } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { ClientUpdate } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { LibraryKit } from '../../protocol.ts'
import { asGroupId } from '../../protocol/ids.ts'
import { until } from '../../test-hostd.ts'
import { all, settle } from '../factory/harness.tsx'
import { ListRow } from '../ui/list.tsx'
import { Toggles } from '../ui/menu.tsx'
import { GroupsPage } from './groups.tsx'

const G = asGroupId('00000000-0000-4000-8000-000000000000')
const G2 = asGroupId('00000000-0000-4000-8000-000000000002')
const G3 = asGroupId('00000000-0000-4000-8000-000000000003')
const GL = {
  main: G,
  groups: {
    [G]: { name: 'Main', env: {}, mcp: {}, at: 1 },
    [G2]: { name: 'gpu', env: {}, mcp: {}, at: 2 },
    [G3]: { name: 'staging', env: {}, mcp: {}, at: 3 },
  },
}
const kit: LibraryKit = {
  name: 'vk-base',
  version: 'abcd'.repeat(16),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 0, commands: 0, instructions: 0 },
  groups: [G],
}

// followMoves' disposers; the waiting moves go after each test.
const offs: (() => void)[] = []
afterEach(async () => {
  offs.splice(0).forEach((f) => f())
  await scope.emit('hostMoves.set', {})
})
const follow = (client: never, load: HostMoves = {}, saved: unknown[] = []) =>
  void offs.push(followMoves(client, { load: () => load, save: (x) => void saved.push(x) }))

// The page over a client whose hosts are state.hosts; sent: its writes of a group, each [host, method, params].
async function mount(hostGroup: Record<string, typeof G>) {
  const sent: unknown[][] = []
  const fns: ((u: ClientUpdate) => void)[] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'kit.list') return { dir: '/k', kits: [kit] }
      if (m === 'kit.status') return { kits: [], group: hostGroup[host] }
      if (m === 'group.list') return GL
      if (m === 'vault.list') return { entries: [] }
      if (m === 'library.state') return { id: host }
      if (m === 'settings.setHost' || m === 'kit.assign') sent.push([host, m, p])
      return {}
    },
    on: (f: (u: ClientUpdate) => void) => (fns.push(f), () => void fns.splice(fns.indexOf(f), 1)),
    hosts: () => state.hosts,
  } as never
  let el: ReactNode,
    moves: ReturnType<typeof useHostMoves> = {}
  function Host() {
    el = GroupsPage({ client, toEnv: () => {} })
    moves = useHostMoves()
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await settle(r)
  const chips = (id: string, label: string) =>
    all(all(el).find((e) => e.type === ListRow && e.props.id === id)!.props.body).find(
      (e) => e.type === Toggles && e.props.label === label,
    )!.props
  const emit = (u: ClientUpdate) => fns.forEach((f) => f(u))
  return { r, sent, client, chips, emit, moves: () => moves }
}

test('Groups: a host chip moves a connected host into the group through settings.setHost', async () => {
  state.hosts = ['local', 'vps'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const m = await mount({ local: G, vps: G })
  const hosts = m.chips(G2, t('kits.col.hosts'))
  expect(hosts.on).toEqual([])
  await act(async () => hosts.onChange('vps'))
  expect(m.sent).toEqual([['vps', 'settings.setHost', { patch: { group: G2 } }]])
  m.sent.length = 0
  // its own group's chip cannot be switched off: a host is in one group
  await act(async () => m.chips(G, t('kits.col.hosts')).onChange('local'))
  expect(m.sent).toEqual([])
  m.r.renderer.destroy()
})

// The human's decision (2026-12-06): a host off line is clickable; its move waits in the app's storage and goes once
// the host connects. Regression it pins: a click that wrote to a host off line and failed, or a queue that never sent.
test('Groups: a move of a host off line waits and goes once the host connects', async () => {
  state.hosts = ['local', 'box'].map((name) => ({
    name,
    connected: name === 'local',
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  const m = await mount({ local: G, box: G })
  const saved: unknown[] = []
  follow(m.client, {}, saved)
  await act(async () => m.chips(G2, t('kits.col.hosts')).onChange('box'))
  expect(m.sent).toEqual([])
  expect(m.moves()).toEqual({ box: { to: G2 } }) // its group not read: not known
  expect(saved.at(-1)).toEqual({ box: { to: G2 } })
  await settle(m.r)
  const chip = m.chips(G2, t('kits.col.hosts'))
  expect([chip.on, chip.options.find((o: { value: string }) => o.value === 'box').wait]).toEqual([[], true])
  state.hosts = state.hosts.map((h) => ({ ...h, connected: true }))
  await act(async () => {
    m.emit({ type: 'hosts' } as ClientUpdate)
    await until(() => m.sent.length, 2000, 'the move')
  })
  expect(m.sent).toEqual([['box', 'settings.setHost', { patch: { group: G2 } }]])
  await act(() => until(() => !Object.keys(m.moves()).length, 2000, 'the move to drop'))
  expect(saved.at(-1)).toEqual({})
  m.r.renderer.destroy()
})

// Regression it pins: a move queued from staging went out after the host was moved to Main another way, and undid that
// later move. A host that left the group it was queued from drops the move unsent.
test('Groups: a waiting move of a host moved elsewhere since drops with no write', async () => {
  state.hosts = ['local', 'box'].map((name) => ({
    name,
    connected: name === 'local',
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  const m = await mount({ local: G, box: G })
  follow(m.client, { box: { to: G2, from: G3 } })
  state.hosts = state.hosts.map((h) => ({ ...h, connected: true }))
  await act(async () => {
    m.emit({ type: 'hosts' } as ClientUpdate)
    await until(() => !Object.keys(m.moves()).length, 2000, 'the move to drop')
  })
  expect(m.sent).toEqual([])
  m.r.renderer.destroy()
})

test('Groups: a kit chip assigns the kit to the group with its other groups kept', async () => {
  state.hosts = ['local'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const m = await mount({ local: G })
  await act(async () => m.chips(G2, t('settings.page.kits')).onChange('vk-base'))
  expect(m.sent).toEqual([['local', 'kit.assign', { name: 'vk-base', groups: [G, G2] }]])
  m.r.renderer.destroy()
})
