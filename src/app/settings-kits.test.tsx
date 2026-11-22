/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactElement, type ReactNode } from 'react'

import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import type { HostKit, LibraryKit } from '../protocol.ts'
import { all, label } from './factory-harness.tsx'
import { KitsPage } from './settings-kits.tsx'
import { Seg } from './ui/menu.tsx'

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
  await act(async () => find((e) => e.type === 'button' && e.props['aria-expanded'] === false).props.onClick())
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
