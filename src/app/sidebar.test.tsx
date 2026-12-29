/** @jsxImportSource react */
// The sidebar's projects (sidebar v2): no board row (a board button in the head, its count in the accent), a quiet
// project folded, only the trust state that waits on the human, the archive in one section after every project.
import { afterEach, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { inText } from '../client/automation-when.ts'
import type { AutoRow } from '../client/automations.ts'
import { chatRows, groupLayout, groups, groupWss, quiet, type Group } from '../client/sidebar.ts'
import type { HostState } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import type { Project, Session, Workspace } from '../protocol.ts'
import { workspaceActs, type WorkspaceDeps } from './acts/workspace.ts'
import { prefs, setPrefs } from './prefs.ts'
import { Sidebar, type SideActions } from './side.tsx'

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
      bots: null,
      foremen: null,
      accounts: { on: false, open() {} },
      factory: { on: false, open() {} },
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

test('a busy project is open, a quiet one folded; the human folds or opens either; the trust shield only while the file waits', () => {
  let html = render()
  expect(html).toContain('host-sw') // the palette opens the hosts and the host card at it
  // the trust shield shows only while the project file waits for approval (lib yellow, web green)
  expect(block(html, 'lib')).toContain('trust warn')
  expect(block(html, 'web')).not.toContain('trust')
  expect(block(html, 'web')).toContain('Brin prototype')
  expect(block(html, 'lib')).not.toContain('>main</span>')
  setPrefs({ projOpen: { [groups([h])[0]!.key]: false, [groups([h])[1]!.key]: true } })
  html = render()
  expect(block(html, 'web')).not.toContain('Brin prototype')
  expect(block(html, 'lib')).toContain('>main</span>')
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

test('a project of the chats layout lists its chats, of its folder and its worktrees; the workspaces layout does not', () => {
  const html = render(hc, chatActs)
  const n = block(html, 'notes'),
    d = block(html, 'dd'),
    a = block(html, 'app')
  expect(n).toContain('Vacation plan')
  expect(d).toContain('Plan review')
  expect(d).toContain('Brin prototype')
  expect(a).not.toContain('App fix')
})

test("New chat: a git project opens its New workspace screen; outside git the folder workspace's composer at once", async () => {
  const did: unknown[][] = []
  const deps = new Proxy(
    {
      setDialog: (o: unknown) => did.push(['overlay', o]),
      setCompose: (v: unknown) => did.push(['compose', v]),
      setWsSel: (k: unknown) => did.push(['wsSel', k]),
      setProjSel: (k: unknown) => did.push(['projSel', k]),
      call: async (...a: unknown[]) => (did.push(['call', ...a]), a[1] === 'workspace.list' ? [] : fNotes),
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : () => {}) },
  ) as unknown as WorkspaceDeps
  const { newChatIn } = workspaceActs(deps)
  void newChatIn('local', dd)
  expect(did.filter((x) => typeof x[1] !== 'function')).toEqual([['projSel', `local/${dd.id}`]])
  did.length = 0
  await newChatIn('local', notes)
  expect(did.filter((x) => typeof x[1] !== 'function')).toEqual([
    // pickWs's leaving a board aside
    ['call', 'local', 'workspace.list', { project: notes.id }],
    ['call', 'local', 'workspace.create', { project: notes.id, mode: 'folder' }],
    ['wsSel', 'local/f-notes'],
    ['projSel', null],
    ['compose', true],
  ])
})

test('the rail keeps one Automations row, whatever their number: how many need the human, else the next run', () => {
  const at = Date.now() + 34 * 60_000
  const row = (...rows: Pick<AutoRow, 'state' | 'next'>[]) =>
    render(h, { automations: { rows: rows as AutoRow[], on: false, open() {} } })
      .split('class="nav-it')
      .filter((b) => b.includes(`>${t('auto.title')}</span>`))
  const quiet = row({ state: 'ok', next: at + 60_000 }, { state: 'ok', next: at }),
    needs = row({ state: 'error', next: at }, { state: 'hold' }, { state: 'ok', next: at })
  expect([quiet.length, needs.length]).toEqual([1, 1])
  expect(quiet[0]).toContain(inText(at))
  expect(needs[0]).toContain('<span class="badge-need">2</span>')
})

test('DD-165: what the factory asks the human shows on its foreman’s row, first of the bots; the host too when there are two', () => {
  const row = (needs: number, hosts = ['local']) =>
    render(h, { foremen: { rows: hosts.map((host) => ({ host, projects: [], needs, own: needs })), on: null } })
      .split('class="nav-it')
      .find((b) => b.includes(`>${t('foreman.name')}</span>`))!
  expect(row(2)).toContain('<span class="badge-need">2</span>')
  expect(row(0)).not.toContain('badge')
  expect([row(2), row(2, ['local', 'server-1'])].map((b) => b.includes('>local<'))).toEqual([false, true])
})
