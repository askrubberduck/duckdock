import { afterEach, expect, spyOn, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement, Fragment, useState } from 'react'

import { asProjectId } from '../ids.ts'
import { until } from '../test-hostd.ts'
import { readFactory, useBuildingViews, useFactoryList, useReady, useReviews } from './factory-reads.ts'
import { FAILS } from './host-domain.ts'
import { createMockClient } from './mock.ts'
import { scope } from './scope.ts'
import { connect, resetStore } from './store.ts'
import { FACTORY_FALLBACK_MS } from './ticket-lane.ts'
import { buildingIn } from './views.ts'

afterEach(resetStore)
const p1 = asProjectId('p1'),
  p2 = asProjectId('p2'),
  p3 = asProjectId('p3')

// The mock with its factory.list calls counted ("host project"), each host's first push (the mock's mark) spent.
async function mock() {
  const c = createMockClient()
  await c.call('local', 'factory.list', { project: p1 })
  await c.call('server-1', 'factory.list', { project: p2 })
  const reads: string[] = [],
    call = c.call
  let fail = false
  c.call = ((host, method, params) => {
    if (method === 'factory.reviews' || method === 'factory.ready')
      reads.push(`${method} ${host} ${(params as { key: string }).key}`)
    if (method !== 'factory.list') return call(host, method, params)
    reads.push(`${host} ${(params as { project?: string }).project ?? ''}`)
    return fail ? Promise.reject(new Error('boom')) : call(host, method, params)
  }) as typeof c.call
  connect(c)
  return { c, reads, failing: (on: boolean) => void (fail = on) }
}
const answer = (host: string, project: string) => scope.read('hosts').by[host]?.reads[`factory/${project}`]
const n = (reads: string[], x: string) => reads.filter((r) => r === x).length

// One copy of a project's factory.list for every reader (the human, 2026-11-29): two readers and the views read it
// once on one timer; a push re-reads only its host's lists; each answer goes through feed, so the views see the build.
test('readers of one list share one read and one timer, and a push re-reads only its host', async () => {
  const { c, reads } = await mock()
  const timers = spyOn(globalThis, 'setInterval')
  const fallbacks = () => timers.mock.calls.filter((x) => x[1] === FACTORY_FALLBACK_MS).length
  const Reader = ({ host, project }: { host: string; project: typeof p1 }) => (useFactoryList(c, host, project), null)
  const Views = () => (useBuildingViews(c), null)
  let showViews = (_: boolean) => {}
  const Host = () => {
    const [views, setViews] = useState(false)
    showViews = setViews
    return createElement(
      Fragment,
      null,
      createElement(Reader, { host: 'local', project: p1 }),
      createElement(Reader, { host: 'local', project: p1 }),
      createElement(Reader, { host: 'server-1', project: p2 }),
      views && createElement(Views),
    )
  }
  const s = await act(() => testRender(createElement(Host), { width: 20, height: 2 }))
  try {
    await until(() => answer('local', 'p1')?.v && answer('server-1', 'p2')?.v, 5000, 'both lists')
    expect([n(reads, 'local p1'), n(reads, 'server-1 p2'), fallbacks()]).toEqual([1, 1, 2])
    // the answer went through feed: the views know the project's build and declare its list, read no more
    expect(buildingIn()).toContainEqual({ host: 'local', project: p1 })
    await act(async () => showViews(true))
    expect([n(reads, 'local p1'), fallbacks()]).toEqual([1, 3]) // the third: the views' own look at buildingIn

    // server-1's line changes: its push re-reads server-1's list alone
    await c.call('server-1', 'factory.halt', { project: p2, on: true })
    await until(() => n(reads, 'server-1 p2') === 2, 5000, "server-1's read again")
    await until(() => answer('server-1', 'p2')?.v?.halted[p2], 5000, 'the halt shown')
    expect(n(reads, 'local p1')).toBe(1)
  } finally {
    act(() => s.renderer.destroy())
    timers.mockRestore()
  }
})

// #831 (the human): a failed read keeps the list beside its error till FAILS in a row; a drop clears it, and its
// return reads it again.
test('a failure keeps the list till FAILS, a host drop clears it and its return reads it again', async () => {
  const { c, reads, failing } = await mock()
  const Reader = () => (useFactoryList(c, 'local', p1), null)
  const s = await act(() => testRender(createElement(Reader), { width: 20, height: 2 }))
  try {
    await until(() => answer('local', 'p1')?.v, 5000, 'the list')
    failing(true)
    await readFactory(c.call, 'local', p1).catch(() => {})
    expect(answer('local', 'p1')).toMatchObject({ err: 'boom', fails: 1 })
    expect(answer('local', 'p1')?.v?.items.length).toBeGreaterThan(0)
    for (let i = 1; i < FAILS; i++) await readFactory(c.call, 'local', p1).catch(() => {})
    expect(answer('local', 'p1')?.v).toBeNull()
    failing(false)
    await readFactory(c.call, 'local', p1)
    expect(answer('local', 'p1')?.v).not.toBeNull()

    const h = c.hosts().find((x) => x.name === 'local')!
    await scope.emit('hosts.snapshot', { host: { ...h, connected: false }, at: Date.now() })
    expect(answer('local', 'p1')).toMatchObject({ v: null, err: 'local is disconnected' })
    const before = n(reads, 'local p1')
    await scope.emit('hosts.snapshot', { host: { ...h, connected: true }, at: Date.now() })
    await until(() => answer('local', 'p1')?.v, 5000, 'the list again')
    expect(n(reads, 'local p1')).toBe(before + 1)
  } finally {
    act(() => s.renderer.destroy())
  }
})

// A list wanted before its host first connects (the app starting) is read again once the host is up: the read sent
// before failed, and the 30 s tick or a push would come late.
test("a list asked before its host's first connect is read again as it connects", async () => {
  const { c, reads } = await mock()
  const Reader = () => (useFactoryList(c, 'late', p1), null)
  const s = await act(() => testRender(createElement(Reader), { width: 20, height: 2 }))
  try {
    await until(() => n(reads, 'late p1') === 1, 5000, 'the first read')
    const h = c.hosts().find((x) => x.name === 'local')!
    await scope.emit('hosts.snapshot', { host: { ...h, name: 'late', connected: true }, at: Date.now() })
    await until(() => n(reads, 'late p1') === 2, 5000, 'the read on connect')
  } finally {
    act(() => s.renderer.destroy())
  }
})

// One copy of a run's review rounds and a key's readiness for every reader (the human, 2026-11-29): reviews at open and
// on their key's one FACTORY_FALLBACK_MS timer, readiness at open and on its own project's push alone.
test("readers of a run's reviews share one read and timer; readiness reads again on its project's push alone", async () => {
  const { c, reads } = await mock()
  const timers = spyOn(globalThis, 'setInterval')
  const fallbacks = () => timers.mock.calls.filter((x) => x[1] === FACTORY_FALLBACK_MS).length
  const run = { project: p1, key: 'ENG-160', run: 1 }
  const Reviews = () => (useReviews(c, 'local', run), null)
  const Ready = () => (useReady(c, 'local', p1, 'ENG-142'), null)
  const Host = () => createElement(Fragment, null, createElement(Reviews), createElement(Reviews), createElement(Ready))
  const s = await act(() => testRender(createElement(Host), { width: 20, height: 2 }))
  const reviews = () => scope.read('hosts').by.local?.reads['reviews/p1/ENG-160/1']
  const ready = () => scope.read('hosts').by.local?.reads['ready/p1/ENG-142']
  try {
    await until(() => reviews()?.v && ready()?.v, 5000, 'both reads')
    expect([n(reads, 'factory.reviews local ENG-160'), n(reads, 'factory.ready local ENG-142')]).toEqual([1, 1])
    expect(reviews()?.v?.length).toBeGreaterThan(0)
    expect(fallbacks()).toBe(1) // the reviews' timer; readiness has none
    const tick = timers.mock.calls.find((x) => x[1] === FACTORY_FALLBACK_MS)![0] as () => void
    tick()
    await until(() => n(reads, 'factory.reviews local ENG-160') === 2, 5000, 'the reviews on their timer')

    // another project's push on local leaves readiness as it is (a push's readers read as it lands); its own
    // project's push reads it again
    const pushes: string[] = []
    c.on((u) => void (u.type === 'factory' && pushes.push(`${u.host} ${u.project}`)))
    await c.call('local', 'factory.halt', { project: p3, on: true })
    expect(pushes).toEqual(['local p3'])
    expect(n(reads, 'factory.ready local ENG-142')).toBe(1)
    await c.call('local', 'factory.halt', { project: p1, on: true })
    await until(() => n(reads, 'factory.ready local ENG-142') === 2, 5000, 'the readiness on its push')
    expect(n(reads, 'factory.reviews local ENG-160')).toBe(2) // no push reads the reviews
  } finally {
    act(() => s.renderer.destroy())
    timers.mockRestore()
  }
})
