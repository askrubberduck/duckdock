import { expect, test } from 'bun:test'

import { backBy, type Project, type Session, type Until, type Workspace } from '../protocol.ts'
import { asSessionId, asWorkspaceId } from '../protocol/ids.ts'
import { attentionOf } from './attention.ts'
import { subchatsOf, tabbed } from './chat/children.ts'
import { hostState, project, session, workspace } from './factory/lane-fixture.ts'
import { createMockClient } from './mock.ts'
import {
  addToHost,
  archivedRows,
  chatRows,
  currentHost,
  everywhere,
  groups,
  groupWss,
  landing,
  liveKey,
  membersOn,
  chatsNeedYou,
  place,
  placeOf,
  prune,
  putAwayRows,
  rekey,
  type Shelf,
} from './sidebar.ts'
import type { HostState } from './types.ts'

const proj = project
const ws = (id: string, p: Project, archivedAt?: number) => workspace(id, p, archivedAt ? { archivedAt } : {})
const chat = (w: Workspace, status: Session['status']) =>
  session(`s${w.id}${status}`, w, { status, title: '', agentSessionId: 'x' })
const host = hostState
const view = (hosts: HostState[], only?: string) => groups(hosts, only).map((g) => [g.name, g.on.map((x) => x.h.name)])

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

test("two clones of one origin on one host: one group across hosts, two rows in that host's view", () => {
  const a = host('local', [
    proj('1', '/a/web', { origin: 'git@github.com:me/web.git' }),
    proj('2', '/b/web', { origin: 'https://github.com/me/web' }),
  ])
  const b = host('box', [proj('1', '/c/web', { origin: 'git@github.com:me/web.git' })])
  expect(view([a, b])).toEqual([['web', ['local', 'local', 'box']]])
  const side = groups([a, b], 'local')
  expect(side.map((g) => [g.key, g.on.map((x) => x.p.path)])).toEqual([
    ['o:github.com/me/web', ['/a/web']],
    ['f:local:/b/web', ['/b/web']],
  ])
  // the second clone's row still sees the copy on box, after an update replaced the host's projects too: Add to host
  // need not offer it
  const fresh = { ...a, projects: a.projects.map((p) => ({ ...p })) }
  expect(everywhere([fresh, b], side[1]!).on.map((x) => x.h.name)).toEqual(['local', 'local', 'box'])
  // the human drags the second clone above the first: the rows swap, each keeps its key (its fold, its rename)
  const dragged = host('local', [
    proj('1', '/a/web', { origin: 'git@github.com:me/web.git', rank: 1 }),
    proj('2', '/b/web', { origin: 'https://github.com/me/web', rank: 0 }),
  ])
  expect(groups([dragged, b], 'local').map((g) => [g.key, g.on.map((x) => x.p.path)])).toEqual([
    ['f:local:/b/web', ['/b/web']],
    ['o:github.com/me/web', ['/a/web']],
  ])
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
  const view = (only?: string) =>
    chatsNeedYou([a, b], only, unread).map((x) => `${x.m} ${x.h.name}/${x.p.name}/${x.w.id}`)
  expect(view()).toEqual(['input box/api/v1', 'error local/web/w1', 'error box/api/v1']) // w2: archived
  expect(view('local')).toEqual(['error local/web/w1'])
  const boxLater = (h: string) => (h === 'box' ? 2 : 1)
  expect(
    chatsNeedYou([a, b], null, unread, boxLater)
      .filter((x) => x.m === 'error')
      .map((x) => x.h.name),
  ).toEqual(['box', 'local'])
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
  await addToHost(call, app, 'local', '~/src/app2')
  expect(calls[1]).toEqual(['local', 'project.clone', { url: 'git@github.com:me/app.git', path: '~/src/app2' }])
  expect(
    addToHost(
      call,
      groups(client.hosts()).find((g) => g.name === 'notes')!,
      'server-1',
    ),
  ).toBeNull()
})

test("a group's workspaces: the dragged by rank, the main one, then host and creation order, whatever chat was active last (⌘1…9 stay put)", () => {
  const p = proj('1', '/a/web', { origin: 'git@github.com:me/web.git' })
  const [w1, w2] = [ws('w1', p), ws('w2', p)]
  const late = { ...chat(w2!, 'idle'), createdAt: Date.now() } // w2's chat is the most recent
  const q = proj('2', '/b/web', { origin: 'https://github.com/me/web' })
  const b = host('box', [q], [ws('b1', q)], [{ ...chat(ws('b1', q), 'idle'), createdAt: Date.now() + 1 }])
  expect(
    groupWss(groups([host('local', [p], [w1!, w2!], [chat(w1!, 'idle'), late]), b])[0]!).map((x) => x.w.id),
  ).toEqual([asWorkspaceId('w1'), asWorkspaceId('w2'), asWorkspaceId('b1')])
  // the dragged ones by rank first, then the host's folder workspace (its main), then by creation
  const main = { ...ws('m', p), mode: 'folder' as const }
  const rows = (...wss: Workspace[]) => groupWss(groups([host('local', [p], wss)])[0]!).map((x) => x.w.id)
  expect(rows(w1!, main, w2!)).toEqual(['m', 'w1', 'w2'].map(asWorkspaceId))
  expect(rows(w1!, main, { ...w2!, rank: 1 }, { ...ws('w3', p), rank: 0 })).toEqual(
    ['w3', 'w2', 'm', 'w1'].map(asWorkspaceId),
  )
})

test('groups and pins: one place per workspace; a drop moves it, a move to another host keeps it; counts per host', () => {
  const g = (id: string, members: string[]) => ({ id, name: id, color: 1, members }),
    chats = { chatOrder: { 'local/w1': ['local/c'] }, chatPins: ['local/c'], spaces: [] }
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

test('chats layout: a row for every chat of the live workspaces on every host, a checker only while open', () => {
  const o = { origin: 'git@github.com:me/web.git', layout: 'chats' as const }
  const p = proj('1', '/a/web', o),
    q = proj('2', '/b/web', o),
    other = proj('3', '/a/api', { layout: 'chats' })
  const main = { ...ws('m', p), mode: 'folder' as const },
    wt = ws('w1', p),
    old = ws('w0', p, 1),
    b1 = ws('b1', q),
    api = ws('x', other)
  const at = (s: Session, activeAt: number, o: Partial<Session> = {}) => ({ ...s, activeAt, ...o })
  const a = at(chat(main, 'idle'), 10),
    b = at(chat(wt, 'idle'), 30),
    gone = at(chat(old, 'idle'), 50),
    d = at(chat(b1, 'idle'), 20),
    r = at(chat(main, 'error'), 5, { reviewOf: a.id }),
    x = at(chat(api, 'idle'), 60)
  const g = groups([
    host('local', [p, other], [main, wt, old, api], [a, b, gone, r, x]),
    host('box', [q], [b1], [d]),
  ])[0]!
  const rows = (open?: string) =>
    chatRows(g, [], open)
      .map((x) => x.key)
      .toSorted()
  const live = [`local/${a.id}`, `local/${b.id}`, `box/${d.id}`]
  expect(rows()).toEqual(live.toSorted())
  expect(rows(`local/${r.id}`)).toEqual([...live, `local/${r.id}`].toSorted())
})

test("an archived chat leaves the chat rows and Needs you for Archived: after its project's archived workspaces, newest first", () => {
  const p = proj('1', '/a/web', { layout: 'chats' })
  const main = { ...ws('m', p), mode: 'folder' as const },
    old = ws('w0', p, 5)
  const live = chat(main, 'idle'),
    a1 = { ...chat(main, 'error'), archivedAt: 10 },
    a2 = { ...chat(main, 'working'), archivedAt: 20 },
    inOld = { ...chat(old, 'idle'), archivedAt: 30 } // goes with its archived workspace
  const g = groups([host('local', [p], [main, old], [live, a1, a2, inOld])])[0]!
  expect(chatRows(g).map((r) => r.s.id)).toEqual([live.id])
  expect(chatRows(g, [], `local/${a1.id}`).map((r) => r.s.id)).toEqual([live.id]) // open, it stays in Archived
  expect(chatsNeedYou(g.on.map((x) => x.h))).toEqual([])
  expect(archivedRows([g]).map((r) => [r.w.id, r.s?.id, r.at])).toEqual([
    [main.id, a2.id, 20],
    [main.id, a1.id, 10],
    [old.id, undefined, 5],
  ])
  // the chats layout: its archived chats go to its history, its archived workspaces stay
  expect(archivedRows([g], () => true).map((r) => [r.w.id, r.s?.id])).toEqual([[old.id, undefined]])
})

test('a chat put away leaves the rows and its workspace for the shelf, asking or not; one back at its term is in Needs you', () => {
  const p = proj('1', '/a/web')
  const [w1, w2] = [ws('w1', p), ws('w2', p)]
  const away = (until?: Until) => ({ away: { at: 1, seq: 0, ...(until && { until }) } })
  const late = { ...chat(w1, 'needs-approval'), ...away(50) },
    soon = { ...chat(w1, 'idle'), ...away(20) },
    event = { ...chat(w1, 'working'), ...away('turn') },
    done = { ...chat(w2, 'released'), ...away() },
    back = { ...chat(w2, 'idle'), back: 5 }
  const h = host('local', [p], [w1, w2], [late, soon, event, done, back])
  const g = groups([h])[0]!
  expect(groupWss(g).map((x) => x.w.id)).toEqual([w2.id]) // it has a chat left
  expect(chatRows(g, [], `local/${done.id}`).map((x) => x.s.id)).toEqual([back.id])
  expect(chatsNeedYou([h]).map((x) => [x.m, x.s.id])).toEqual([['back', back.id]])
  const { later, done: over } = putAwayRows(h)
  expect([later, over].map((xs) => xs.map((x) => x.s.id))).toEqual([[soon.id, late.id, event.id], [done.id]])
  // chats layout: a subchat goes with its parent unless it asks; a chat that asked before is off the waiting list
  const c = proj('2', '/a/api', { layout: 'chats', subchats: true }),
    w = ws('w3', c),
    kid = { ...chat(w, 'idle'), parent: 'top' as never },
    asks = { ...chat(w, 'needs-approval'), parent: 'top' as never }
  const top = { ...chat(w, 'released'), id: 'top' as never, ...away('turn') }
  expect(chatRows(groups([host('box', [c], [w], [top, kid, asks])])[0]!).map((x) => x.s.id)).toEqual([asks.id])
  expect([backBy(top, 1), attentionOf(late)]).toEqual(['term', undefined]) // released, its turn is over
})

// DD-227: a subchat has no tab and no row of its own; a project with subchats on lists each live one under its parent.
test('subchats: no tab, a row under the parent only with the project setting on', () => {
  const main = (p: Project) => ({ ...ws('m', p), mode: 'folder' as const })
  const rowsOf = (o: Partial<Project>) => {
    const p = proj('1', '/a/web', { layout: 'chats', ...o }),
      w = main(p)
    const a = { ...chat(w, 'idle'), id: asSessionId('a'), activeAt: 1 },
      b = { ...chat(w, 'idle'), id: asSessionId('b'), activeAt: 3 },
      sub = { ...chat(w, 'working'), id: asSessionId('c'), parent: a.id, activeAt: 9 },
      gone = { ...chat(w, 'idle'), id: asSessionId('d'), parent: a.id, archivedAt: 5 }
    expect(tabbed(sub, false)).toBe(false)
    expect(subchatsOf({ sessions: [a, b, sub, gone] }, a.id).map((x) => x.id)).toEqual([sub.id])
    return chatRows(groups([host('local', [p], [w], [a, b, sub, gone])])[0]!).map((r) => String(r.s.id))
  }
  expect(rowsOf({})).toEqual(['b', 'a'])
  expect(rowsOf({ subchats: true })).toEqual(['b', 'a', 'c'])
  // a worktree of a subchat (and its checker) alone has no row while its parent leads to it
  const p = proj('1', '/a/web'),
    [m, w] = [main(p), ws('w1', p)]
  const a = chat(m, 'idle'),
    sub = { ...chat(w, 'working'), parent: a.id },
    check = { ...chat(w, 'idle'), reviewOf: sub.id }
  const listed = (...ss: Session[]) => {
    const h = host('local', [p], [w, m], ss),
      row = groupWss(groups([h])[0]!).some((x) => x.w === w)
    expect(landing(h, w.id, () => undefined).ws === w.id).toBe(row) // a host's switch lands there only with a row
    return row
  }
  expect(listed(a, sub, check)).toBe(false)
  expect(listed(a, sub, chat(w, 'error'))).toBe(true) // the human's own chat there
  expect(listed({ ...a, archivedAt: 1 }, sub)).toBe(true)
  expect(listed(sub)).toBe(true) // its parent removed
  expect(listed(a)).toBe(true) // no chats
})

test("chats layout across hosts: a checker follows its own host's chat, not one of the same id on another host", () => {
  const o = { origin: 'git@github.com:me/web.git', layout: 'chats' as const }
  const p = proj('1', '/a/web', o),
    q = proj('2', '/b/web', o)
  const w = { ...ws('m', p), mode: 'folder' as const },
    v = { ...ws('n', q), mode: 'folder' as const }
  const same = asSessionId('s1')
  const a = { ...chat(w, 'idle'), id: same, activeAt: 30 },
    b = { ...chat(v, 'idle'), id: same, activeAt: 20 },
    r = { ...chat(v, 'idle'), id: asSessionId('r1'), activeAt: 10, reviewOf: same }
  const g = groups([host('local', [p], [w], [a]), host('box', [q], [v], [b, r])])[0]!
  expect(chatRows(g, [], 'box/r1').map((x) => x.key)).toEqual(['local/s1', 'box/s1', 'box/r1'])
})
