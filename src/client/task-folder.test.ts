// A task over the mock, as both frontends read it: its row in the folder's project only, its repositories inside it.
import { expect, test } from 'bun:test'

import type { ProjectId } from '../protocol.ts'
import { createMockClient } from './mock.ts'
import { defaultPlace, placeRepos } from './new-ws.ts'
import { scope } from './scope.ts'
import { groups, groupWss } from './sidebar.ts'
import { connect, find, loadPrs, placeWs, state } from './store.ts'
import { checksSum, inTree, mergedSum, reposIn, rowWs, taskTrees, toggleRepo } from './task-folder.ts'
import { workCards } from './work.ts'

test('a new task in a folder: one row in its project, its repositories with their diffs and PRs inside it', async () => {
  const c = createMockClient()
  connect(c)
  const h = () => state.hosts.find((x) => x.name === 'local')!
  const p = await c.call('local', 'project.add', { path: '/Users/me/code' })
  const repos = reposIn(h(), p),
    ids = repos.map((r) => r.id)
  expect(repos.map((r) => r.path)).toEqual(['/Users/me/code/demo', '/Users/me/code/legacy'])
  const place = defaultPlace(p, repos)
  expect(placeRepos(place)).toEqual(ids)
  expect(toggleRepo(toggleRepo(ids, ids[0]!), ids[1]!)).toEqual([ids[1]!]) // the last one stays

  const id = await placeWs(c.call, 'local', p.id, place.at)
  const task = h().workspaces.find((w) => w.id === id)!,
    trees = () => taskTrees(h(), task)
  expect(trees().map((x) => x.path)).toEqual(['demo', 'legacy'])
  const nested = trees().map((x) => x.w.id as string)
  const rowsOf = (project: string) =>
    groups(state.hosts)
      .filter((g) => g.on.some((x) => x.p.id === project))
      .flatMap(groupWss)
      .map((x) => x.w.id as string)
  expect(rowsOf(p.id)).toEqual([id])
  expect([...ids.flatMap(rowsOf), ...find('').map((x) => x.ws.id as string)].filter((x) => nested.includes(x))).toEqual(
    [],
  )
  expect(nested.map((x) => rowWs(h(), x))).toEqual([id, id])
  for (const x of trees()) expect(await c.call('local', 'workspace.diff', { id: x.w.id })).toHaveProperty('patch')
  expect(inTree(trees(), 'legacy/src/a.ts')).toMatchObject({ at: { path: 'legacy' }, path: 'src/a.ts' })
  expect(inTree(trees(), 'notes.md')).toBeUndefined()

  // one merged PR and one with its checks under way; both are numbered alike in their own repositories
  expect(mergedSum(trees())).toBeUndefined()
  const n = 7
  const pr = (over: object) => ({
    number: n,
    title: 'x',
    head: trees()[0]!.w.branch!,
    base: 'main',
    draft: false,
    crossRepo: false,
    updatedAt: '2030-01-01',
    checks: null,
    ...over,
  })
  const land = (project: ProjectId, x: object) =>
    loadPrs({ call: async () => ({ prs: [x], fetchedAt: 0 }) } as never, 'local', project, true)
  await land(ids[0]!, pr({ url: 'a', state: 'merged', mergedAt: '2030-01-02T00:00:00Z' }))
  await land(ids[1]!, pr({ url: 'b', state: 'open', checks: 'pending' }))
  expect(mergedSum(trees())).toMatchObject({ role: 'gh-done' })
  expect(checksSum(trees()).checks).toMatchObject({ role: 'gh-attention' })
  const cards = workCards(state.hosts, scope.read('lists').prs, {}).filter((x) =>
    x.prs.some((y) => y.number === n && y.title === 'x'),
  )
  expect(cards.map((x) => [x.key, x.workspaces.map((w) => w.ws.id as string), x.prs.length])).toEqual([
    [`ws:local/${id}`, [id], 2],
  ])
})
