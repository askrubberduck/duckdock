/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactNode } from 'react'

import { t } from '../i18n/index.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../ids.ts'
import { until } from '../test-hostd.ts'
import { tabActs, type TermTab } from './acts/tabs.ts'
import { all } from './factory-harness.tsx'
import { fakeDocument } from './fake-dom.ts'
import { links } from './markdown.tsx'
import { ViewPane, viewKey, type ShownView } from './view.tsx'

// A view's tab pane in OpenTUI's test renderer, its tree read without a DOM (as phone.test), keyed by viewKey;
// show swaps the view (null: closed).
fakeDocument()
const v: ShownView = {
  host: 'box',
  name: 'floorplan',
  target: 'DD-81',
  at: { project: asProjectId('p1'), key: 'DD-81' },
  ws: asWorkspaceId('w9'),
}
// view.open's answer by name: its host port.
const opens = (ports: Record<string, number>, log: string[] = []) => ({
  call: async (_h: string, method: string, p: { name: string }) => (
    log.push(`${method} ${JSON.stringify(p)}`),
    method === 'view.run' ? { name: p.name, state: 'ready', stage: 'manual' } : { port: ports[p.name]! }
  ),
})
// ready: the first state the test reads, waited for by the clock.
type Probe = { find: (f: (e: any) => boolean) => any[]; frame: () => any }
const mount = async (client: object, ready: (m: Probe) => boolean) => {
  let el: ReactNode = null,
    show = (_: ShownView | null) => {}
  function Pane(p: { v: ShownView }) {
    el = ViewPane({ client: { unforwardPort: async () => {}, ...client } as never, v: p.v, active: true })
    return <text>view</text>
  }
  function Host() {
    const [shown, setShown] = useState<ShownView | null>(v)
    show = setShown
    return shown ? (
      <Pane
        key={viewKey(shown)}
        v={shown}
      />
    ) : (
      ((el = null), (<text>none</text>))
    )
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  // Rendered again till ok: the state the next lines read, never a fixed wait. Each poll its own act, which flushes the
  // updates that came since.
  const settle = (ok: () => boolean) =>
    until(async () => (await act(async () => void (await r.renderOnce())), ok())).then(() => {})
  const find = (f: (e: any) => boolean) => all(el).filter(f)
  const button = (label: string) =>
    find(
      (e) =>
        (e.type === 'button' || e.props.icon)
        && (e.props.title === label || e.props.label?.startsWith(label) || [e.props.children].flat().includes(label)),
    )[0]! // IconButton: its label
  const m = {
    find,
    settle,
    done: () => r.renderer.destroy(),
    frame: () => find((e) => e.type === 'iframe')[0],
    button,
    show: async (x: ShownView | null, ok: () => boolean) => (await act(async () => show(x)), await settle(ok)),
    press: async (label: string, ok: () => boolean) => (
      await act(async () => button(label).props.onClick()),
      await settle(ok)
    ),
  }
  await settle(() => ready(m))
  return m
}

test('a view opens at once, building: view.open, then an iframe of its forwarded port; Open in browser is the old link', async () => {
  const forwards: [string, number][] = [],
    log: string[] = []
  let answer = (_: { port: number }) => {}
  const m = await mount(
    {
      call: (_h: string, method: string, p: object) => (
        log.push(`${method} ${JSON.stringify(p)}`),
        new Promise((res) => (answer = res))
      ),
      forwardPort: async (h: string, p: number) => (forwards.push([h, p]), { port: 4100 }),
    },
    (m) => m.find((e) => e.props.className === 'badge').length === 1,
  )
  expect(log).toEqual([`view.open ${JSON.stringify({ project: 'p1', key: 'DD-81', name: 'floorplan' })}`])
  expect(m.find((e) => e.props.className === 'badge').length).toBe(1) // building
  expect(m.find((e) => e.props.className === 'spin').length).toBe(1)
  expect(m.frame()).toBeUndefined()
  expect(forwards).toEqual([])
  expect(m.button(t('view.browser')).props.disabled).toBe(true) // no port yet

  await act(async () => answer({ port: 4100 }))
  await m.settle(() => !!m.frame())
  expect(forwards).toEqual([['box', 4100]])
  const f = m.frame()!
  expect(f.props.src).toBe('http://127.0.0.1:4100/')
  expect(f.props.sandbox).toBe('allow-scripts allow-same-origin allow-forms allow-popups allow-downloads')
  expect(m.find((e) => e.props.className === 'spin').length).toBe(1) // loading
  await act(async () => f.props.onLoad())
  await m.settle(() => !m.find((e) => e.props.className === 'spin').length)
  expect(m.find((e) => e.props.className === 'spin').length).toBe(0)

  const opened: [string, string, string?][] = [],
    was = links.go
  links.go = (url, kind, h) => void opened.push([url, kind, h])
  try {
    await m.press(t('view.browser'), () => opened.length > 0)
  } finally {
    links.go = was
  }
  expect(opened).toEqual([['http://localhost:4100', 'host', 'box']])
  m.done()
})

test('a failed build shows its log; Reload builds again. A failed forward: Reload forwards again; Rebuild runs, then opens', async () => {
  let built = false,
    ok = false
  const calls: string[] = []
  const m = await mount(
    {
      call: async (_h: string, method: string, p: object) => {
        calls.push(`${method} ${JSON.stringify(p)}`)
        if (method === 'view.run') return { name: 'floorplan', state: 'ready', stage: 'manual' }
        if (!built) throw new Error('floorplan failed: no such file')
        return { port: 4101 }
      },
      forwardPort: async () =>
        ok ? { port: 4200 } : Promise.reject(new Error('Could not open a tunnel to box: refused')),
    },
    (m) => m.find((e) => e.props.children === 'floorplan failed: no such file').length > 0,
  )
  const p = JSON.stringify({ project: 'p1', key: 'DD-81', name: 'floorplan' })
  expect(m.find((e) => e.props.children === 'floorplan failed: no such file').length).toBe(1)
  expect(m.button(t('view.reload')).props.disabled).toBe(false)
  built = true
  await m.press(
    t('view.reload'),
    () => m.find((e) => e.props.children === 'Could not open a tunnel to box: refused').length > 0,
  )
  expect(calls).toEqual([`view.open ${p}`, `view.open ${p}`])
  expect(m.frame()).toBeUndefined()
  expect(m.find((e) => e.props.children === 'Could not open a tunnel to box: refused').length).toBe(1)
  expect(m.find((e) => e.type === 'button' && e.props.children === t('view.browser')).length).toBe(2) // the bar's and the error's
  ok = true
  await m.press(t('view.reload'), () => m.frame()?.props.src === 'http://127.0.0.1:4200/') // a port: the forward again, no build
  expect(calls.length).toBe(2)
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4200/')
  await m.press(t('view.rebuildTip'), () => calls.length === 4 && !!m.frame())
  expect(calls.slice(2)).toEqual([`view.run ${p}`, `view.open ${p}`])
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4200/')
  m.done()
})

test('another view: its own pane, port and forward; each forward given back on reload and close', async () => {
  const log: string[] = []
  const m = await mount(
    {
      ...opens({ floorplan: 4100, coverage: 4300 }),
      forwardPort: async (h: string, p: number) => (log.push(`fwd ${h} ${p}`), { port: p + 1, id: p }),
      unforwardPort: async (id: number) => void log.push(`unfwd ${id}`),
    },
    (m) => !!m.frame(),
  )
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4101/')
  // the next forward taken before the last is given back: the tunnel stays up
  await m.press(
    t('view.reload'),
    () => log.filter((x) => x === 'fwd box 4100').length === 2 && log.includes('unfwd 4100'),
  )
  const w = asWorkspaceId('w1')
  await m.show(
    { host: 'box', name: 'coverage', target: 'DD-90', at: { workspace: w }, ws: w },
    () => m.frame()?.props.src === 'http://127.0.0.1:4301/',
  )
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4301/')
  expect(m.find((e) => e.type === 'b')[0]!.props.children).toBe('coverage')
  await m.show(null, () => !m.frame())
  await until(() => log.length >= 6) // a forward is given back a timer after its pane goes
  // the reload's: the next forward taken before the last is given back. The other pane's forward and floorplan's
  // release race (coverage's open against that timer), so their order is not the contract; 4300's is.
  expect(log.slice(0, 3)).toEqual(['fwd box 4100', 'fwd box 4100', 'unfwd 4100'])
  expect(log.slice(3).toSorted()).toEqual(['fwd box 4300', 'unfwd 4100', 'unfwd 4300'])
  expect(log.indexOf('fwd box 4300')).toBeLessThan(log.indexOf('unfwd 4300'))
  m.done()
})

test("a view opens as a tab of its workspace's row; the same view again selects its tab", () => {
  let tabs: TermTab[] = [],
    view = 'chat'
  const tabsRef = { current: tabs }
  const set =
    <T,>(cur: () => T, put: (x: T) => void) =>
    (a: T | ((x: T) => T)) =>
      put(typeof a === 'function' ? (a as (x: T) => T)(cur()) : a)
  const acts = tabActs({
    cur: undefined,
    nextTab: { current: 1 },
    setView: set(
      () => view,
      (x) => (view = x),
    ),
    setTabs: set(
      () => tabs,
      (x) => (tabsRef.current = tabs = x),
    ),
    setOverlay: () => {},
    tabsRef,
  } as never)
  acts.openView(v)
  expect(tabs.map((x) => [x.id, x.ws, x.title, x.view?.name])).toEqual([
    [1, 'box/w9', ['view.cmd', { name: 'floorplan' }], 'floorplan'],
  ])
  expect(view).toBe('t1')
  view = 'chat'
  acts.openView(v)
  expect(tabs.length).toBe(1)
  expect(view).toBe('t1')
  acts.openView({ ...v, name: 'coverage' })
  expect(tabs.map((x) => x.id)).toEqual([1, 2])
  expect(view).toBe('t2')
  const w2 = asWorkspaceId('w2') // the same name and label, another workspace: another view
  acts.openView({ ...v, at: { workspace: w2 }, ws: w2 })
  expect(tabs.map((x) => x.id)).toEqual([1, 2, 3])
})

// Regressions: closing the shown file left the Files area for the chat; a double click on a panel row kept a preview.
test("a file tab: a pin keeps it, a close shows the workspace's next file", () => {
  let tabs: TermTab[] = [],
    view = 'chat'
  const tabsRef = { current: tabs }
  const set =
    <T,>(cur: () => T, put: (x: T) => void) =>
    (a: T | ((x: T) => T)) =>
      put(typeof a === 'function' ? (a as (x: T) => T)(cur()) : a)
  const acts = tabActs({
    cur: undefined,
    nextTab: { current: 1 },
    setView: set(
      () => view,
      (x) => (view = x),
    ),
    setTabs: set(
      () => tabs,
      (x) => (tabsRef.current = tabs = x),
    ),
    setOverlay: () => {},
    tabsRef,
  } as never)
  const w = asWorkspaceId('w9')
  acts.openFile('box', w, { path: 'a.ts' })
  acts.openFile('box', w, { path: 'a.ts' }, true) // the row's double click
  acts.openFile('box', w, { path: 'b.ts' })
  acts.openFile('box', w, { path: 'c.ts' }) // takes b's preview tab
  acts.openFile('box', w, { path: 'c.ts' }, true)
  acts.openFile('box', w, { path: 'd.ts' })
  expect(tabs.map((x) => [x.id, x.file?.path, !!x.preview])).toEqual([
    [1, 'a.ts', false],
    [2, 'c.ts', false],
    [3, 'd.ts', true],
  ])
  view = 't2'
  acts.closeTab(2)
  expect(view).toBe('t3')
  acts.closeTab(3)
  expect(view).toBe('t1')
  acts.openFile('box', w, { path: 'e.ts' })
  acts.closeTab(...tabs.map((x) => x.id)) // the bar's Files ×
  expect([tabs.length, view]).toEqual([0, 'chat'])
  // Regression: each PR opened its own tab. A workspace has one PR tab; the next PR takes it.
  const p = asProjectId('p1')
  acts.openPr('box', w, p, 961)
  acts.openFile('box', w, { path: 'a.ts' })
  acts.openPr('box', w, p, 962)
  acts.openPr('box', asWorkspaceId('w2'), p, 962)
  expect(tabs.map((x) => [x.id, x.ws, x.pr?.number, x.title])).toEqual([
    [5, 'box/w9', 962, ['tab.pr', { n: 962 }]],
    [6, 'box/w9', undefined, ['tab.file', { name: 'a.ts' }]],
    [7, 'box/w2', 962, ['tab.pr', { n: 962 }]],
  ])
  acts.openPr('box', w, p, 962)
  expect(view).toBe('t5')
  acts.closeTab(...tabs.map((x) => x.id))
  // Regression: All changes opened in one workspace showed its tab in all of them. Each workspace has its own one.
  acts.openChanges('box', w)
  acts.openChanges('box', asWorkspaceId('w2'))
  acts.openChanges('box', w)
  expect(tabs.map((x) => [`t${x.id}`, x.ws, x.changes])).toEqual([
    [view, 'box/w9', true],
    [expect.any(String), 'box/w2', true],
  ])
  acts.closeTab(tabs[0]!.id)
  expect([tabs.map((x) => x.ws), view]).toEqual([['box/w2'], 'chat'])
  acts.closeTab(tabs[0]!.id)
  // Regression: a path's link to an open artifact took its comments away.
  const art = { note: 'n', session: asSessionId('s1') }
  acts.openFile('box', w, { path: 'doc.md', title: 'Doc', art })
  acts.openFile('box', w, { path: 'doc.md' })
  expect(tabs.map((x) => [x.file, x.title])).toEqual([
    [{ path: 'doc.md', title: 'Doc', art }, ['tab.file', { name: 'Doc' }]],
  ])
  acts.openFile('box', w, { path: 'doc.md', art: undefined }, true) // a draft comment's chip: as a file, with its drafts
  expect(tabs[0]!.file!.art).toBeUndefined()
  acts.openFile('box', w, { path: 'doc.md', title: 'Doc', art })
  tabs[0]!.preview = true
  acts.openFile('box', w, { path: 'other.md' }) // its preview tab taken: nothing of the artifact stays
  expect(tabs.map((x) => x.file)).toEqual([{ path: 'other.md' }])
})
