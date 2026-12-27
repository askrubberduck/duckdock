/** @jsxImportSource react */
// Settings › Hosts, a group's folders over the mock with a hub: made, edited, allowed here and deleted.
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ComponentProps, type ReactNode } from 'react'

import { bindHosts } from '../client/host-domain.ts'
import { createMockClient } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { until } from '../test-hostd.ts'
import { all, label, settle } from './factory-harness.tsx'
import { Conflict, FolderForm, GroupFolders } from './settings-folders.tsx'
import { GroupsPage } from './settings-groups.tsx'
import { Field, Leave } from './settings-kit.tsx'
import { List } from './ui/list.tsx'
import { ConfirmDialog } from './ui/ui.tsx'

test('Groups: a folder is added with this computer, gets another path and an own one, waits for Allow when the hub asks, and is deleted', async () => {
  const had = state.hosts
  const c = createMockClient()
  const hub = 'server-1'
  await c.addHost('server-2')
  const db = (name: string) => c.db().find((h) => h.name === name)!
  await c.call(hub, 'hub.set', { members: [{ block: 'Host server-2\n  HostName x', known: 'x' }], epoch: 1, self: hub })
  db(hub).hub = ['server-2']
  db('server-2').member = { name: hub, epoch: 1 }
  await c.call('local', 'folders.hub', { hub })
  const id = async (h: string) => (await c.call(h, 'library.state', {})).id
  const [me, two] = [await id('local'), await id('server-2')]
  const { main } = await c.call(hub, 'group.list', {})
  const groupFolders = async () => (await c.call(hub, 'group.list', {})).groups[main]!.folders ?? {}
  const openHere = async () => (await c.call('local', 'folders.allowed', {})).folders.map((x) => [x.folder, x.path])

  state.hosts = structuredClone(c.db())
  bindHosts(c.call)
  // The page, its folders and the open one's form, each rendered for its hooks and read as a tree.
  let list: ReactNode, form: ReactNode, conflict: ReactNode
  function Clash(p: ComponentProps<typeof Conflict>) {
    conflict = Conflict(p)
    return <text>conflict</text>
  }
  function Form(p: ComponentProps<typeof FolderForm>) {
    form = FolderForm(p)
    const x = all(form).find((e) => e.type === Conflict)
    conflict = undefined
    return x ? <Clash {...x.props} /> : <text>form</text>
  }
  function Folders(p: ComponentProps<typeof GroupFolders>) {
    list = GroupFolders(p)
    const open = all(list).find((e) => e.type === List)?.props.open,
      f = all(list).find((e) => e.type === FolderForm && e.props.r.name === open)
    form = undefined
    return f ? <Form {...f.props} /> : <text>folders</text>
  }
  function Page() {
    const f = all(GroupsPage({ client: c as never, toEnv: () => {} })).find(
      (e) => e.type === GroupFolders && e.props.id === main,
    )
    return f ? <Folders {...f.props} /> : <text>page</text>
  }
  const r = await testRender(<Page />, { width: 20, height: 2 })
  try {
    const shown = <T,>(f: () => T | Promise<T>, what: string) => until(async () => (await settle(r), f()), 5000, what)
    const btn = (n: ReactNode, text: string) => all(n).find((e) => e.type === 'button' && label(e) === text)
    const field = (n: ReactNode, text: string) => all(n).find((e) => e.type === Field && e.props.label === text)
    const own = (host: string) => all(form).find((e) => e.props['aria-label'] === t('folders.ownOn', { host }))
    const draft = (n: ReactNode) => all(n).find((e) => e.type === Leave)?.props.on
    const submit = (n: ReactNode) =>
      act(async () =>
        all(n)
          .find((e) => e.type === 'form')!
          .props.onSubmit({ preventDefault() {} }),
      )

    const add = await shown(() => btn(list, t('folders.add')), 'the folders')
    await act(async () => add!.props.onClick())
    await act(async () => field(list, t('folders.path'))!.props.set('~/notes/'))
    await submit(list)
    await shown(() => own('server-2') && own('local'), 'the new folder, open, with its machines')
    expect(await groupFolders()).toEqual({ notes: { path: '~/notes', own: { [me]: {} } } })
    expect(await openHere()).toEqual([['notes', '~/notes']])

    await act(async () => field(form, t('folders.path'))!.props.set('~/all'))
    await act(async () => own('server-2')!.props.onChange({ target: { value: '/data/clash' } }))
    expect(draft(form)).toBe(true) // leaving the page now asks: it dropped the paths typed
    await submit(form)
    // the opening here follows the path, last
    await shown(() => draft(form) === false, 'no draft once saved')
    await shown(async () => Bun.deepEquals(await openHere(), [['notes', '~/all']]), 'the saved paths')
    expect(await groupFolders()).toEqual({
      notes: { path: '~/all', own: { [me]: {}, [two]: { path: '/data/clash' } } },
    })
    expect(btn(form, t('folders.allow'))).toBeUndefined()

    // the file in conflict there: what differs, then one version kept on both
    const diff = await shown(() => btn(conflict, t('folders.diff')), 'both versions')
    await act(async () => diff!.props.onClick())
    expect(all(conflict).flatMap((e) => (['add', 'del'].includes(e.props.className) ? [label(e)] : []))).toEqual([
      '+ Plan, build, then review.\n',
      '- Build, then review.\n',
    ])
    await act(async () =>
      all(conflict)
        .find((e) => e.props['aria-label'] === `${t('folders.keep')}: server-2`)!
        .props.onClick(),
    )
    await shown(() => !all(form).some((e) => e.type === Conflict), 'no conflict')
    const rows = (await c.call(hub, 'folders.status', {})).rows
    expect(rows.map((x) => x.conflicts)).toEqual([0, 0, 0])

    // another computer of the human moves the folder here: this one lets nothing in by itself
    await c.call(hub, 'group.put', {
      id: main,
      folders: { notes: { path: '~/all', own: { [me]: { path: '~/secret' } } } },
    })
    await shown(() => btn(form, t('folders.allow')), 'the waiting row')
    // and no save of something else does
    await act(async () => field(form, t('folders.ignore'))!.props.set('dist'))
    await submit(form)
    await shown(
      async () => (await groupFolders()).notes?.ignore && !btn(form, t('folders.allow'))?.props.disabled,
      'the save',
    )
    expect(await openHere()).toEqual([['notes', '~/all']])
    await act(async () => btn(form, t('folders.allow'))!.props.onClick())
    await shown(() => !btn(form, t('folders.allow')), 'the row let in')
    expect(await openHere()).toEqual([['notes', '~/secret']])

    await act(async () => btn(form, t('folders.delete'))!.props.onClick())
    await act(async () =>
      all(form)
        .find((e) => e.type === ConfirmDialog)!
        .props.act(),
    )
    await shown(() => !all(list).some((e) => e.type === List), 'no folder')
    expect([await groupFolders(), await openHere()]).toEqual([{}, []])
  } finally {
    await act(async () => r.renderer.destroy())
    bindHosts(undefined)
    state.hosts = had
  }
})
