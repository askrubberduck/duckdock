import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState } from 'react'

import { chatPane } from '../../client/layout.ts'
import { scope } from '../../client/scope.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { tabsOf } from './panes-area.ts'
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

// A phone's right pane once showed the panel over the dock at once: a press on Run left Files marked and half the screen.
test("a phone's right pane shows the part asked for last, in its workspace only", async () => {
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
    p.final(d.dock, { has: () => true, tabs: ['changes', 'checks', 'files'] })
    return p.dockOn ? 'run' : 'panel'
  }
  const files = () => d.showPanel('files')
  expect(await marked(files)).toBe('panel')
  expect(await marked(d.showRun)).toBe('run')
  expect(await marked(files)).toBe('panel')
  expect(await marked(() => d.dock.run('dev'))).toBe('run') // a script started
  expect(await marked(() => p.show('panel:checks'))).toBe('panel')
  expect(await marked(() => d.dock.add())).toBe('run') // a terminal opened: it covers the pane
  expect(await marked(files)).toBe('panel')
  expect(await marked(() => d.dock.show('terms'))).toBe('run')
  expect(await marked(() => p.foldDock(true))).toBe('panel') // ⌘J
  expect(await marked(() => p.foldDock())).toBe('run')
  expect(await marked(files)).toBe('panel')
  expect(await marked(d.showRun)).toBe('run')
  expect(await marked(() => go('w2'))).toBe('panel') // another workspace's dock was not asked for
  expect(await marked(files)).toBe('panel')
  expect(await marked(() => go('w1'))).toBe('run') // back: its own mark, whatever the other one was asked for
  s.renderer.destroy()
})

// The keys once moved the focus alone, the shown tab kept, and by the tree's order: past a pinned chat, onto a hidden dock tab.
test('⌘⇧[ and ⌘⇧] step the tabs as the row shows them', async () => {
  const [a, b] = [chatPane('local/a'), chatPane('local/b')]
  const panes = [a, 'dock:ports', 't1', b]
  await scope.emit('layouts.set', { 'local/w': { tree: { panes, active: b }, focus: b, chat: b } })
  let p!: Panes
  const layout = { phone: false, tablet: false, rightOpen: true, drawers: {} as never, setUnfold: () => {} }
  const tab = { id: 1, title: ['tab.diff'] } as never
  function Probe() {
    p = usePanes({
      wsKey: 'local/w',
      wsRow: undefined,
      tabs: [tab],
      wsTabs: [tab],
      tops: [a, b],
      layout,
      late: { restore: () => null, leave: () => {} },
    })
    return <text>x</text>
  }
  const s = await testRender(<Probe />, { width: 10, height: 1 })
  const seen = []
  for (const d of [1, 1, 1, -1] as const) {
    await act(async () => p.stepTab(d, (ps) => tabsOf(ps, [], (k) => k === 'local/b')))
    await act(async () => void (await s.renderOnce()))
    seen.push(p.pane)
  }
  expect(seen).toEqual([a, 't1', b, 't1'])
  s.renderer.destroy()
})
