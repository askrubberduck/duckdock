import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'

import { chatPane } from '../../client/layout.ts'
import { scope } from '../../client/scope.ts'
import { usePanes, type Panes } from './use-panes.ts'

// A subchat moved out on a workspace-less screen once landed in the shared '' layout, focused. Every later New workspace
// screen then showed it in place of the place picker (layout/main-area.tsx composeIn): its pane focused, not none.
test('the New workspace screen ignores a child pane kept in the shared layout, and writes none', async () => {
  const child = chatPane('local/sub1')
  await scope.emit('layouts.set', { '': { tree: { panes: [child], active: child }, focus: child } })
  let p: Panes | undefined
  const layout = { phone: false, tablet: false, rightOpen: true, drawers: {} as never, setUnfold: () => {} }
  function Probe() {
    p = usePanes({
      wsKey: null,
      wsRow: undefined,
      tabs: [],
      wsTabs: [],
      tops: [],
      layout,
      late: { restore: () => null, leave: () => {} },
    })
    return <text>x</text>
  }
  const s = await testRender(<Probe />, { width: 10, height: 1 })
  await s.renderOnce()
  expect([p!.pane, p!.has(child)]).toEqual(['', false])
  p!.detach(chatPane('local/sub2'))
  await s.renderOnce()
  expect(scope.read('layouts').by['']?.focus).toBe(child) // the stale entry stays, unread
  s.renderer.destroy()
})
