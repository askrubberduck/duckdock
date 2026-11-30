import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement } from 'react'

import { asProjectId, asWorkspaceId } from '../ids.ts'
import type { ViewState } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { readFactory } from './factory-reads.ts'
import { createMockClient } from './mock.ts'
import { connect, resetStore, state } from './store.ts'
import { useViewEnds, type ViewEnd } from './views.ts'

afterEach(resetStore)

// A build's end as hostd says it (the view notification), through the mock: a workspace's and an item's, each once,
// named as its toast names it; the workspace's builds on its row (Workspace.views), not in a copy of the client's.
test("each view build's end said once, a workspace's by its label, an item's by its key with its workspace", async () => {
  const c = createMockClient()
  connect(c)
  const p1 = asProjectId('p1'),
    w = asWorkspaceId('a3f9')
  const list = await readFactory(c.call, 'local', p1)
  const item = list.items.find((i) => i.key === 'ENG-160')!
  const ends: ViewEnd[] = []
  const s = await act(() =>
    testRender(
      createElement(() => (useViewEnds(c, true, (e) => ends.push(e)), null)),
      { width: 10, height: 1 },
    ),
  )
  try {
    const ready: ViewState = { name: 'floorplan', state: 'ready', stage: 'manual' }
    await c.call('local', 'view.run', { workspace: w, name: 'floorplan' })
    await until(() => ends.length === 1)
    expect(ends[0]).toEqual({ host: 'local', at: { workspace: w }, v: ready, target: 'Request logging', ws: w })
    await until(() => state.hosts.find((h) => h.name === 'local')?.workspaces.find((x) => x.id === w)?.views?.length)
    expect(state.hosts.find((h) => h.name === 'local')!.workspaces.find((x) => x.id === w)!.views).toEqual([ready])

    await c.call('local', 'view.run', { project: p1, key: 'ENG-160', name: 'floorplan' })
    await until(() => ends.length === 2)
    expect(ends[1]).toMatchObject({ at: { project: p1, key: 'ENG-160' }, target: 'ENG-160', ws: item.workspace })
    expect(ends.length).toBe(2)
  } finally {
    act(() => s.renderer.destroy())
  }
})
