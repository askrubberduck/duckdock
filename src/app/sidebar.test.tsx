/** @jsxImportSource react */
// The sidebar's projects (sidebar v2): no board row (a board button in the head, its count in the accent), a quiet
// project folded, only the trust state that waits on the human, the archive in one section after every project.
import { afterEach, expect, test } from 'bun:test'

import { renderToStaticMarkup } from 'react-dom/server'

import { groups, groupWss, quiet, type Group } from '../client/sidebar.ts'
import type { HostState } from '../client/types.ts'
import { t, tn } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import type { Project, Workspace } from '../protocol.ts'
import { workspaceActs, type WorkspaceDeps } from './acts/workspace.ts'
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
const acts = (opened: string[]) =>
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
    } as Record<string, unknown>,
    { get: (o, k: string) => (k in o ? o[k] : () => {}) },
  ) as unknown as SideActions

const render = () =>
  renderToStaticMarkup(
    <Sidebar
      behind={false}
      curH={h}
      curHost="local"
      otherN={0}
      needs={[]}
      others={[]}
      connecting={false}
      pinned={[]}
      ugs={[]}
      isLive={() => true}
      side={groups([h])}
      wsKey={null}
      projSel={null}
      flash={null}
      renaming={null}
      card={null}
      a={acts([])}
    />,
  )
// A project's block: from its data-key to the next project's.
const block = (html: string, name: string) => html.split('class="project').find((b) => b.includes(`>${name}</span>`))!

test('no board row: a board button in the head, its count for the human in the accent, else shown on hover', () => {
  const html = render()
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
  expect(block(html, 'web')).not.toContain('class="count"') // folded: the chevron alone says rows wait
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
