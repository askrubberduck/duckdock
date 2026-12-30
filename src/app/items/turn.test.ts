import { expect, test } from 'bun:test'

import { copyHosts } from '../../client/look.ts'
import type { HostState } from '../../client/types.ts'
import type { Project, Workspace } from '../../protocol.ts'
import { asProjectId, asWorkspaceId } from '../../protocol/ids.ts'
import type { ForkAt } from '../chat/chat.tsx'
import { forkMenu, placeMenu, turnMenu } from './turn.tsx'

const fake = (hosts: ReturnType<ForkAt['hosts']>, calls: unknown[]): ForkAt => ({
  to: (at, seq) => void calls.push([at, seq]),
  at: (how, seq) => void calls.push([how, seq]),
  canSub: true,
  hosts: () => hosts,
  planTo: () => {},
})

// Fork and Hand off open one places menu: the same words in the same order, a subchat last and only on a fork of the
// human's chat. The ⋯ keeps the rewind (off mid-turn and on the latest turn) and the review.
test('fork, hand-off and turn menus: their items, acts and when one is off', () => {
  const calls: unknown[] = []
  const fork = fake({ hosts: [{ name: 'b', project: asProjectId('p') }] }, calls)
  const run = (items: ReturnType<typeof forkMenu>) => {
    const xs = items.filter((x) => x !== null)
    for (const x of xs) (x.sub ? x.sub[0]!.act : x.act)?.()
    return xs.map((x) => [x.label, !!x.disabled])
  }
  const places = [
    ['New chat', false],
    ['New workspace', false],
    ['On another host', false],
  ]
  for (const [items, labels, acts] of [
    [
      forkMenu(7, fork),
      [...places, ['Subchat', false]],
      [
        ['chat', 7],
        ['workspace', 7],
        [{ host: 'b', project: 'p' }, 7],
        ['sub', 7],
      ],
    ],
    [
      forkMenu(7, { ...fork, canSub: false }),
      places,
      [
        ['chat', 7],
        ['workspace', 7],
        [{ host: 'b', project: 'p' }, 7],
      ],
    ],
    [placeMenu((a) => void calls.push(a), fork.hosts), places, ['chat', 'workspace', { host: 'b', project: 'p' }]],
    [
      turnMenu({ seq: 7, busy: true, end: { turn: 2, last: false } }, fork),
      [
        ['Rewind chat to here', true],
        ['Review turn', false],
      ],
      [
        ['reset', 7],
        ['review', 2],
      ],
    ],
    [
      turnMenu({ seq: 7, busy: false, end: { turn: 2, last: true } }, fork),
      [
        ['Rewind chat to here', true],
        ['Review turn', false],
      ],
      [
        ['reset', 7],
        ['review', 2],
      ],
    ],
  ] as const) {
    calls.length = 0
    expect(run(items as ReturnType<typeof forkMenu>)).toEqual(labels as never)
    expect(calls).toEqual(acts as never)
  }
})

const project = (id: string, o: Partial<Project> = {}): Project => ({
  id: asProjectId(id),
  path: `/r/${id}`,
  name: id,
  git: true,
  createdAt: 1,
  trustMode: 'trusted',
  trustColor: 'green',
  origin: 'git@github.com:o/r.git',
  approvedOrigin: 'git@github.com:o/r.git',
  layout: 'workspaces',
  ...o,
})
const host = (name: string, projects: Project[], connected = true): HostState => ({
  name,
  connected,
  projects,
  workspaces: [],
  sessions: [],
})
const ws: Workspace = {
  id: asWorkspaceId('w'),
  projectId: asProjectId('a1'),
  name: 'w',
  repoPath: '/r/a1',
  dir: '/r/a1',
  mode: 'worktree',
  branch: 'b',
  baseBranch: null,
}

// A host is off with why: not connected, or no project of the same origin; the item is off for a folder outside git,
// a project without an origin, or no other host.
test('turn menu: the host submenu says why a host cannot take the copy', () => {
  const hosts = [
    host('a', [project('a1')]),
    host('b', [project('b1', { approvedOrigin: 'https://github.com/o/r' })]),
    host('c', [project('c1', { approvedOrigin: 'git@github.com:o/other.git' })]),
    host('d', [project('d1')], false),
  ]
  const item = forkMenu(1, fake(copyHosts(hosts, 'a', ws), []))[2]!
  expect(item.disabled).toBe(false)
  expect(item.sub!.map((x) => [x!.label, !!x!.disabled, x!.note])).toEqual([
    ['b', false, undefined],
    ['c', true, 'No project of git@github.com:o/r.git'],
    ['d', true, 'Not connected'],
  ])
  const off = (hs: HostState[]) => forkMenu(1, fake(copyHosts(hs, 'a', ws), []))[2]!
  expect(off([host('a', [project('a1', { git: false })]), hosts[1]!])).toMatchObject({
    disabled: true,
    hint: 'A folder without git: a new chat or a workspace only',
  })
  expect(off([host('a', [project('a1', { approvedOrigin: null })]), hosts[1]!]).hint).toBe(
    'The project has no origin to find it on another host',
  )
  expect(off([hosts[0]!]).hint).toBe('No other host')
})
