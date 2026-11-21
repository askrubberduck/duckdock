/** @jsxImportSource react */
// The sidebar's projects (sidebar v2): no board row (a board button in the head, its count in the accent), a quiet
// project folded, only the trust state that waits on the human, the archive in one section after every project.
import { afterEach, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { chatRows, groupLayout, groups, groupWss, quiet, type Group } from '../client/sidebar.ts'
import { state } from '../client/store.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import type { Project, Session, Workspace } from '../protocol.ts'
import { workspaceActs, type WorkspaceDeps } from './acts/workspace.ts'
import { setLinks } from './models.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { Sidebar, type SideActions } from './side.tsx'
import { asRemote } from './tauri.ts'

afterEach(() => setPrefs({ projOpen: undefined, archOpen: undefined }))

const proj = (id: string, o: Partial<Project> = {}): Project => ({
  id: asProjectId(id),
  path: `/c/${id}`,
  name: id,
  git: true,
  createdAt: 0,
  trustMode: 'ask',
  trustColor: 'grey',
  origin: null,
  approvedOrigin: null,
  layout: 'workspaces',
  ...o,
})
const ws = (id: string, p: Project, o: Partial<Workspace> = {}): Workspace => ({
  id: asWorkspaceId(id),
  projectId: p.id,
  name: id,
  repoPath: p.path,
  dir: `${p.path}/${id}`,
  mode: 'worktree',
  branch: id,
  baseBranch: null,
  ...o,
})

const web = proj('web', { boardYou: 2, trustColor: 'green' }),
  lib = proj('lib', { trustColor: 'yellow' }),
  doc = proj('doc')
const h: HostState = {
  name: 'local',
  connected: true,
  projects: [web, lib, doc],
  workspaces: [
    ws('main-web', web, { mode: 'folder', branch: 'main', label: 'web' }),
    ws('brin', web, { label: 'Brin prototype' }),
    ws('old-web', web, { label: 'hub flock', archivedAt: 1 }),
    ws('main-lib', lib, { mode: 'folder', branch: 'main', label: 'lib' }),
    ws('old-lib', lib, { label: 'esm build', archivedAt: 1 }),
  ],
  sessions: [],
}

// Every action a no-op but the ones the projects read.
const acts = (opened: string[], more: Record<string, unknown> = {}) =>
  new Proxy(
    {
      projWss: (g: Group) => groupWss(g).filter((x) => !x.w.archivedAt),
      projOpen: (g: Group) => prefs().projOpen?.[g.key] ?? !quiet(g, 'local'),
      addable: () => [],
      menuOn: () => ({}),
      dots: () => null,
      board: { on: null, open: (host: string, p: string) => opened.push(`${host}/${p}`) },
      work: { n: 0, on: false, open() {} },
      report: { on: false, open() {} },
      factory: { on: false, fv: 'floor', n: { needs: 0 }, open() {} },
      ...more,
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : () => {}) },
  ) as unknown as SideActions

const render = (x = h, more?: Record<string, unknown>, at: { chatKey?: string; draft?: string } = {}) =>
  renderToStaticMarkup(
    <Sidebar
      {...at}
      behind={false}
      curH={x}
      curHost="local"
      otherN={0}
      needs={[]}
      others={[]}
      connecting={false}
      pinned={[]}
      ugs={[]}
      isLive={() => true}
      side={groups([x])}
      wsKey={null}
      projSel={null}
      flash={null}
      renaming={null}
      card={null}
      a={acts([], more)}
    />,
  )
// A project's block: from its data-key to the next project's.
const block = (html: string, name: string) => html.split('class="project').find((b) => b.includes(`>${name}</span>`))!

test('no board row: a board button in the head, its count for the human in the accent, else shown on hover', () => {
  expect(render()).not.toContain('board-ic') // the Labs' board off: no button
  setLinks({ labs: ['board'] })
  const html = render()
  setLinks({ labs: [] })
  expect(html).not.toContain('board-row')
  expect(block(html, 'web')).toContain('class="x board-ic hot"')
  expect(block(html, 'web')).toContain(`aria-label="${t('board.title')} · ${tn('side.boardYou', 2)}"`)
  expect(block(html, 'lib')).toContain('class="x board-ic reveal"')
})

test('a quiet project (an idle main only) is folded; a busy one open; the human folds or opens either', () => {
  let html = render()
  expect(block(html, 'web')).toContain('aria-expanded="true"')
  expect(block(html, 'web')).toContain('Brin prototype')
  expect(block(html, 'lib')).toContain('aria-expanded="false"')
  expect(block(html, 'lib')).not.toContain('class="row ws')
  setPrefs({ projOpen: { [groups([h])[0]!.key]: false, [groups([h])[1]!.key]: true } })
  html = render()
  expect(block(html, 'web')).not.toContain('Brin prototype')
  expect(block(html, 'web')).toContain('<span class="count">2</span>') // folded: how many rows wait, as in the TUI
  expect(block(html, 'lib')).toContain('>main</span>')
})

test('a project with no workspaces folds as the rest; open, it says so', () => {
  expect(block(render(), 'doc')).toContain('aria-expanded="false"')
  setPrefs({ projOpen: { [groups([h])[2]!.key]: true } })
  expect(block(render(), 'doc')).toContain(t('side.noWs'))
})

test('the trust shield shows only while the project file waits for approval', () => {
  const html = render()
  expect(block(html, 'lib')).toContain('class="x trust warn"')
  expect(block(html, 'web')).not.toContain('trust')
})

test('the archive: one folded section after every project, its rows with their project', () => {
  let html = render()
  expect(block(html, 'web')).not.toContain('hub flock')
  const arch = () => html.slice(html.indexOf('project archived'))
  expect(arch()).toContain(t('side.archived', { n: 2 }))
  expect(arch()).not.toContain('hub flock')
  setPrefs({ archOpen: true })
  html = render()
  expect(arch()).toContain('hub flock')
  expect(arch()).toContain('<span class="arch-p">web</span>')
  expect(arch()).toContain('esm build')
  expect(arch()).toContain('<span class="arch-p">lib</span>')
})

test('New workspace opens its dialog; a paired device, which has none, creates one at once', () => {
  const did: unknown[][] = []
  const deps = new Proxy(
    {
      setOverlay: (o: unknown) => did.push(['overlay', o]),
      call: (...a: unknown[]) => (did.push(['call', ...a]), new Promise(() => {})),
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : () => {}) },
  ) as unknown as WorkspaceDeps
  const { newWsIn } = workspaceActs(deps)
  void newWsIn('local', web)
  expect(did).toEqual([['overlay', { k: 'workspace', host: 'local', project: web }]])
  did.length = 0
  asRemote(true)
  try {
    void newWsIn('local', web)
  } finally {
    asRemote(false)
  }
  expect(did).toEqual([['call', 'local', 'workspace.create', { project: web.id, mode: 'worktree' }]])
})

// The chats layout (Project.layout): a project's rows are its chats, its workspace a branch label (none in its folder).
const chat = (id: string, w: Workspace, o: Partial<Session> = {}): Session => ({
  id: asSessionId(id),
  agent: 'claude',
  kind: 'chat',
  agentSessionId: null,
  status: 'idle',
  permission: 'ask',
  workspace: w,
  title: id,
  lastSeq: 0,
  createdAt: 1,
  replySeq: 0,
  ...o,
})
const notes = proj('notes', { git: false, layout: 'chats' }),
  dd = proj('dd', { layout: 'chats' }),
  app = proj('app')
const fNotes = ws('f-notes', notes, { mode: 'folder', branch: null }),
  fDd = ws('f-dd', dd, { mode: 'folder', branch: 'main' }),
  brin = ws('brin', dd, { branch: 'dd/brin' }),
  mainApp = ws('main-app', app, { mode: 'folder', branch: 'main', label: 'app' })
const hc: HostState = {
  name: 'local',
  connected: true,
  projects: [notes, dd, app],
  workspaces: [fNotes, fDd, brin, ws('bare', dd, { label: 'no chats' }), mainApp],
  sessions: [
    chat('Vacation plan', fNotes, { status: 'working', activeAt: 5 }),
    chat('Plan review', fDd, { activeAt: 9 }),
    chat('Brin prototype', brin, { activeAt: 3 }),
    chat('App fix', mainApp, { activeAt: 7 }),
  ],
}
const chatActs = {
  chatsOf: (g: Group) => groupLayout(g, 'local') === 'chats',
  projChats: (g: Group) => chatRows(g),
  pinnedChat: () => false,
  projOpen: () => true,
}

test('a project of the chats layout lists its chats, a worktree one with its branch; the workspaces layout its workspaces', () => {
  const html = render(hc, chatActs)
  const n = block(html, 'notes'),
    d = block(html, 'dd'),
    a = block(html, 'app')
  expect(n).toContain('class="row ws side-chat')
  expect(n).toContain('Vacation plan')
  expect(n).not.toContain('class="branch"') // its folder: no label
  expect(d.indexOf('Plan review')).toBeLessThan(d.indexOf('Brin prototype')) // the latest active first
  expect(d).toContain('<span class="branch">dd/brin</span>')
  expect(d).not.toContain('<span class="branch">main</span>')
  expect(d).not.toContain('no chats') // a workspace without chats has no row
  expect(a).not.toContain('row ws side-chat')
  expect(a).toContain('class="row ws')
  expect(a).not.toContain('App fix')
})

test('a factory chat carries ⚙ after its branch, named by its kind, in both layouts; the human’s chat none', () => {
  const html = render(
    {
      ...hc,
      sessions: hc.sessions.map((x) =>
        x.title === 'Brin prototype'
          ? { ...x, kind: 'builder' }
          : x.title === 'App fix'
            ? { ...x, kind: 'reviewer' }
            : x,
      ),
    },
    chatActs,
  )
  const gear = (k: 'builder' | 'reviewer') => {
    const tip = t('side.factoryChat', { kind: t(`history.kind.${k}`) })
    return `<span class="factory-mark" title="${tip}" aria-label="${tip}">⚙</span>`
  }
  const d = block(html, 'dd')
  expect(d).toContain(`<span class="branch">dd/brin</span>${gear('builder')}`)
  expect(d.match(/factory-mark/g)).toHaveLength(1) // Plan review: the human's
  expect(block(html, 'app')).toContain(gear('reviewer'))
  expect(block(render(hc, chatActs), 'app')).not.toContain('factory-mark')
})

test('a chats-layout project without chats says so and offers a new chat', () => {
  const empty = { ...hc, sessions: hc.sessions.filter((x) => x.workspace.projectId !== dd.id) }
  expect(block(render(empty, chatActs), 'dd')).toContain(t('side.noChats'))
})

test('a folded project counts its rows; an empty one shows no count', () => {
  const empty = { ...hc, sessions: hc.sessions.filter((x) => x.workspace.projectId !== dd.id) }
  const folded = { ...chatActs, projOpen: () => false }
  expect(block(render(hc, folded), 'dd')).toContain('<span class="count">2</span>')
  expect(block(render(empty, folded), 'dd')).not.toContain('class="count"')
})

test("a chats-layout project's history is its last row, with or without chats; none without a folder workspace", () => {
  const hist = `class="proj-hist"`
  const html = render(hc, chatActs),
    d = block(html, 'dd')
  expect(d.indexOf(hist)).toBeGreaterThan(d.indexOf('Brin prototype'))
  expect(d).toContain(t('history.title'))
  expect(block(html, 'app')).not.toContain(hist) // the workspaces layout: in the tab row
  const empty = { ...hc, sessions: hc.sessions.filter((x) => x.workspace.projectId !== dd.id) }
  expect(block(render(empty, chatActs), 'dd')).toContain(hist)
  const noFolder = { ...hc, workspaces: hc.workspaces.filter((w) => w.id !== fDd.id) }
  expect(block(render(noFolder, chatActs), 'dd')).not.toContain(hist)
})

test("a new chat being written (no chat yet) is its project's first row, selected; the open chat is not", () => {
  const html = render(hc, chatActs, { draft: 'local/f-notes' }),
    n = block(html, 'notes'),
    row = `<div class="row ws side-chat sel">`
  expect(n.indexOf(row)).toBeGreaterThan(-1)
  expect(n.indexOf(row)).toBeLessThan(n.indexOf('Vacation plan'))
  expect(n).toContain(`<span class="name">${t('cmd.newChat')}</span>`)
  expect(n.match(/ sel"/g)).toHaveLength(1)
  expect(block(html, 'dd')).not.toContain(row)
  const empty = { ...hc, sessions: hc.sessions.filter((x) => x.workspace.projectId !== notes.id) }
  const e = block(render(empty, chatActs, { draft: 'local/f-notes' }), 'notes')
  expect(e).toContain(row)
  expect(e).not.toContain(t('side.noChats'))
})

test("New chat: a git project asks where (its dialog); outside git it opens the folder workspace's composer at once", async () => {
  const did: unknown[][] = []
  const deps = new Proxy(
    {
      setOverlay: (o: unknown) => did.push(['overlay', o]),
      setCompose: (v: unknown) => did.push(['compose', v]),
      setWsSel: (k: unknown) => did.push(['wsSel', k]),
      lastChat: { current: new Map() },
      call: async (...a: unknown[]) => (did.push(['call', ...a]), a[1] === 'workspace.list' ? [] : fNotes),
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : () => {}) },
  ) as unknown as WorkspaceDeps
  const { newChatIn } = workspaceActs(deps)
  void newChatIn('local', dd)
  expect(did).toEqual([['overlay', { k: 'chat', host: 'local', project: dd }]])
  did.length = 0
  await newChatIn('local', notes)
  expect(did.filter((x) => typeof x[1] !== 'function')).toEqual([
    // pickWs's leaving a board aside
    ['call', 'local', 'workspace.list', { project: notes.id }],
    ['call', 'local', 'workspace.create', { project: notes.id, mode: 'folder' }],
    ['wsSel', 'local/f-notes'],
    ['compose', true],
  ])
})

test('New chat outside git on a paired device: only a folder workspace that exists, never made there', () => {
  const did: unknown[][] = []
  const deps = new Proxy(
    {
      setCompose: (v: unknown) => did.push(['compose', v]),
      setWsSel: (k: unknown) => did.push(['wsSel', k]),
      lastChat: { current: new Map() },
      call: async (...a: unknown[]) => did.push(['call', ...a]),
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : () => {}) },
  ) as unknown as WorkspaceDeps
  const was = state.hosts
  asRemote(true)
  try {
    state.hosts = [hc]
    void workspaceActs(deps).newChatIn('local', notes)
    expect(did).toEqual([
      ['wsSel', 'local/f-notes'],
      ['compose', true],
    ])
    did.length = 0
    state.hosts = [{ ...hc, workspaces: hc.workspaces.filter((w) => w !== fNotes) }]
    void workspaceActs(deps).newChatIn('local', notes)
    expect(did).toEqual([])
  } finally {
    asRemote(false)
    state.hosts = was
  }
})

test('DD-165: the Factory row shows its Needs you count, the Factory screen open or closed', () => {
  setLinks({ labs: ['factory'] })
  const row = (on: boolean, needs: number) =>
    render(h, { factory: { on, fv: 'floor', n: { needs, gate: 3 }, open() {} } })
      .split('class="row work-row')
      .find((b) => b.includes(`<b>${t('factory.title')}</b>`))!
  expect([row(false, 2), row(true, 2)].map((b) => b.includes('<span class="badge solid">2</span>'))).toEqual([
    true,
    true,
  ])
  expect(row(true, 0)).not.toContain('badge')
  setLinks({ labs: [] })
})
