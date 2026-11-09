/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactNode } from 'react'

import { mineOf } from '../client/views.ts'
import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import { tabActs, type TermTab } from './acts/tabs.ts'
import { all } from './factory-harness.tsx'
import { links } from './markdown.tsx'
import { ViewPane, viewKey, type ShownView } from './view.tsx'

// A view's tab pane in OpenTUI's test renderer, its tree read without a DOM (as phone.test), keyed by viewKey;
// show swaps the view (null: closed).
;(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} }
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
const mount = async (client: object) => {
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
  const settle = () =>
    act(async () => {
      await Bun.sleep(60)
      await r.renderOnce()
    })
  await settle()
  const find = (f: (e: any) => boolean) => all(el).filter(f)
  const button = (label: string) =>
    find(
      (e) =>
        (e.type === 'button' || e.props.icon)
        && (e.props.title === label || e.props.label?.startsWith(label) || [e.props.children].flat().includes(label)),
    )[0]! // IconButton: its label
  return {
    find,
    settle,
    done: () => r.renderer.destroy(),
    frame: () => find((e) => e.type === 'iframe')[0],
    button,
    show: async (x: ShownView | null) => (await act(async () => show(x)), await settle()),
    press: async (label: string) => (await act(async () => button(label).props.onClick()), await settle()),
  }
}

test('a view opens at once, building: view.open, then an iframe of its forwarded port; Open in browser is the old link', async () => {
  const forwards: [string, number][] = [],
    log: string[] = []
  let answer = (_: { port: number }) => {}
  const m = await mount({
    call: (_h: string, method: string, p: object) => (
      log.push(`${method} ${JSON.stringify(p)}`),
      new Promise((res) => (answer = res))
    ),
    forwardPort: async (h: string, p: number) => (forwards.push([h, p]), { port: 4100 }),
  })
  expect(log).toEqual([`view.open ${JSON.stringify({ project: 'p1', key: 'DD-81', name: 'floorplan' })}`])
  expect(m.find((e) => e.props.className === 'fac-vtag ').length).toBe(1) // building
  expect(m.find((e) => e.props.className === 'spin').length).toBe(1)
  expect(m.frame()).toBeUndefined()
  expect(forwards).toEqual([])
  expect(m.button(t('view.browser')).props.disabled).toBe(true) // no port yet

  await act(async () => answer({ port: 4100 }))
  await m.settle()
  expect(forwards).toEqual([['box', 4100]])
  const f = m.frame()!
  expect(f.props.src).toBe('http://127.0.0.1:4100/')
  expect(f.props.sandbox).toBe('allow-scripts allow-same-origin allow-forms allow-popups allow-downloads')
  expect(m.find((e) => e.props.className === 'spin').length).toBe(1) // loading
  await act(async () => f.props.onLoad())
  await m.settle()
  expect(m.find((e) => e.props.className === 'spin').length).toBe(0)

  const opened: [string, string?][] = [],
    was = links.open
  links.open = (url, h) => void opened.push([url, h])
  try {
    await m.press(t('view.browser'))
  } finally {
    links.open = was
  }
  expect(opened).toEqual([['http://localhost:4100', 'box']])
  m.done()
})

test('a failed build shows its log; Reload builds again. A failed forward: Reload forwards again; Rebuild runs, then opens', async () => {
  let built = false,
    ok = false
  const calls: string[] = []
  const m = await mount({
    call: async (_h: string, method: string, p: object) => {
      calls.push(`${method} ${JSON.stringify(p)}`)
      if (method === 'view.run') return { name: 'floorplan', state: 'ready', stage: 'manual' }
      if (!built) throw new Error('floorplan failed: no such file')
      return { port: 4101 }
    },
    forwardPort: async () =>
      ok ? { port: 4200 } : Promise.reject(new Error('Could not open a tunnel to box: refused')),
  })
  const p = JSON.stringify({ project: 'p1', key: 'DD-81', name: 'floorplan' })
  expect(m.find((e) => e.props.children === 'floorplan failed: no such file').length).toBe(1)
  expect(m.button(t('view.reload')).props.disabled).toBe(false)
  built = true
  await m.press(t('view.reload'))
  expect(calls).toEqual([`view.open ${p}`, `view.open ${p}`])
  expect(m.frame()).toBeUndefined()
  expect(m.find((e) => e.props.children === 'Could not open a tunnel to box: refused').length).toBe(1)
  expect(m.find((e) => e.type === 'button' && e.props.children === t('view.browser')).length).toBe(2) // the bar's and the error's
  ok = true
  await m.press(t('view.reload')) // a port: the forward again, no build
  expect(calls.length).toBe(2)
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4200/')
  await m.press(t('view.rebuildTip'))
  await m.settle()
  expect(calls.slice(2)).toEqual([`view.run ${p}`, `view.open ${p}`])
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4200/')
  m.done()
})

test("another view: its own pane, port and forward; each forward given back on reload and close; a workspace's build tracked", async () => {
  const log: string[] = []
  const m = await mount({
    ...opens({ floorplan: 4100, coverage: 4300 }),
    forwardPort: async (h: string, p: number) => (log.push(`fwd ${h} ${p}`), { port: p + 1, id: p }),
    unforwardPort: async (h: string, p: number, id: number) => void log.push(`unfwd ${h} ${p} ${id}`),
  })
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4101/')
  await m.press(t('view.reload')) // the next forward taken before the last is given back: the tunnel stays up
  const w = asWorkspaceId('w1')
  await m.show({ host: 'box', name: 'coverage', target: 'DD-90', at: { workspace: w }, ws: w })
  expect(mineOf('box', w, 'coverage')).toBe('ready')
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4301/')
  expect(m.find((e) => e.type === 'b')[0]!.props.children).toBe('coverage')
  await m.show(null)
  await Bun.sleep(10)
  expect(log).toEqual([
    'fwd box 4100',
    'fwd box 4100',
    'unfwd box 4100 4100',
    'fwd box 4300',
    'unfwd box 4100 4100',
    'unfwd box 4300 4300',
  ])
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
