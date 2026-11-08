/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, useState, type ReactNode } from 'react'

import { t } from '../i18n/index.ts'
import { asProjectId, asWorkspaceId } from '../ids.ts'
import { all, key } from './factory-harness.tsx'
import { links } from './markdown.tsx'
import { ViewPane, viewKey, type ShownView } from './view.tsx'

// The view overlay in OpenTUI's test renderer, its tree read without a DOM (as phone.test), keyed as main.tsx keys it;
// show swaps the view (null: closed).
;(globalThis as any).document ??= { addEventListener() {}, removeEventListener() {} }
const v: ShownView = {
  host: 'box',
  port: 4100,
  name: 'floorplan',
  target: 'DD-81',
  at: { project: asProjectId('p1'), key: 'DD-81' },
}
const mount = async (client: object, close = () => {}) => {
  let el: ReactNode = null,
    show = (_: ShownView | null) => {}
  function Pane(p: { v: ShownView }) {
    el = ViewPane({ client: { unforwardPort: async () => {}, ...client } as never, v: p.v, close })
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

test('a view opens in an iframe of its forwarded port; Esc and ✕ close it; Open in browser is the old link', async () => {
  const forwards: [string, number][] = []
  let closed = 0
  const m = await mount(
    { forwardPort: async (h: string, p: number) => (forwards.push([h, p]), { port: 4100 }) },
    () => void closed++,
  )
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

  await key('Escape')
  expect(closed).toBe(1)
  await m.press(t('settings.close'))
  expect(closed).toBe(2)
  m.done()
})

test('a failed forward shows why and Open in browser; Rebuild runs the view, then loads it again', async () => {
  let ok = false
  const calls: string[] = []
  const m = await mount({
    forwardPort: async () =>
      ok ? { port: 4200 } : Promise.reject(new Error('Could not open a tunnel to box: refused')),
    call: async (_h: string, method: string, p: object) => (
      calls.push(`${method} ${JSON.stringify(p)}`),
      method === 'view.run' ? { name: 'floorplan', state: 'ready', stage: 'manual' } : { port: 4101 }
    ),
  })
  expect(m.frame()).toBeUndefined()
  expect(m.find((e) => e.props.children === 'Could not open a tunnel to box: refused').length).toBe(1)
  expect(m.find((e) => e.type === 'button' && e.props.children === t('view.browser')).length).toBe(2) // the bar's and the error's
  expect(m.button(t('view.reload')).props.disabled).toBe(false) // failed: Reload tries again
  ok = true
  await m.press(t('view.reload'))
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4200/')
  await m.press(t('view.rebuildTip'))
  await m.settle()
  const p = JSON.stringify({ project: 'p1', key: 'DD-81', name: 'floorplan' })
  expect(calls).toEqual([`view.run ${p}`, `view.open ${p}`])
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4200/')
  m.done()
})

test('another view opened over one: its own pane, port and forward; each forward given back on reload and close', async () => {
  const log: string[] = []
  const m = await mount({
    forwardPort: async (h: string, p: number) => (log.push(`fwd ${h} ${p}`), { port: p + 1, id: p }),
    unforwardPort: async (h: string, p: number, id: number) => void log.push(`unfwd ${h} ${p} ${id}`),
  })
  expect(m.frame()?.props.src).toBe('http://127.0.0.1:4101/')
  await m.press(t('view.reload')) // the next forward taken before the last is given back: the tunnel stays up
  await m.show({ host: 'box', port: 4300, name: 'coverage', target: 'DD-90', at: { workspace: asWorkspaceId('w1') } })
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
