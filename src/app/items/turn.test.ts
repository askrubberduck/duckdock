import { expect, test } from 'bun:test'

import { copyHosts } from '../../client/look.ts'
import type { HostState } from '../../client/types.ts'
import { asProjectId, asWorkspaceId } from '../../ids.ts'
import type { Project, Workspace } from '../../protocol.ts'
import type { ForkAt } from '../chat.tsx'
import { handoffMenu, turnMenu } from './turn.tsx'

const fake = (hosts: ReturnType<ForkAt['hosts']>, calls: unknown[]): ForkAt => ({
  at: (how, at) => void calls.push([how, at]),
  canSub: true,
  hosts: () => hosts,
  copy: (seq, host, project) => void calls.push(['host', seq, host, project]),
})

// Mid-turn a subchat, a new tab, workspace or host from here still works; only the rewind waits. A waiting plan has no
// rewind or review. A subchat's menu has no subchat.
test('turn menu: mid-turn only the rewind is off; a plan gets the forks', () => {
  const calls: unknown[] = []
  const fork = fake({ hosts: [{ name: 'b', project: asProjectId('p') }] }, calls)
  const items = turnMenu({ seq: 7, busy: true, end: { turn: 2, last: false } }, fork).filter((x) => x !== null)
  expect(items.map((x) => !!x.disabled)).toEqual([false, false, false, false, true, false])
  for (const x of items) x.act?.()
  items[3]!.sub![0]!.act!()
  expect(calls).toEqual([
    ['sub', 7],
    ['tab', 7],
    ['workspace', 7],
    ['reset', 7],
    ['review', 2],
    ['host', 7, 'b', 'p'],
  ])
  expect(turnMenu({ seq: 9, busy: true }, fork)).toHaveLength(5)
  expect(turnMenu({ seq: 9, busy: true }, { ...fork, canSub: false })).toHaveLength(3)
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
  const item = turnMenu({ seq: 1, busy: false }, fake(copyHosts(hosts, 'a', ws), []))[4]!
  expect(item.disabled).toBe(false)
  expect(item.sub!.map((x) => [x!.label, !!x!.disabled, x!.note])).toEqual([
    ['b', false, undefined],
    ['c', true, 'No project of git@github.com:o/r.git'],
    ['d', true, 'Not connected'],
  ])
  const off = (hs: HostState[]) => turnMenu({ seq: 1, busy: false }, fake(copyHosts(hs, 'a', ws), []))[4]!
  expect(off([host('a', [project('a1', { git: false })]), hosts[1]!])).toMatchObject({
    disabled: true,
    hint: 'A folder without git: a tab or a workspace only',
  })
  expect(off([host('a', [project('a1', { approvedOrigin: null })]), hosts[1]!]).hint).toBe(
    'The project has no origin to find it on another host',
  )
  expect(off([hosts[0]!]).hint).toBe('No other host')
})

// A plan's Hand off is the turn's places: a new chat, a workspace, another host by its project there.
test("plan's hand-off menu: a chat, a workspace or another host", () => {
  const acts: unknown[] = []
  const items = handoffMenu(
    (a) => void acts.push(a),
    () => ({ hosts: [{ name: 'b', project: asProjectId('p') }] }),
  ).filter((x) => x !== null)
  expect(items.map((x) => x.label)).toEqual(['New chat', 'New workspace', 'On another host'])
  items[0]!.act!()
  items[1]!.act!()
  items[2]!.sub![0]!.act!()
  expect(acts).toEqual(['toChat', 'toWorkspace', { host: 'b', project: 'p' }])
})
