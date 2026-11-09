// factory.list's slots: the host's wip cap and the places held by project, over all its projects (factory-line held).
import { afterEach, expect, test } from 'bun:test'

import type { FactoryItem, Project, Result } from '../protocol.ts'
import { aTick, cleanup, line, moveRig, seats } from './hostd-harness.ts'

afterEach(cleanup)

test("two projects under the host's wip 2: held is what tick started, by project, even listed for one", async () => {
  const { c, p, enqueue, reach, list, tk } = await line('hang', { wip: 2 })
  const q = await c.call<Project>('project.add', { path: (await moveRig()).src })
  await c.call('settings.setLocal', { project: q.id, patch: { factory: { stallTurns: 10, ...seats(0), wip: 2 } } })
  expect((await list()).slots).toEqual({ wip: null, held: {} })
  await c.call('settings.setHost', { patch: { factory: { wip: 2 } } })
  await enqueue('ENG-1')
  await reach('ENG-1', 'working')
  tk.put('ENG-2')
  await c.call('factory.enqueue', { project: q.id, key: 'ENG-2' })
  await enqueue('ENG-3')
  await aTick()
  const all = await c.call<Result<'factory.list'>>('factory.list', {})
  const working = (project: string) =>
    all.items.filter((x: FactoryItem) => x.project === project && x.state === 'working').length
  expect([working(p.id), working(q.id)]).toEqual([1, 1]) // the host's two places, one each
  expect((await list()).slots).toEqual({ wip: 2, held: { [p.id]: 1, [q.id]: 1 } })
}, 30_000)
