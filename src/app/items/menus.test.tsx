import { expect, test } from 'bun:test'

import { factoryItem } from '../../client/lane-fixture.ts'
import { createMockClient } from '../../client/mock.ts'
import { groups } from '../../client/sidebar.ts'
import { key, state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import { projectsOf } from '../factory-parts.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { chatMenu, type ChatMenuActions } from './chat.tsx'
import { chipMenu, lineMenu, type LineMenuActions } from './factory.ts'
import { sidebarMenus, type SidebarMenuDeps } from './sidebar.tsx'

const labels = (items: MenuItems) => items.map((x) => x?.label ?? null)
const press = (items: MenuItems, label: string) => items.find((x) => x?.label === label)!.act!()

const mock = createMockClient()
const hosts = mock.hosts()
const h = hosts[0]!
const s = h.sessions[0]!
const r = { host: h, session: s, key: key(h.name, s.id) }

test("a chat tab's menu: pin follows the chat's pin, rename and remove run their acts", () => {
  const did: unknown[][] = []
  const acts: ChatMenuActions = {
    setRenaming: (v) => void did.push(['setRenaming', v]),
    pinnedChat: () => true,
    pinChat: (k) => void did.push(['pinChat', k]),
    call: mock.call,
    pickChat: (host) => void did.push(['pickChat', host]),
    busy: () => false,
    continueWith: (x) => void did.push(['continueWith', x]),
    native: async (x) => void did.push(['native', x]),
    remove: (x) => void did.push(['remove', x]),
    interrupt: async (x) => void did.push(['interrupt', x]),
    remote: (x) => void did.push(['remote', x]),
    review: (host) => void did.push(['review', host]),
  }
  const items = chatMenu({ remoteBusy: new Set() }, acts, r)
  expect(labels(items)).toContain(t('menu.unpin'))
  press(items, t('menu.rename'))
  press(items, t('cmd.removeChat'))
  press(items, t('menu.unpin'))
  expect(did).toEqual([
    ['setRenaming', `c${r.key}`],
    ['remove', r],
    ['pinChat', r.key],
  ])
})

test("a project group's menu on one host is its project's, with add-to-host and rename after the new-workspace items", () => {
  const did: unknown[][] = []
  const rec =
    (k: string) =>
    (...a: unknown[]) =>
      void did.push([k, ...a])
  const run =
    (k: string) =>
    async (...a: unknown[]) =>
      void did.push([k, ...a])
  const deps: SidebarMenuDeps = {
    wsRow: undefined,
    setOverlay: rec('setOverlay'),
    openEditor: run('openEditor'),
    projectSettings: rec('projectSettings'),
    quickWs: run('quickWs'),
    createFrom: rec('createFrom'),
    setTrust: async (_h, p) => p,
    removeProject: rec('removeProject'),
    setRenaming: rec('setRenaming'),
    addTo: rec('addTo'),
    putWs: rec('putWs'),
    newGroup: rec('newGroup'),
    ungroup: rec('ungroup'),
    editGroup: rec('editGroup'),
    deleteGroup: rec('deleteGroup'),
    archiveWs: run('archiveWs'),
    restoreWs: run('restoreWs'),
    dock: { add: rec('add') },
    setCompose: rec('setCompose'),
    pickWs: rec('pickWs'),
    showChanges: rec('showChanges'),
    review: rec('review'),
    editorItems: () => [],
    wsViewOpen: rec('wsViewOpen'),
    viewsOf: () => [],
    removeWs: run('removeWs'),
  }
  const g = groups(hosts, h.name).find((x) => x.on.length === 1)!
  const items = sidebarMenus(deps).groupMenu(g)
  expect(labels(items).slice(0, 5)).toEqual([
    t('menu.newWs'),
    t('menu.newWsDetails'),
    t('side.addToHost'),
    t('menu.rename'),
    null,
  ])
  press(items, t('menu.rename'))
  expect(did).toEqual([['setRenaming', `p${g.key}`]])
})

test("the Line's menu: its acts by their keys, then a submenu a project with its header row's acts", async () => {
  const did: unknown[][] = []
  const id = asProjectId('p1'),
    run = factoryItem(id, 'ENG-1', 'working', 0, { costUsd: 2 }) // no epic: no initiative
  const r = await mock.call('local', 'factory.list', {})
  const was = state.hosts
  state.hosts = hosts // the project's name, its host's; put back once read
  const [p] = projectsOf(
    [
      [
        'local',
        { ...r, items: [run], halted: {}, paused: [id], admission: {}, configured: { p1: { watch: { model: 'm1' } } } },
      ],
    ],
    {},
    {},
  )
  state.hosts = was
  if (!p) throw new Error('no project')
  const acts: LineMenuActions = {
    go: (v) => void did.push(['go', v]),
    toggleForm: () => void did.push(['form']),
    halt: (ps, on) => void did.push(['halt', ps.map((x) => x.name), on]),
    resumeAuto: (x) => void did.push(['resumeAuto', x.name]),
    setBare: (pk) => void did.push(['bare', pk]),
    setUp: (h, x) => void did.push(['setUp', h, x]),
    models: () => [
      { value: '', label: 'Off' },
      { value: 'm1', label: 'M1' },
    ],
    setModel: (x, k, m) => void did.push(['model', x.name, k, m]),
  }
  const items = lineMenu({ projects: [p], needs: 0, form: true, bare: '', remote: false }, acts)
  expect(labels(items)).toEqual([
    t('factory.view.needs'),
    t('factory.putOnGate'),
    t('factory.haltAll'),
    t('factory.resumeAll'),
    null,
    'demo · local',
  ])
  expect(items.slice(0, 4).map((x) => x!.disabled ?? false)).toEqual([true, false, false, true]) // nothing needs you, none halted
  expect(items[1]!.checked).toBe(true) // the form open
  press(items, t('factory.putOnGate'))
  press(items, t('factory.haltAll'))
  const sub = items.at(-1)!.sub!
  expect(labels(sub)).toEqual([
    t('factory.halt'),
    t('factory.resumeAuto'),
    t('factory.unowned', { n: 1, usd: '$2.00' }),
    t('factory.watchModel'),
    t('factory.decideModel'),
    null,
    t('factory.settings'),
  ])
  const watch = sub.find((x) => x?.label === t('factory.watchModel'))!
  expect([watch.hint, watch.sub!.map((x) => x?.checked)]).toEqual(['M1', [false, true]])
  watch.sub![0]!.act!()
  press(sub, t('factory.unowned', { n: 1, usd: '$2.00' }))
  press(sub, t('factory.settings'))
  expect(did).toEqual([
    ['form'],
    ['halt', ['demo'], true],
    ['model', 'demo', 'watch', ''],
    ['bare', 'local/p1'],
    ['setUp', 'local', 'p1'],
  ])
  // a paired device: the models shown, not picked; no settings
  const remote = lineMenu({ projects: [p], needs: 2, form: false, bare: '', remote: true }, acts).at(-1)!.sub!
  expect([
    remote.find((x) => x?.label === t('factory.watchModel'))!.disabled,
    labels(remote).includes(t('factory.settings')),
  ]).toEqual([true, false])
})

test("a backlog chip's menu: last in the queue of each project of its tracker", async () => {
  const r = await mock.call('local', 'factory.list', {})
  state.hosts = hosts
  const ps = projectsOf([['local', r]], {}, {})
  const put: string[] = []
  const items = chipMenu({ key: 'ENG-301', projects: ps }, { put: (p) => void put.push(p.id) })
  expect(labels(items)).toEqual(ps.map((p) => t('factory.pool.putIn', { project: p.name })))
  items[0]!.act!()
  expect(put).toEqual([ps[0]!.id])
})
