import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState } from 'react'

import { chatPane } from '../../client/layout.ts'
import { scope } from '../../client/scope.ts'
import { asWorkspaceId } from '../../ids.ts'
import { useDockPanel } from './use-dock-panel.ts'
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

// A phone's right pane shows the panel over the dock at once, so its head marked the panel's tab for a press on Run too.
test("a phone's head marks the part of the right pane asked for last, in its workspace only", async () => {
  let p!: Panes, d!: ReturnType<typeof useDockPanel>
  let go = (_: string) => {}
  const layout = {
    phone: true,
    tablet: false,
    rightOpen: true,
    drawers: { showRight() {} } as never,
    setUnfold: () => {},
  }
  const client = { call: async () => ({ terms: [] }), on: () => () => {} } as never
  const none = () => {}
  function Probe() {
    const [id, set] = useState('w1')
    go = set
    const wsRow = { host: { name: 'local' }, ws: { id: asWorkspaceId(id), dir: '/src' } } as never
    p = usePanes({
      wsKey: `local/${id}`,
      wsRow,
      tabs: [],
      wsTabs: [],
      tops: [],
      layout,
      late: { restore: () => null, leave: none },
    })
    d = useDockPanel({
      client,
      wsRow,
      runs: wsRow,
      ports: [],
      scripts: [],
      setTick: none,
      setSeen: none,
      setDialog: none,
      panes: p,
      layout,
    })
    return <text>x</text>
  }
  const s = await testRender(<Probe />, { width: 10, height: 1 })
  const marked = async (f: () => unknown) => {
    await act(async () => void (await f()))
    await act(async () => void (await s.renderOnce()))
    return p.phoneTab(p.final(d.dock, { has: () => true, tabs: ['changes', 'checks', 'files'] }))
  }
  const files = () => d.showPanel('files')
  expect(await marked(files)).toBe('files')
  expect(await marked(d.showRun)).toBe('run')
  expect(await marked(files)).toBe('files')
  expect(await marked(() => d.dock.run('dev'))).toBe('run') // a script started
  expect(await marked(() => p.show('panel:checks'))).toBe('checks') // the panel's own tab: none of the head's
  expect(await marked(() => d.dock.add())).toBe('run') // a terminal opened: it covers the pane
  expect(await marked(files)).toBe('files') // from outside it, though the dock goes back to its list
  expect(await marked(() => d.dock.show('terms'))).toBe('run')
  expect(await marked(() => p.foldDock(true))).toBe('files') // the dock folded: the panel alone
  expect(await marked(d.showRun)).toBe('run')
  expect(await marked(() => go('w2'))).not.toBe('run') // another workspace's dock was not asked for
  expect(await marked(files)).toBe('files')
  expect(await marked(() => go('w1'))).toBe('run') // back: its own mark, whatever the other one was asked for
  s.renderer.destroy()
})
