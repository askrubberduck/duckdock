/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { HostKit, LibraryKit } from '../protocol.ts'
import { all, label } from './factory-harness.tsx'
import { KitsPage } from './settings-kits.tsx'
import { List, ListRow } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog } from './ui/ui.tsx'

const kit: LibraryKit = {
  name: 'vk-base',
  version: 'abcd'.repeat(16),
  exec: '',
  agents: ['claude'],
  secrets: [],
  parts: { skills: 1, agents: 0, commands: 0, instructions: 0 },
  hosts: 'all',
}
const conflict = {
  path: '/h/.claude/agents/r.md',
  reason: 'edited' as const,
  disk: 'a'.repeat(64),
  kit: 'b'.repeat(64),
}
const onVps: HostKit = {
  ...kit,
  files: 1,
  conflicts: [conflict],
  skipped: [],
  missingSecrets: [],
  instructions: false,
  at: 1,
  tools: [],
}

test('Kits: a conflict resolves with the sha256s shown; Nowhere takes the kit off every host', async () => {
  const had = state.hosts
  state.hosts = ['local', 'vps'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const sent: unknown[][] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'kit.list') return { dir: '/u/.duckdock/kits', kits: [kit] }
      if (m === 'kit.status') return { kits: host === 'vps' ? [onVps] : [] }
      sent.push([host, m, p])
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle()
  // The row's one action: a host's conflict opens the kit to resolve it.
  await act(async () => find((e) => e.type === 'button' && label(e) === t('kits.resolveRow')).props.onClick())
  await settle()
  await act(async () => find((e) => e.type === 'button' && label(e) === t('kits.keep')).props.onClick())
  expect(sent).toEqual([
    [
      'vps',
      'kit.resolve',
      { name: 'vk-base', path: conflict.path, take: 'keep', disk: conflict.disk, kit: conflict.kit },
    ],
  ])
  sent.length = 0
  await act(async () => find((e) => e.type === Seg && e.props.name === 'kit-hosts-vk-base').props.onChange('none'))
  expect(sent).toEqual([['local', 'kit.assign', { name: 'vk-base', hosts: null }]])
  state.hosts = had
})

// A kit's hosts are a list: one action in a row's slot. A host without the kit places it there and has no body; a host
// with a conflict says Resolve and opens on it, its body ends with Remove.
test('Kits: a host row has one action; a placed one is removed from its open body', async () => {
  const had = state.hosts
  state.hosts = ['local', 'vps', 'box', 'far'].map((name) => ({
    name,
    connected: name === 'local' || name === 'vps',
    projects: [],
    workspaces: [],
    sessions: [],
  }))
  const some = { ...kit, hosts: ['vps', 'box'] }
  const client = {
    call: async (host: string, m: string) =>
      m === 'kit.list'
        ? { dir: '/k', kits: [some] }
        : m === 'kit.status'
          ? { kits: host === 'vps' || host === 'box' ? [{ ...onVps, hosts: some.hosts }] : [] }
          : {},
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(20)
    await r.renderOnce()
  })
  const row = (id: string) => all(el).find((e) => e.type === ListRow && e.props.id === id)!.props
  expect(label(row('local').action)).toBe(t('kits.place', { host: 'local' }))
  expect(row('local').body).toBeUndefined()
  expect(label(row('vps').action)).toBe(t('kits.resolveRow'))
  const inVps = all(row('vps').body)
    .filter((e) => e.type === 'button')
    .map((e) => label(e))
  expect(inVps.at(-1)).toBe(t('kits.unplace', { host: 'vps' }))
  expect(all(el).find((e) => e.type === List && e.props.className === 'kit-host-list')!.props.open).toBe('vps')
  // Off line, the kit there or not: its row says so.
  const st = (id: string) => all(row(id).cells[2]).find((e) => e.props.word)?.props.word ?? row(id).cells[2].props.word
  expect(st('far')).toBe(t('kits.state.off'))
  expect(st('box')).toBe(t('kits.state.off'))
  r.renderer.destroy()
  state.hosts = had
})

test('Kits on a phone: it reads, it changes nothing', async () => {
  const had = state.hosts
  state.hosts = ['local', 'vps'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const client = {
    call: async (host: string, m: string) =>
      m === 'kit.list' ? { dir: '/k', kits: [kit] } : m === 'kit.status' ? { kits: host === 'vps' ? [onVps] : [] } : {},
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {}, readOnly: true })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(20)
    await r.renderOnce()
  })
  const buttons = all(el)
    .filter((e) => e.type === 'button')
    .map((e) => label(e))
  expect(buttons).not.toContain(t('kits.import'))
  expect(buttons).not.toContain(t('kits.new'))
  state.hosts = had
})

test('Edit: a part removed and a name typed go in one kit.edit from the version shown', async () => {
  const sent: unknown[][] = []
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'kit.show')
        return {
          version: kit.version,
          files: ['agents/r.md', 'kit.toml', 'skills/x/SKILL.md'].map((path) => ({ path, size: 1 })),
          mcp: [],
          tools: [],
        }
      sent.push([host, m, p])
      return kit
    },
  } as never
  let el: ReactNode
  const { KitEdit } = await import('./kit-edit.tsx')
  function Host() {
    el = KitEdit({ client, src: 'local', kit, lib: [kit], close: () => {}, done: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle()
  await act(async () => find((e) => e.props?.['aria-label'] === `${t('kits.removePart')} r`).props.onClick())
  await act(async () =>
    find((e) => e.type === 'input' && e.props['aria-label'] === t('kits.newName')).props.onChange({
      target: { value: 'База' },
    }),
  )
  await settle()
  await act(async () => find((e) => e.type === 'button' && label(e) === t('kits.save')).props.onClick())
  await settle()
  expect(sent).toEqual([
    ['local', 'kit.edit', { name: 'vk-base', base: kit.version, title: 'База', drop: ['agents/r.md'] }],
  ])
})

// Behaviour change (the human, 2026-11-23): a chosen host's switch became Place on and Remove from…; the removal asks
// first, then assigns the list without it.
test('Kits: Place on adds a host; Remove from… asks, then drops it', async () => {
  const had = state.hosts
  state.hosts = ['local', 'vps'].map((name) => ({ name, connected: true, projects: [], workspaces: [], sessions: [] }))
  const sent: unknown[][] = []
  const some = { ...kit, hosts: ['local'] }
  const client = {
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'kit.list') return { dir: '/k', kits: [some] }
      if (m === 'kit.status') return { kits: [] }
      sent.push([host, m, p])
      return {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = KitsPage({ client, toHub: () => {} })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const btn = (text: string) => all(el).find((e) => e.type === 'button' && label(e) === text)
  await settle()
  await act(async () => btn(t('kits.place', { host: 'vps' }))!.props.onClick())
  expect(sent).toEqual([['local', 'kit.assign', { name: 'vk-base', hosts: ['local', 'vps'] }]])
  sent.length = 0
  await act(async () => btn(t('kits.unplace', { host: 'local' }))!.props.onClick())
  await settle()
  expect(sent).toEqual([])
  const dialog = all(el).find((e) => e.type === ConfirmDialog)!
  expect(dialog.props.text).toBe(t('kits.unplaceAsk', { name: 'vk-base', host: 'local' }))
  await act(async () => dialog.props.act())
  expect(sent).toEqual([['local', 'kit.assign', { name: 'vk-base', hosts: [] }]])
  state.hosts = had
})
