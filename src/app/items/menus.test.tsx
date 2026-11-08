import { expect, test } from 'bun:test'

import { createMockClient } from '../../client/mock.ts'
import { groups } from '../../client/sidebar.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { chatMenu, type ChatMenuActions } from './chat.tsx'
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
