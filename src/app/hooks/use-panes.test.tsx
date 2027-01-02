import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import { chatPane } from '../../client/layout.ts'
import { createMockClient } from '../../client/mock.ts'
import { scope } from '../../client/scope.ts'
import { rows, state } from '../../client/store.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { tabRow } from '../panes/bar.tsx'
import { tabsOf } from './panes-area.ts'
import { useDockPanel } from './use-dock-panel.ts'
import { usePanes, type Panes } from './use-panes.ts'

const layout = { phone: false, tablet: false, rightOpen: true, drawers: {} as never, setUnfold: () => {} }
const late = { restore: () => null, leave: () => {} }
const bare = { wsRow: undefined, tabs: [], wsTabs: [], tops: [], layout, late }

// A subchat moved out on a workspace-less screen once landed in the shared '' layout, focused. Every later New workspace
// screen then showed it in place of the place picker (layout/main-area.tsx composeIn): its pane focused, not none.
test('the New workspace screen ignores a child pane kept in the shared layout, and writes none', async () => {
  const child = chatPane('local/sub1')
  await scope.emit('layouts.set', { '': { tree: { panes: [child], active: child }, focus: child } })
  let p: Panes | undefined
  function Probe() {
    p = usePanes({ ...bare, wsKey: null })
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
    p = usePanes({ ...bare, wsKey: `local/${id}`, wsRow, layout })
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
  const tab = { id: 1, title: ['tab.diff'] } as never
  function Probe() {
    p = usePanes({ ...bare, wsKey: 'local/w', tabs: [tab], wsTabs: [tab], tops: [a, b] })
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

// The chats layout once had no chat tab: a screen or a terminal opened over the chat left no way back to it.
test('a tab over a chat of the chats layout keeps the chat one press away, and nothing there removes it', async () => {
  state.hosts = createMockClient().hosts()
  const host = state.hosts.find((h) => h.projects.some((p) => p.layout === 'chats'))!,
    ids = new Set(host.projects.filter((p) => p.layout === 'chats').map((p) => p.id)),
    cur = rows().find((r) => r.host === host && ids.has(r.session.workspace.projectId))!,
    ws = host.workspaces.find((w) => w.id === cur.session.workspace.id)!,
    screen = { id: 1, title: ['tab.screen'], screen: {} } as never
  const did: string[] = []
  const acts = new Proxy({} as never, {
    get: (_, k: string) => (k === 'menuOn' ? () => ({}) : k === 'pinnedChat' ? () => false : () => void did.push(k)),
  })
  const row = tabRow(
    {
      view: 't1',
      wsRow: { host, ws },
      chats: [cur],
      cur,
      composing: false,
      changes: { sum: () => 0 },
      wsTabs: [screen],
      activeTab: screen,
      chatsView: true,
    } as never,
    acts,
  )
  const all = (n: ReactNode): ReactElement<any>[] =>
    Array.isArray(n) ? n.flatMap(all) : isValidElement(n) ? [n, ...all((n as ReactElement<any>).props.children)] : []
  const tab = all(row).find((e) => e.key === cur.key)!
  did.length = 0 // what the render read
  tab.props.onClick()
  tab.props.onKeyDown({ key: 'Delete', preventDefault() {} })
  expect(tab.props.close).toBeUndefined()
  expect(did).toEqual(['pickChat'])
})
