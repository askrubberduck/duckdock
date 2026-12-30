import { expect, test } from 'bun:test'

import { factoryItem, lineProject } from '../../client/factory/lane-fixture.ts'
import { factoryScreen } from '../../client/factory/screen.ts'
import { createMockClient } from '../../client/mock.ts'
import { chatRows, groups } from '../../client/sidebar.ts'
import type { SpaceRow } from '../../client/spaces.ts'
import { key, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import type { FactoryItem, Result } from '../../protocol.ts'
import { asProjectId, asWorkspaceId } from '../../protocol/ids.ts'
import { setLinks } from '../shared-prefs.ts'
import type { MenuItems } from '../ui/menu.tsx'
import { chatMenu, type ChatMenuActions } from './chat.tsx'
import { chipMenu, lineMenu, rankMenu, type LineMenuActions } from './factory.ts'
import { hostMenu, type HostActions } from './host.tsx'
import { sidebarMenus, type SidebarMenuDeps } from './sidebar.tsx'
import { termMenu } from './spaces.ts'

const labels = (items: MenuItems) => items.map((x) => x?.label ?? null)
const press = (items: MenuItems, label: string) => items.find((x) => x?.label === label)!.act!()

const mock = createMockClient()
const hosts = mock.hosts()
// local's projects on the Factory screen (client/factory/screen.ts), their names its host's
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
    native: (x) => void did.push(['native', x]),
    remove: (x) => void did.push(['remove', x]),
    interrupt: async (x) => void did.push(['interrupt', x]),
    remote: (x) => void did.push(['remote', x]),
    keepWarm: (x) => void did.push(['keepWarm', x]),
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
  // Remote Control is Claude's
  const has = (x: object) =>
    labels(chatMenu({ remoteBusy: new Set() }, acts, { ...r, session: { ...s, ...x } })).includes(t('remote.title'))
  expect([has({ agent: 'claude' }), has({ agent: 'codex' })]).toEqual([true, false])
})

// The sidebar menus' acts, each recorded in did.
function sidebarDeps(did: unknown[][]): SidebarMenuDeps {
  const rec =
    (k: string) =>
    (...a: unknown[]) =>
      void did.push([k, ...a])
  const run =
    (k: string) =>
    async (...a: unknown[]) =>
      void did.push([k, ...a])
  return {
    setDialog: rec('setDialog'),
    openEditor: run('openEditor'),
    projectSettings: rec('projectSettings'),
    newWsIn: run('newWsIn'),
    removeProject: rec('removeProject'),
    setRenaming: rec('setRenaming'),
    addTo: rec('addTo'),
    putWs: rec('putWs'),
    orderProject: rec('orderProject'),
    orderWs: rec('orderWs'),
    newGroup: rec('newGroup'),
    ungroup: rec('ungroup'),
    editGroup: rec('editGroup'),
    deleteGroup: rec('deleteGroup'),
    archiveWs: run('archiveWs'),
    restoreWs: run('restoreWs'),
    editorItems: () => [],
    showScreen: rec('showScreen'),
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
  }
}

test('Move up and Move down put a project and a workspace past the next row; an end disables its own', () => {
  const p = { ...h.projects[0]!, layout: 'workspaces' as const },
    base = h.workspaces.find((x) => x.mode === 'worktree' && !x.archivedAt)!,
    ws = ['a', 'b', 'c', 'old'].map((id, rank) => ({
      ...base,
      id: asWorkspaceId(id),
      projectId: p.id,
      rank,
      archivedAt: id === 'old' ? 1 : undefined,
    })),
    ps = [p, ...['p2', 'p3'].map((id) => ({ ...p, id: asProjectId(id), path: `/${id}`, origin: null }))].map(
      (x, rank) => ({ ...x, approvedOrigin: null, git: false, rank }),
    ),
    one: HostState = { ...h, projects: ps, workspaces: ws, sessions: [] },
    was = state.hosts
  state.hosts = [one]
  try {
    const gs = groups([one], h.name),
      steps = (menu: (d: SidebarMenuDeps) => MenuItems) => {
        const did: unknown[][] = [],
          sub = menu(sidebarDeps(did)).find((x) => x?.label === t('menu.move'))!.sub!
        for (const l of [t('menu.moveUp'), t('menu.moveDown')]) {
          const x = sub.find((y) => y?.label === l)!
          if (!x.disabled) x.act!()
        }
        return did.map((x) => x.slice(-2))
      }
    expect(gs.map((g) => steps((d) => sidebarMenus(d).groupMenu(g)))).toEqual([
      [[gs[1]!.key, true]],
      [
        [gs[0]!.key, false],
        [gs[2]!.key, true],
      ],
      [[gs[1]!.key, false]],
    ])
    expect(ws.slice(0, 3).map((w) => steps((d) => sidebarMenus(d).wsMenu(one, w)))).toEqual([
      [[key(h.name, 'b'), true]],
      [
        [key(h.name, 'a'), false],
        [key(h.name, 'c'), true],
      ],
      [[key(h.name, 'b'), false]], // the archived one has no row
    ])
  } finally {
    state.hosts = was
  }
})

test("a worktree chat's row moves its workspace to another host; a subchat's does not", () => {
  const did: unknown[][] = [],
    menus = sidebarMenus(sidebarDeps(did)),
    to = hosts.find((x) => x.connected && x.name !== h.name)!
  const row = chatRows(groups(hosts, h.name)[0]!).find((x) => x.w.mode === 'worktree')!
  const move = (x: typeof row) => menus.chatRowMenu(x).find((i) => i?.label === t('menu.move'))
  const was = state.hosts
  state.hosts = hosts
  try {
    press(move(row)!.sub!, t('move.toHost', { host: to.name }))
    expect(move({ ...row, s: { ...row.s, parent: row.s.id } })).toBeUndefined()
  } finally {
    state.hosts = was
  }
  expect(did).toEqual([['setDialog', { k: 'move', host: row.h.name, what: { k: 'ws', w: row.w }, to: to.name }]])
})

test("the Factory's menu: its acts by their keys, then a submenu a project", async () => {
  const did: unknown[][] = []
  const id = asProjectId('p1'),
    run = factoryItem(id, 'ENG-1', 'build', 0, { costUsd: 2 })
  const r = await mock.call('local', 'factory.list', {})
  const [p] = projectsIn({
    ...r,
    items: [run],
    projects: {
      [id]: lineProject({ config: {} }),
    },
  })
  if (!p) throw new Error('no project')
  const acts: LineMenuActions = {
    toggleForm: () => void did.push(['form']),
    halt: (ps, on) => void did.push(['halt', ps.map((x) => x.name), on]),
    setUp: (h, x) => void did.push(['setUp', h, x]),
  }
  const items = lineMenu({ projects: [p], form: true }, acts)
  expect(labels(items)).toEqual([t('factory.putOnGate'), null, 'demo · local'])
  expect(items[0]!.checked).toBe(true) // the form open
  press(items, t('factory.putOnGate'))
  const sub = items.at(-1)!.sub!
  press(sub, t('factory.halt'))
  expect(labels(sub)).toEqual([t('factory.halt'), null, t('factory.settings')])
  press(sub, t('factory.settings'))
  expect(did).toEqual([['form'], ['halt', ['demo'], true], ['setUp', 'local', 'p1']])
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

test("a queued ticket's menu moves it in its project's queue without a drag; an end disables its own", () => {
  const id = asProjectId('p1'),
    items = ['Q1', 'Q2', 'Q3'].map((k, n) => factoryItem(id, k, 'queued', n)),
    run = factoryItem(id, 'W1', 'build', 0)
  const [q1, q2, q3] = items as [FactoryItem, FactoryItem, FactoryItem]
  const cases: [FactoryItem, (string | null)[], (boolean | undefined)[]][] = [
    [q1, [null, 'Q3', null], [true, false, true]],
    [q2, ['Q1', null, 'Q1'], [false, false, false]],
    [q3, ['Q2', null, 'Q1'], [false, true, false]],
  ]
  for (const [i, before, off] of cases) {
    const did: (string | null)[] = []
    const m = rankMenu({ items: [...items, run], i }, { rank: (b) => void did.push(b) })
    expect(labels(m)).toEqual([t('menu.moveUp'), t('menu.moveDown'), t('factory.moveTop'), null])
    expect(m.map((x) => x?.disabled)).toEqual([...off, undefined])
    for (const x of m) if (x && !x.disabled) x.act!()
    expect(did).toEqual(before.filter((_, n) => !off[n]))
  }
  expect(rankMenu({ items: [...items, run], i: run }, { rank: () => {} })).toEqual([])
})

test("a host's menu disables it: this Mac after a confirm, a remote host at once; Remove only for a remote; its settings and browser rows", () => {
  const did: unknown[][] = []
  const acts = {
    client: {
      enableHost: async (n: string, on: boolean) => void did.push(['enableHost', n, on]),
      openUrl: async (u: string | undefined, via: { host: string }) => void did.push(['openUrl', u, via.host]),
    },
    setDialog: (o: { k: string; text?: string }) => void did.push(['setDialog', o.k, o.text]),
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
  // Host settings opens the host's page; a browser only through a remote host
  expect([labels(local).includes(t('menu.hostBrowser')), labels(box).includes(t('menu.hostBrowser'))]).toEqual([
    false,
    true,
  ])
  press(local, t('side.disableLocal'))
  press(box, t('side.disableHost'))
  press(box, t('menu.hostSettings'))
  press(box, t('menu.hostBrowser'))
  expect(did).toEqual([
    ['setDialog', 'confirm', t('confirm.disableLocal')],
    ['enableHost', 'box', false],
    ['settings', 'host', 'box'],
    ['openUrl', undefined, 'box'],
  ])
})

test("the chats layout: the project's menu starts with New chat, its Layout writes the copy's setting; a chat row's menu", () => {
  const did: unknown[][] = []
  const deps = new Proxy(
    { curHost: h.name, pinnedChat: () => false, prFor: () => undefined } as Record<string, unknown>,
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

// The workspace menu as the design draws it (overlays.html): open, rename, pin, move, archive, remove. A folder has no
// archive; an archived worktree restores and has no pin or groups; no other host, no host moves.
test("a workspace's menu: open in, rename, pin, move, archive, remove; by its mode and state", () => {
  const live = h.workspaces.find((x) => !x.archivedAt)!
  const menu = (w: typeof live) =>
    sidebarMenus(
      new Proxy({ curHost: h.name, prFor: () => undefined, editorItems: () => [] } as Record<string, unknown>, {
        get: (o, k: string) => (k in o ? o[k] : () => Promise.resolve()),
      }) as unknown as SidebarMenuDeps,
    ).wsMenu(h, w)
  const cases: [string, typeof live, (string | null)[]][] = [
    [
      'worktree',
      { ...live, mode: 'worktree', archivedAt: undefined },
      [
        t('menu.openWith'),
        t('menu.rename'),
        t('menu.pin'),
        t('ticket.attach'),
        t('menu.move'),
        t('cmd.archive'),
        null,
        t('side.removeWs'),
      ],
    ],
    [
      'folder',
      { ...live, mode: 'folder', archivedAt: undefined, ticket: { key: 'DD-42', tracker: 'jira' } },
      [
        t('menu.openWith'),
        t('menu.rename'),
        t('menu.pin'),
        t('ticket.replace'),
        t('ticket.detach'),
        t('menu.move'),
        null,
        t('side.removeWs'),
      ],
    ],
    [
      'archived',
      { ...live, mode: 'worktree', archivedAt: 1 },
      [t('menu.openWith'), t('menu.rename'), t('side.restore'), null, t('side.removeWs')],
    ],
  ]
  for (const [name, w, want] of cases) expect([name, menu(w).map((x) => x && x.label)]).toEqual([name, want])
  // the screen on: its row, for one that is not archived
  setLinks({ labs: ['browser'] })
  try {
    const has = (w: typeof live) => labels(menu(w)).includes(t('cmd.screen'))
    expect(cases.map(([, w]) => has(w))).toEqual([true, true, false])
  } finally {
    setLinks({ labs: [] })
  }
})

test("a terminal's menu names where it can go: the other groups and spaces, or a row of its own; a phone has one group", () => {
  const one = (p: string) => ({ panes: [p], active: p })
  const rows: SpaceRow[] = [
    { id: 's1', name: 'Site', tree: { dir: 'row', at: [0.5, 0.5], kids: [one('a'), one('b')] } },
    { id: 'c', name: '', tree: one('c'), loose: true },
  ]
  const calls: string[] = []
  const did = (k: string) => (pane: string, to?: unknown) => void calls.push([k, pane, to].filter(Boolean).join(' '))
  const a = {
    split: did('split'),
    join: did('join'),
    move: did('move'),
    place: did('place'),
    apart: did('apart'),
    zoom: did('zoom'),
    send: async (p: string, w: { id: string }) => did('send')(p, w.id),
  }
  const menu = (pane: string, phone = false) =>
    termMenu(
      {
        rows,
        phone,
        nameOf: (p) => p,
        rowName: (r) => r.name || r.id,
        hostsOf: () => ['box'],
        ended: () => false,
        zoomed: false,
        placesOf: () => [{ w: h.workspaces[0]!, project: 'site' }],
      },
      { ...a, restart: async () => {}, close: did('close'), setRenaming: did('rename') },
      pane,
    )
  const to = (pane: string, phone?: boolean) => menu(pane, phone).find((x) => x?.label === t('pane.moveTo'))!.sub!
  expect([labels(to('a')), labels(to('a', true)), labels(to('c'))]).toEqual([
    ['b', 'c', null, t('space.apart')],
    ['c', null, t('space.apart')],
    ['Site'],
  ])
  for (const l of ['b', 'c', t('space.apart')]) press(to('a'), l)
  menu('a').find((x) => x?.label === t('space.toWs'))!.sub![0]!.act!()
  expect(calls).toEqual(['move a b', 'join a c', 'apart a', `send a ${h.workspaces[0]!.id}`])
})
