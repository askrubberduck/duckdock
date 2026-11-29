import { expect, test } from 'bun:test'

import { factoryScreen } from '../../client/factory-screen.ts'
import { factoryItem } from '../../client/lane-fixture.ts'
import { createMockClient } from '../../client/mock.ts'
import { groups } from '../../client/sidebar.ts'
import { key } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import { asProjectId } from '../../ids.ts'
import type { Result } from '../../protocol.ts'
import { links } from '../markdown.tsx'
import { setLinks } from '../models.tsx'
import type { MenuItems } from '../ui/menu.tsx'
import { chatMenu, type ChatMenuActions } from './chat.tsx'
import { chipMenu, lineMenu, type LineMenuActions } from './factory.ts'
import { hostMenu, type HostActions } from './host.tsx'
import { sidebarMenus, type SidebarMenuDeps } from './sidebar.tsx'

const labels = (items: MenuItems) => items.map((x) => x?.label ?? null)
const press = (items: MenuItems, label: string) => items.find((x) => x?.label === label)!.act!()

const mock = createMockClient()
const hosts = mock.hosts()
// local's projects on the Factory screen (factory-screen.ts), their names its host's
const projectsIn = (r: Result<'factory.list'>) =>
  factoryScreen(
    { local: r },
    { connected: ['local'], projectsOf: () => hosts.find((h) => h.name === 'local')!.projects, sessionsOf: () => [] },
    0,
  ).every
const h = hosts[0]!
const s = h.sessions[0]!
const r = { host: h, session: s, key: key(h.name, s.id) }

test("a chat tab's menu: pin follows the chat's pin, rename and remove run their acts", () => {
  const did: unknown[][] = []
  const acts: ChatMenuActions = {
    setRenaming: (v) => void did.push(['setRenaming', v]),
    pinnedChat: () => true,
    pinChat: (k) => void did.push(['pinChat', k]),
    pickChat: (host) => void did.push(['pickChat', host]),
    busy: () => false,
    continueWith: (x) => void did.push(['continueWith', x]),
    native: async (x) => void did.push(['native', x]),
    remove: (x) => void did.push(['remove', x]),
    interrupt: async (x) => void did.push(['interrupt', x]),
    remote: (x) => void did.push(['remote', x]),
    review: (host) => void did.push(['review', host]),
    exportMd: (x) => void did.push(['exportMd', x]),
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
    newWsIn: run('newWsIn'),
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
    curHost: h.name,
    newChatIn: rec('newChatIn'),
    setLayout: run('setLayout'),
    setFeed: run('setFeed'),
    pinnedChat: () => false,
    pinChat: rec('pinChat'),
    remove: rec('remove'),
    archiveChat: run('archiveChat'),
    restoreChat: run('restoreChat'),
    prFor: () => undefined,
    portsOf: () => [],
  }
  const g = groups(hosts, h.name).find((x) => x.on.length === 1)!
  const items = sidebarMenus(deps).groupMenu(g)
  expect(labels(items).slice(0, 4)).toEqual([t('menu.newWs'), t('side.addToHost'), t('menu.rename'), null])
  press(items, t('menu.newWs')) // the one way in: its dialog (acts/workspace.ts newWsIn)
  expect(did).toEqual([['newWsIn', g.on[0]!.h.name, g.on[0]!.p]])
  did.length = 0
  press(items, t('menu.rename'))
  expect(did).toEqual([['setRenaming', `p${g.key}`]])
  expect(labels(items)).not.toContain(t('board.title')) // the Labs' board off
  setLinks({ labs: ['board'] })
  press(sidebarMenus(deps).groupMenu(g), t('board.title'))
  setLinks({ labs: [] })
  expect(did.at(-1)).toEqual(['setOverlay', { k: 'board', host: g.on[0]!.h.name, project: g.on[0]!.p.id }])
})

test("the Factory's menu: its acts by their keys, then a submenu a project", async () => {
  const did: unknown[][] = []
  const id = asProjectId('p1'),
    run = factoryItem(id, 'ENG-1', 'working', 0, { costUsd: 2 })
  const r = await mock.call('local', 'factory.list', {})
  const [p] = projectsIn({
    ...r,
    items: [run],
    halted: {},
    paused: [id],
    admission: {},
    configured: { p1: { watch: { model: { agent: 'claude', model: 'm1' } } } },
  })
  if (!p) throw new Error('no project')
  const acts: LineMenuActions = {
    toggleForm: () => void did.push(['form']),
    halt: (ps, on) => void did.push(['halt', ps.map((x) => x.name), on]),
    resumeAuto: (x) => void did.push(['resumeAuto', x.name]),
    setUp: (h, x) => void did.push(['setUp', h, x]),
    models: () => [
      { value: null, label: t('factory.modelOff') },
      { value: { agent: 'claude', model: 'm1' }, label: 'claude m1' },
    ],
    setModel: (x, k, m) => void did.push(['model', x.name, k, m]),
  }
  const items = lineMenu({ projects: [p], form: true }, acts)
  expect(labels(items)).toEqual([
    t('factory.putOnGate'),
    t('factory.haltAll'),
    t('factory.resumeAll'),
    null,
    'demo · local',
  ])
  expect(items.slice(0, 3).map((x) => x!.disabled ?? false)).toEqual([false, false, true]) // none halted
  expect(items[0]!.checked).toBe(true) // the form open
  press(items, t('factory.putOnGate'))
  press(items, t('factory.haltAll'))
  const sub = items.at(-1)!.sub!
  expect(labels(sub)).toEqual([
    t('factory.halt'),
    t('factory.resumeAuto'),
    t('factory.watchModel'),
    t('factory.decideModel'),
    null,
    t('factory.settings'),
  ])
  const watch = sub.find((x) => x?.label === t('factory.watchModel'))!
  expect([watch.hint, watch.sub!.map((x) => x?.checked)]).toEqual(['claude m1', [false, true]])
  watch.sub![0]!.act!()
  press(sub, t('factory.settings'))
  expect(did).toEqual([['form'], ['halt', ['demo'], true], ['model', 'demo', 'watch', null], ['setUp', 'local', 'p1']])
})

test("a backlog chip's menu: last in the queue of each project of its tracker", async () => {
  const r = await mock.call('local', 'factory.list', {})
  const ps = projectsIn(r)
  const put: string[] = []
  const items = chipMenu({ key: 'ENG-301', projects: ps }, { put: (p) => void put.push(p.id) })
  expect(labels(items)).toEqual(ps.map((p) => t('factory.pool.putIn', { project: p.name })))
  items[0]!.act!()
  expect(put).toEqual([ps[0]!.id])
})

test("a host's menu disables it: this Mac after a confirm, a remote host at once; Remove only for a remote; its settings, agents and browser rows", () => {
  const did: unknown[][] = []
  const acts = {
    client: {
      enableHost: async (n: string, on: boolean) => void did.push(['enableHost', n, on]),
      openUrl: async (u: string | undefined, via: { host: string }) => void did.push(['openUrl', u, via.host]),
    },
    setOverlay: (o: { k: string; text?: string }) => void did.push(['setOverlay', o.k, o.text]),
    addProject: () => {},
    settings: (tab: string, x: { host: string }) => void did.push(['settings', tab, x.host]),
  } as unknown as HostActions
  const at = (name: string) => ({ ...h, name, connected: true, outdated: undefined })
  const local = hostMenu(at('local'), acts),
    box = hostMenu(at('box'), acts)
  expect([labels(local).includes(t('side.removeHost')), labels(box).includes(t('side.removeHost'))]).toEqual([
    false,
    true,
  ])
  // One Agents row instead of the logins; Host settings opens the host's page; a browser only through a remote host
  expect([labels(local).includes(t('menu.hostBrowser')), labels(box).includes(t('menu.hostBrowser'))]).toEqual([
    false,
    true,
  ])
  press(local, t('side.disableLocal'))
  press(box, t('side.disableHost'))
  press(box, t('menu.hostSettings'))
  press(box, t('menu.agents'))
  press(box, t('menu.hostBrowser'))
  expect(did).toEqual([
    ['setOverlay', 'confirm', t('confirm.disableLocal')],
    ['enableHost', 'box', false],
    ['settings', 'host', 'box'],
    ['settings', 'agents', 'box'],
    ['openUrl', undefined, 'box'],
  ])
})

test("the chats layout: the project's menu starts with New chat, its Layout writes the copy's setting; a chat row's menu", () => {
  const did: unknown[][] = []
  const deps = new Proxy(
    { wsRow: undefined, curHost: h.name, pinnedChat: () => false, prFor: () => undefined } as Record<string, unknown>,
    {
      get: (o, k: string) => (k in o ? o[k] : (...a: unknown[]) => (did.push([k, ...a]), Promise.resolve())),
    },
  ) as unknown as SidebarMenuDeps
  const p = { ...h.projects.find((x) => x.git)!, layout: 'chats' as const }
  const g = { key: 'g', name: p.name, on: [{ h, p }] }
  const items = sidebarMenus(deps).groupMenu(g)
  expect(labels(items).slice(0, 2)).toEqual([t('cmd.newChat'), t('menu.newWs')])
  press(items, t('cmd.newChat'))
  const layout = items.find((x) => x?.label === t('menu.layout'))!.sub!
  expect(layout.map((x) => [x?.label, x?.checked])).toEqual([
    [t('layout.chats'), true],
    [t('layout.workspaces'), false],
  ])
  press(layout, t('layout.workspaces'))
  expect(did).toEqual([
    ['newChatIn', h.name, p],
    ['setLayout', h.name, p, 'workspaces'],
  ])
  // the workspaces layout: no New chat; Layout still there to switch back
  const ws = sidebarMenus(deps).groupMenu({ ...g, on: [{ h, p: { ...p, layout: 'workspaces' } }] })
  expect(labels(ws)[0]).toBe(t('menu.newWs'))
  expect(labels(ws)).toContain(t('menu.layout'))

  const w = h.workspaces.find((x) => x.mode === 'worktree' && !x.archivedAt)!
  const s = h.sessions.find((x) => x.workspace.id === w.id) ?? h.sessions[0]!
  const row = { h, p, w, s, key: key(h.name, s.id), folder: false }
  did.length = 0
  const chat = sidebarMenus(deps).chatRowMenu(row)
  expect(labels(chat)).toEqual([
    t('menu.pin'),
    t('menu.rename'),
    t('menu.feedOff.chat'),
    t('cmd.archiveChat'),
    null,
    ...(w.branch ? [t('menu.copyBranch')] : []),
    t('cmd.archive'),
  ])
  press(chat, t('menu.pin'))
  press(chat, t('menu.feedOff.chat'))
  press(chat, t('cmd.archiveChat'))
  press(chat, t('cmd.archive'))
  expect(did).toEqual([
    ['pinChat', row.key],
    ['setFeed', h.name, { session: s.id }, true],
    ['archiveChat', h, s],
    ['archiveWs', h, w],
  ])
  // out of the feed: by itself, its toggle turns it on; by its workspace, the line names that level and acts on nothing
  const own = sidebarMenus(deps).chatRowMenu({ ...row, s: { ...s, feedOff: 'chat' } })
  expect(labels(own)).toContain(t('menu.feedOn.chat'))
  const wider = sidebarMenus(deps).chatRowMenu({ ...row, s: { ...s, feedOff: 'workspace' } })
  const by = wider.find((x) => x?.label === t('menu.feedOffBy', { why: t('board.off.workspace') }))
  expect(by?.disabled).toBe(true)
  // an archived chat's row: restore, or remove it for good
  did.length = 0
  const arch = sidebarMenus(deps).archivedChatMenu({ h, p, w, s, at: 1 })
  expect(labels(arch)).toEqual([t('side.restore'), null, t('cmd.removeChat')])
  press(arch, t('side.restore'))
  press(arch, t('cmd.removeChat'))
  expect(did).toEqual([
    ['restoreChat', h, s],
    ['remove', { host: h, session: s, key: row.key }],
  ])
  // a chat in the project's folder: the chat's items only
  expect(labels(sidebarMenus(deps).chatRowMenu({ ...row, folder: true }))).toEqual([
    t('menu.pin'),
    t('menu.rename'),
    t('menu.feedOff.chat'),
    t('cmd.archiveChat'),
  ])
})

// A workspace's open items over its listening ports (hostd host.ports): none, its own port; one, an item; more, a group
// by port. Each opens its link through the workspace's host.
test("a workspace's menu opens its listening ports: one an item, more a group, none its own port", () => {
  const w = { ...h.workspaces.find((x) => !x.archivedAt)!, port: 20000 }
  const p = (port: number, name: string, v6?: true) => ({ workspace: w.id, port, name, pid: port, ...(v6 && { v6 }) })
  const opened: [string, string | undefined][] = []
  const was = links.host
  links.host = (url, host) => void opened.push([url, host])
  try {
    const menu = (ports: ReturnType<typeof p>[]) =>
      sidebarMenus(
        new Proxy(
          {
            wsRow: undefined,
            curHost: h.name,
            prFor: () => undefined,
            portsOf: () => ports,
            viewsOf: () => [],
            editorItems: () => [],
          } as Record<string, unknown>,
          {
            get: (o, k: string) => (k in o ? o[k] : () => Promise.resolve()),
          },
        ) as unknown as SidebarMenuDeps,
      ).wsMenu(h, w)
    // the open items: a port's (…:5173, localhost:20000) or the group
    const open = (items: MenuItems) =>
      items.filter((x) => !!x?.label && (x.label === t('menu.openPorts') || /:\d+$/.test(x.label)))
    expect(open(menu([])).map((x) => x?.label)).toEqual([t('menu.openPort', { port: 20000 })])
    const one = open(menu([p(5173, 'vite')]))
    expect(one.map((x) => [x?.label, x?.hint])).toEqual([[t('menu.openListening', { port: 5173 }), 'vite']])
    one[0]!.act!()
    const group = open(menu([p(5173, 'vite'), p(6006, 'node', true)]))
    expect(group.map((x) => x?.label)).toEqual([t('menu.openPorts')])
    const sub = group[0]!.sub!
    expect(sub.map((x) => [x?.label, x?.hint])).toEqual([
      [':5173', 'vite'],
      [':6006', 'node'],
    ])
    sub[1]!.act!()
    expect(opened).toEqual([
      ['http://localhost:5173', h.name],
      ['http://[::1]:6006', h.name],
    ])
  } finally {
    links.host = was
  }
})
