import { expect, test } from 'bun:test'

import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import type { Project, Session, Workspace } from '../protocol.ts'
import { createMockClient } from './mock.ts'
import {
  addToHost,
  currentHost,
  everywhere,
  groups,
  groupWss,
  landing,
  liveKey,
  membersOn,
  needsYou,
  place,
  placeOf,
  prune,
  quiet,
  rekey,
  type Shelf,
  urgentChat,
} from './sidebar.ts'
import type { HostState } from './types.ts'

const proj = (id: string, path: string, o: Partial<Project> = {}): Project => ({
  id: asProjectId(id),
  path,
  name: path.split('/').pop()!,
  git: true,
  createdAt: 0,
  trustMode: 'ask',
  trustColor: 'grey',
  origin: null,
  approvedOrigin: null,
  ...o,
})
const ws = (id: string, p: Project, archivedAt?: number): Workspace => ({
  id: asWorkspaceId(id),
  projectId: p.id,
  name: id,
  repoPath: p.path,
  dir: `${p.path}/${id}`,
  mode: 'worktree',
  branch: id,
  baseBranch: null,
  ...(archivedAt && { archivedAt }),
})
const chat = (w: Workspace, status: Session['status']): Session => ({
  id: asSessionId(`s${w.id}${status}`),
  agent: 'claude',
  agentSessionId: 'x',
  status,
  permission: 'ask',
  title: '',
  lastSeq: 0,
  replySeq: 0,
  createdAt: 0,
  workspace: w,
})
const host = (
  name: string,
  projects: Project[],
  workspaces: Workspace[] = [],
  sessions: Session[] = [],
): HostState => ({ name, connected: true, projects, workspaces, sessions })
const view = (hosts: HostState[], only?: string) => groups(hosts, only).map((g) => [g.name, g.on.map((x) => x.h.name)])

test("the mock's demo on two hosts (scp and https origins) is one project with both hosts' workspaces", () => {
  const hosts = createMockClient().hosts()
  const demo = groups(hosts).find((g) => g.name === 'demo')!
  expect(demo.on.map((x) => x.h.name)).toEqual(['local', 'server-1'])
  expect(groupWss(demo).map((x) => `${x.h.name}/${x.w.id}`)).toContain('server-1/d201')
  expect(view(hosts)).toEqual([
    ['demo', ['local', 'server-1']],
    ['notes', ['local']],
    ['legacy', ['local']],
    ['app', ['server-1']],
  ])
})

test('grouping: by origin, not name; repos without an origin and folders stay per host', () => {
  const a = host('local', [
    proj('1', '/a/web', { origin: 'git@github.com:me/web.git' }),
    proj('2', '/a/api', { origin: 'git@github.com:me/api.git' }),
    proj('3', '/a/notes', { git: false }),
    proj('4', '/a/scratch'),
  ])
  const b = host('box', [
    proj('1', '/b/web', { origin: 'https://github.com/me/web' }),
    proj('2', '/b/api', { origin: 'git@github.com:someone/api.git' }), // same name, another repo
    proj('3', '/a/notes', { git: false }), // a folder, even at the same path
    proj('4', '/b/scratch'),
  ])
  expect(view([a, b])).toEqual([
    ['web', ['local', 'box']],
    ['api', ['local']],
    ['notes', ['local']],
    ['scratch', ['local']],
    ['api', ['box']],
    ['notes', ['box']],
    ['scratch', ['box']],
  ])
})

test('one host: only its projects', () => {
  const p = proj('1', '/a/web', { origin: 'git@github.com:me/web.git' })
  const a = host('local', [p], [ws('w1', p)])
  const q = proj('2', '/b/web', { origin: 'https://github.com/me/web' })
  const b = host('box', [q, proj('3', '/b/api', { origin: 'x:api' })], [ws('b1', q)])
  expect(view([a, b], 'box')).toEqual([
    ['web', ['box']],
    ['api', ['box']],
  ])
  expect(groupWss(groups([a, b], 'box')[0]!).map((x) => x.w.id)).toEqual([asWorkspaceId('b1')])
  expect(view([a, b], 'local')).toEqual([['web', ['local']]])
})

test("needs you: asking, then failed chats, never unread ones, across hosts; the filter keeps one host's", () => {
  const p = proj('1', '/a/web'),
    q = proj('1', '/b/api')
  const [w1, w2] = [ws('w1', p), ws('w2', p, 1)],
    v = ws('v1', q)
  const a = host(
    'local',
    [p],
    [w1, w2],
    [chat(w1, 'idle'), chat(w1, 'error'), chat(w1, 'working'), chat(w2, 'needs-approval')],
  )
  const b = host('box', [q], [v], [chat(v, 'idle'), chat(v, 'needs-approval'), chat(v, 'error')])
  const unread = (_: string, s: Session) =>
    s.status === 'idle'
      ? 'unread'
      : s.status === 'needs-approval'
        ? 'input'
        : s.status === 'error'
          ? 'error'
          : undefined
  const view = (only?: string) => needsYou([a, b], only, unread).map((x) => `${x.m} ${x.h.name}/${x.p.name}/${x.w.id}`)
  expect(view()).toEqual(['input box/api/v1', 'error local/web/w1', 'error box/api/v1']) // w2: archived
  expect(view('local')).toEqual(['error local/web/w1'])
  const boxLater = (h: string) => (h === 'box' ? 2 : 1)
  expect(
    needsYou([a, b], null, unread, boxLater)
      .filter((x) => x.m === 'error')
      .map((x) => x.h.name),
  ).toEqual(['box', 'local'])
})

test("hover card's chat: the most urgent, else the latest", () => {
  const p = proj('1', '/a/web'),
    w = ws('w1', p)
  const m = (_: string, s: Session) =>
    s.status === 'needs-approval' ? 'input' : s.status === 'error' ? 'error' : undefined
  const [idle, err, ask] = [chat(w, 'idle'), chat(w, 'error'), chat(w, 'needs-approval')]
  expect(urgentChat('h', [idle, err, ask], m)).toBe(ask)
  expect(
    urgentChat('h', [idle, { ...idle, id: asSessionId('later') }], m, (_, s) => (s.id === 'later' ? 2 : 1))!.id,
  ).toBe(asSessionId('later'))
  expect(urgentChat('h', [], m)).toBeUndefined()
})

test("Add to host clones the project's origin on that host; a folder has nothing to clone", async () => {
  const client = createMockClient()
  const calls: unknown[] = []
  const call: typeof client.call = (h, m, p) => (calls.push([h, m, p]), client.call(h, m, p))
  const app = groups(client.hosts()).find((g) => g.name === 'app')!
  await addToHost(call, app, 'local')
  expect(calls).toEqual([['local', 'project.clone', { url: 'git@github.com:me/app.git', path: '~/code/app' }]])
  expect(
    groups(client.hosts())
      .find((g) => g.name === 'app')!
      .on.map((x) => x.h.name),
  ).toEqual(['local', 'server-1'])
  expect(
    addToHost(
      call,
      groups(client.hosts()).find((g) => g.name === 'notes')!,
      'server-1',
    ),
  ).toBeNull()
})

test("a group's workspaces keep host and creation order, whatever chat was active last (⌘1…9 stay put)", () => {
  const p = proj('1', '/a/web', { origin: 'git@github.com:me/web.git' })
  const [w1, w2] = [ws('w1', p), ws('w2', p)]
  const late = { ...chat(w2!, 'idle'), createdAt: Date.now() } // w2's chat is the most recent
  const q = proj('2', '/b/web', { origin: 'https://github.com/me/web' })
  const b = host('box', [q], [ws('b1', q)], [{ ...chat(ws('b1', q), 'idle'), createdAt: Date.now() + 1 }])
  expect(
    groupWss(groups([host('local', [p], [w1!, w2!], [chat(w1!, 'idle'), late]), b])[0]!).map((x) => x.w.id),
  ).toEqual([asWorkspaceId('w1'), asWorkspaceId('w2'), asWorkspaceId('b1')])
})

test('groups and pins: one place per workspace; a drop moves it, a move to another host keeps it; counts per host', () => {
  const g = (id: string, members: string[]) => ({ id, name: id, color: 1, members }),
    chats = { chatOrder: { 'local/w1': ['local/c'] }, chatPins: ['local/c'] }
  let s: Shelf = { groups: [g('a', ['local/w1']), g('b', [])], pins: [], ...chats }
  expect(placeOf(s, 'local/w1')).toBe('a')
  s = place(s, 'local/w1', 'pin')
  expect([placeOf(s, 'local/w1'), s.groups[0]!.members]).toEqual(['pin', []])
  s = place(s, 'local/w1', 'b')
  expect([s.pins, s.groups[1]!.members]).toEqual([[], ['local/w1']])
  s = rekey(s, 'local/w1', 'box/w9')
  expect(placeOf(s, 'box/w9')).toBe('b')
  expect(placeOf(place(s, 'box/w9', null), 'box/w9')).toBeNull()
  expect([s.chatOrder, s.chatPins]).toEqual([chats.chatOrder, chats.chatPins]) // chat tabs ride along
  const p = proj('1', '/a/web')
  const hosts = [
    host('local', [p], [ws('w1', p), ws('w2', p, 1)]),
    host('box', [p], [ws('w9', p)]),
    { ...host('off', [p]), connected: false },
  ]
  const live = liveKey(hosts)
  expect(['local/w1', 'local/w2', 'local/gone', 'box/w9', 'off/x', 'nohost/w1'].filter(live)).toEqual([
    'local/w1',
    'box/w9',
    'off/x',
  ])
  expect(membersOn(g('c', ['local/w1', 'local/w2', 'box/w9', 'off/x']), 'local', live)).toEqual({
    here: ['local/w1'],
    elsewhere: 2,
  })
  // removed from a connected host: dropped; archived, offline or unknown host: kept
  const shelf = {
    groups: [g('c', ['local/w1', 'local/gone', 'off/x'])],
    pins: ['local/w2', 'box/gone', 'nohost/w1'],
    ...chats,
  }
  expect(prune(shelf, hosts)).toEqual({
    groups: [g('c', ['local/w1', 'off/x'])],
    pins: ['local/w2', 'nohost/w1'],
    ...chats,
  })
  expect(prune({ groups: [g('c', ['local/w1'])], pins: ['off/x'], ...chats }, hosts)).toBeNull()
})

test("current host: the open workspace's (a restored remote chat after an upgrade without the pref), else the pref's, else local", () => {
  const hosts = [host('local', []), host('box', [])]
  expect(currentHost(hosts, 'box', undefined)?.name).toBe('box')
  expect(currentHost(hosts, 'box', 'local')?.name).toBe('box')
  expect(currentHost(hosts, undefined, 'box')?.name).toBe('box')
  expect(currentHost(hosts, undefined, 'gone')?.name).toBe('local')
})

test('switching to a host: its first waiting chat (asking first), else its last workspace, else its first live one', () => {
  const p = proj('1', '/b/web')
  const [b1, b2, b3] = [ws('b1', p), ws('b2', p), ws('b3', p, 1)]
  const m = (_: string, s: Session) =>
    s.status === 'needs-approval' ? 'input' : s.status === 'error' ? 'error' : undefined
  const quiet = host('box', [p], [b1, b2, b3])
  expect(landing(quiet, 'b2', m)).toEqual({ ws: asWorkspaceId('b2') })
  expect(landing(quiet, 'b3', m)).toEqual({ ws: asWorkspaceId('b1') }) // archived since
  expect(landing(quiet, undefined, m)).toEqual({ ws: asWorkspaceId('b1') })
  expect(landing(host('box', [p]), 'b1', m)).toEqual({ ws: undefined })
  const asks = chat(b2, 'needs-approval')
  expect(landing(host('box', [p], [b1, b2], [chat(b1, 'error'), asks]), 'b1', m)).toEqual({
    ws: asWorkspaceId('b2'),
    chat: asks,
  })
})

test('Add to host offers only hosts the project is not on, whichever host the sidebar shows', () => {
  const hosts = createMockClient().hosts()
  const demo = groups(hosts, 'local').find((g) => g.name === 'demo')!
  expect(demo.on.map((x) => x.h.name)).toEqual(['local'])
  expect(everywhere(hosts, demo).on.map((x) => x.h.name)).toEqual(['local', 'server-1'])
})

test("a host's folder workspace (its main) leads the group's rows, made before or after the worktrees", () => {
  const p = proj('1', '/a/web')
  const main = { ...ws('m', p), mode: 'folder' as const }
  const g = groups([host('local', [p], [ws('w1', p), main, ws('w2', p)])])[0]!
  expect(groupWss(g).map((x) => x.w.id)).toEqual([asWorkspaceId('m'), asWorkspaceId('w1'), asWorkspaceId('w2')])
})

test('quiet: only folder workspaces with no marked chat (archived ones aside); a worktree or a mark wakes it', () => {
  const p = proj('1', '/a/web')
  const main = { ...ws('m', p), mode: 'folder' as const },
    old = ws('w0', p, 1),
    wt = ws('w1', p)
  const q = (wss: Workspace[], ss: Session[] = []) => quiet(groups([host('local', [p], wss, ss)])[0]!, mark)
  const mark = (_: string, s: Session) => (s.status === 'error' ? ('error' as const) : undefined)
  expect(q([])).toBe(true)
  expect(q([main, old], [chat(main, 'idle')])).toBe(true)
  expect(q([main], [chat(main, 'error')])).toBe(false)
  expect(q([main, wt])).toBe(false)
})
