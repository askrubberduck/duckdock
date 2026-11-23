/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactElement, type ReactNode } from 'react'

import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { all, label } from './factory-harness.tsx'
import { ArchivePage } from './settings-archive.tsx'
import { ListRow, ListStatus } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'
import { ConfirmDialog, Switch } from './ui/ui.tsx'

test('Archive: its switch patches dock archive.on; Now runs that host', async () => {
  const had = state.hosts
  state.hosts = [{ name: 'vps', connected: true, projects: [], workspaces: [], sessions: [] }]
  const sent: unknown[] = []
  const client = {
    archive: () => ({ vps: { at: Date.now(), size: 5e6 } }),
    archiveRoot: () => '/tmp/archive',
    archiveNow: async (host: string) => void sent.push(['now', host]),
    call: async (...x: unknown[]) => (x[1] === 'settings.get' ? { host: {} } : void sent.push(['call', ...x])), // checkpoints: their own test
    on: () => () => {},
  } as never
  let dock = {}
  let el: ReactNode,
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    el = ArchivePage({ client, dock, save: async (p) => void sent.push(['dock', p]) })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  const btn = (text: string) => find((e) => e.type === 'button' && label(e) === text)
  await settle()

  await act(async () =>
    find((e) => e.type === Switch && e.props.name === 'archive').props.onChange({ target: { checked: true } }),
  )
  expect(sent).toEqual([['dock', { archive: { on: true } }]])
  const to = () => find((e) => e.type === Seg && e.props.name === 'archive-to').props.options
  expect(to()[1]).toEqual({ value: 'hub', label: t('archive.toHubNone'), disabled: true }) // no hub: none to pick

  dock = { archive: { on: true } }
  await act(async () => redraw())
  await settle()
  sent.length = 0
  expect(btn(t('archive.now')).props.disabled).toBe(false)
  await act(async () => btn(t('archive.now')).props.onClick())
  expect(sent).toEqual([['now', 'vps']])
  state.hosts = had
})

test('Restore to…: another home is disabled; nothing goes without the confirm, which names the target’s chats; then restore, removeHost', async () => {
  const had = state.hosts
  const host = { connected: true, projects: [], workspaces: [], sessions: [] }
  state.hosts = [
    { ...host, name: 'a', home: '/home/u' },
    { ...host, name: 'b', home: '/home/u', sessions: [{}, {}] as never },
    { ...host, name: 'c', home: '/root' },
  ]
  const sent: unknown[] = []
  const client = {
    archive: () => ({ a: { at: Date.now(), home: '/home/u' } }),
    archiveRoot: () => '/tmp/archive',
    archiveRestore: async (from: string, to: string) => void sent.push(['restore', from, to]),
    removeHost: async (h: string) => void sent.push(['rm', h]),
    // checkpoints: their own test
    call: async (...x: unknown[]) =>
      x[1] === 'settings.get'
        ? { host: {} }
        : x[1] === 'workspace.list'
          ? (sent.push(['list', x[0]]), [])
          : void sent.push(['call', ...x]),
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = ArchivePage({ client, dock: { archive: { on: true } }, save: async (p) => void sent.push(['dock', p]) })
    return <text>page</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)
  const row = find((e) => e.type === ListRow && e.props.id === 'a')!
  const restore = all(row).find((e) => e.type === 'button' && label(e) === t('archive.restore'))!
  await settle()
  await act(async () => restore.props.onClick())
  await settle()
  const target = (n: string) => find((e) => e.type === 'button' && e.props.className === 'mono' && label(e) === n)!
  expect(find((e) => e.type === 'button' && label(e) === 'a' && e.props.className === 'mono')).toBeUndefined()
  expect(target('c').props.disabled).toBe(true)
  expect(target('c').props.title).toBe(t('archive.restoreHome', { host: 'c', home: '/root' }))
  expect(target('b').props.disabled).toBe(false)
  await act(async () => target('b').props.onClick())
  await settle()
  const dialog = () => find((e) => e.type === ConfirmDialog)
  expect(dialog()!.props.text).toContain(t('archive.restoreLoses', { to: 'b', chats: 2, projects: 0 }))
  await act(async () => dialog()!.props.close())
  await settle()
  expect(dialog()).toBeUndefined()
  expect(sent).toEqual([])

  await act(async () =>
    all(row)
      .find((e) => e.type === 'button' && label(e) === t('archive.restore'))!
      .props.onClick(),
  )
  await settle()
  await act(async () => target('b').props.onClick())
  await settle()
  await act(async () => dialog()!.props.act())
  await settle()
  expect(sent).toEqual([
    ['restore', 'a', 'b'],
    ['list', 'b'], // the target's workspaces as the restore left them: their pins move to it
    ['rm', 'a'],
  ])
  state.hosts = had
})

test('Archive to the hub: a member reads and runs on the hub; the hub itself here; back to mac patches to null', async () => {
  const had = state.hosts
  const host = { connected: true, projects: [], workspaces: [], sessions: [] }
  state.hosts = [
    { ...host, name: 'h', hub: ['m'] },
    { ...host, name: 'm' },
  ]
  const sent: unknown[] = []
  const client = {
    archive: () => ({ h: { at: Date.now() } }),
    archiveRoot: () => '/tmp/archive',
    archiveNow: async (host: string) => void sent.push(['now', host]),
    call: async (host: string, m: string, p: unknown) => {
      if (m === 'settings.get') return { host: {} } // checkpoints: their own test
      sent.push(['call', host, m, p])
      return m === 'archive.status' ? { hosts: { m: { at: Date.now(), size: 1e6 } }, root: '/home/h/archive' } : {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = ArchivePage({
      client,
      dock: { archive: { on: true, to: 'hub' } },
      save: async (p) => void sent.push(['dock', p]),
    })
    return <text>page</text>
  }
  let r!: Awaited<ReturnType<typeof testRender>>
  await act(async () => void (r = await testRender(<Host />, { width: 20, height: 2 })))
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  const find = (f: (e: ReactElement<any>) => boolean) => all(el).find(f)!
  await settle()
  expect(sent).toEqual([['call', 'h', 'archive.status', {}]])
  const seg = find((e) => e.type === Seg && e.props.name === 'archive-to')
  expect(seg.props.value).toBe('hub')
  expect(seg.props.options[1]).toEqual({ value: 'hub', label: t('archive.toHub', { host: 'h' }) })
  expect(all(el).some((e) => e.type === 'span' && label(e) === '/home/h/archive')).toBe(true) // the hub's root
  const row = (name: string) => find((e) => e.type === ListRow && e.props.id === name)
  const words = (e: ReactElement<any>) => all(e).find((x) => x.type === ListStatus)!.props.word
  expect(words(row('m'))).toContain(t('archive.onHub'))
  expect(words(row('h'))).not.toContain(t('archive.onHub'))
  const now = (name: string) => all(row(name)).find((e) => e.type === 'button' && label(e) === t('archive.now'))!
  sent.length = 0
  await act(async () => now('m').props.onClick())
  await settle()
  expect(sent).toContainEqual(['call', 'h', 'archive.now', { host: 'm' }])
  expect(sent).not.toContainEqual(['now', 'm'])
  sent.length = 0
  await act(async () => now('h').props.onClick())
  expect(sent).toEqual([['now', 'h']])
  sent.length = 0
  await act(async () => seg.props.onChange('mac'))
  expect(sent).toEqual([['dock', { archive: { to: null } }]])
  state.hosts = had
})

test('Checkpoints: each connected host’s own from settings.get; its switch patches that host; off line, disabled', async () => {
  const had = state.hosts
  const host = { projects: [], workspaces: [], sessions: [] }
  state.hosts = [
    { ...host, name: 'a', connected: true },
    { ...host, name: 'b', connected: false },
  ]
  const sent: unknown[] = []
  const client = {
    archive: () => ({}),
    archiveRoot: () => '/tmp/archive',
    call: async (h: string, m: string, p: unknown) => {
      sent.push([h, m, p])
      return m === 'settings.get' ? { host: { checkpoints: { every: 5 } } } : {}
    },
    on: () => () => {},
  } as never
  let el: ReactNode
  function Host() {
    el = ArchivePage({ client, dock: { archive: { on: true } }, save: async () => {} })
    return <text>page</text>
  }
  let r!: Awaited<ReturnType<typeof testRender>>
  await act(async () => void (r = await testRender(<Host />, { width: 20, height: 2 })))
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      await r.renderOnce()
    })
  await settle()
  expect(sent).toEqual([['a', 'settings.get', {}]])
  // Behaviour change (the human, 2026-11-23): a checkbox in the row's body, no switch in the row.
  const sw = (name: string) =>
    all(all(el).find((e) => e.type === ListRow && e.props.id === name)!).find(
      (e) => e.type === 'input' && e.props.name === 'checkpoints',
    )!
  const tip = (name: string) =>
    all(all(el).find((e) => e.type === ListRow && e.props.id === name)!).find((e) => e.type === 'label')!.props.title
  expect(sw('a').props).toMatchObject({ checked: false, disabled: false })
  expect(tip('a')).toBe(t('archive.checkpointsHint', { n: 5 }))
  expect(sw('b').props.disabled).toBe(true)
  expect(tip('b')).toBe(t('archive.checkpointsHint', { n: 15 }))
  sent.length = 0
  await act(async () => sw('a').props.onChange({ target: { checked: true } }))
  await settle()
  expect(sent).toEqual([
    ['a', 'settings.setHost', { patch: { checkpoints: { on: true } } }],
    ['a', 'settings.get', {}],
  ])
  state.hosts = had
})
