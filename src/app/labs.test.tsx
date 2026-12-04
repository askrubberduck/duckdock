import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import type { Links } from '../client/prefs.ts'
import { t } from '../i18n/index.ts'
import { fakeDocument } from './fake-dom.ts'
import { Labs } from './modals.tsx'
import { lab, syncLoadout } from './models.tsx'
import { Sidebar } from './side.tsx'

// As shared.test: the sidebar in OpenTUI's test renderer, its tree read without a DOM.
fakeDocument()
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

test("Labs: the sidebar's Factory row hidden until its lab is on (serve's loadout); the dialog's switch saves through links.set", async () => {
  let emit = (_: any) => {}
  const sent: Links[] = []
  syncLoadout({
    on: (fn) => ((emit = fn), () => true),
    setLoadout: async () => {},
    setLinks: async (v) => void sent.push(v),
  })
  const a = new Proxy(
    { wsAt: () => [], factory: { on: false, fv: 'floor', n: { needs: 0, gate: 0 }, open() {} } } as any,
    { get: (o, k) => o[k] ?? (() => undefined) },
  )
  let el: ReactNode,
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    el = Sidebar({
      behind: false,
      curHost: 'local',
      otherN: 0,
      needs: [],
      others: [],
      connecting: false,
      pinned: [],
      ugs: [],
      isLive: () => true,
      side: [],
      wsKey: null,
      projSel: null,
      flash: null,
      renaming: null,
      card: null,
      a,
    } as any)
    return <text>side</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      redraw()
      await s.renderOnce()
    })
  const factoryBtn = () =>
    all(el).some(
      (e) =>
        e.props.className === 'row work-row'
        && all(e.props.children).some((c) => c.props.children === t('factory.title')),
    )
  await settle()
  expect([lab('factory'), factoryBtn()]).toEqual([false, false])
  await act(async () => emit({ type: 'loadout', labs: ['factory'] }))
  await settle()
  expect([lab('factory'), factoryBtn()]).toEqual([true, true])

  const sw = () => all(Labs({ close() {} })).find((e) => e.props.name === 'lab-factory')!.props
  expect(sw().checked).toBe(true)
  await act(async () => sw().onChange({ target: { checked: false } }))
  await settle()
  expect([sent, lab('factory'), sw().checked, factoryBtn()]).toEqual([[{ labs: [] }], false, false, false])
  // A moved panel's copy of dock.json: the labs that the hosts follow too are read-only.
  await act(async () => emit({ type: 'loadout', labs: [], dockCopy: true }))
  const off = (name: string) => !!all(Labs({ close() {} })).find((e) => e.props.name === name)!.props.disabled
  expect([off('lab-tasks'), off('lab-factory')]).toEqual([true, false])
  await act(async () => emit({ type: 'loadout', labs: [] }))
  s.renderer.destroy()
})
