import { expect, jest, test } from 'bun:test'

import type { Notice } from '../client/store.ts'
import type { Client, ClientUpdate } from '../client/types.ts'
import { asWorkspaceId } from '../ids.ts'
import { notices, shown, sync } from './notices.ts'

const n = (id: number, text: string, level: Notice['level'] = 'info', count = 1): Notice => ({
  id,
  text,
  level,
  ts: id,
  count,
})

test("the newest three of the store's notices are shown; one the store dropped stays in the history", () => {
  let l = sync([], [n(1, 'a'), n(2, 'boom', 'error'), n(3, 'b'), n(4, 'c')])
  expect(shown(l).map((x) => x.id)).toEqual([2, 3, 4])
  l = sync(l, [n(2, 'boom', 'error', 2), n(4, 'c')]) // 1 and 3 expired, 2 repeated
  expect(shown(l).map((x) => [x.id, x.count])).toEqual([
    [2, 2],
    [4, 1],
  ])
  expect(l.map((x) => [x.id, !!x.gone])).toEqual([
    [1, true],
    [2, false],
    [3, true],
    [4, false],
  ])
})

test("serve going away is the banner's, not a toast", () => {
  expect(
    shown(sync([], [{ ...n(1, 'serve is disconnected', 'error'), offline: true }, n(2, 'boom', 'error')])).map(
      (x) => x.id,
    ),
  ).toEqual([2])
})

test("a notice is in the log at once, not only after the store's next frame (a render in between showed no toast)", async () => {
  const { dismiss, notify } = await import('../client/store.ts')
  const { notices } = await import('./notices.ts')
  const id = notify('✕ login failed')
  expect(shown(notices()).map((x) => x.text)).toContain('login failed')
  dismiss(id) // the store is shared with the other test files
})

test('calls on a down host count on one toast, which goes when the host is back', async () => {
  const { connect, notifyError, state } = await import('../client/store.ts')
  const { HostError } = await import('../protocol.ts')
  let up = false
  const fns = new Set<(u: ClientUpdate) => void>()
  const client = {
    hosts: () => [{ name: 'box', connected: up, projects: [], workspaces: [], sessions: [] }],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async () => [],
  } as unknown as Client
  const hosts = () => fns.forEach((fn) => fn({ type: 'hosts' }))
  state.notices = []
  connect(client)
  hosts()
  for (let i = 0; i < 3; i++) notifyError(new HostError('disconnected', 'box is disconnected', 'box'))
  await Bun.sleep(0)
  expect(shown(notices()).map((x) => [x.text, x.count])).toEqual([['box is disconnected', 3]])
  up = true
  hosts()
  await Bun.sleep(0)
  hosts()
  expect(shown(notices())).toEqual([])
})

test('an action error goes after 15 s; hover holds it', async () => {
  const { hold, notify, state } = await import('../client/store.ts')
  jest.useFakeTimers()
  try {
    state.notices = []
    const a = notify('✕ push failed'),
      b = notify('✕ merge failed')
    hold(b, true)
    jest.advanceTimersByTime(15_100)
    expect(state.notices.map((x) => x.id)).toEqual([b])
    hold(b, false)
    jest.advanceTimersByTime(15_100)
    expect(state.notices.map((x) => x.id)).not.toContain(a)
    expect(state.notices).toEqual([])
  } finally {
    jest.useRealTimers()
  }
})

test("a workspace's notice stays while the workspace is listed and goes with it", async () => {
  const { connect, state } = await import('../client/store.ts')
  let workspaces = [{ id: 'w1', name: 'w1' }]
  const fns = new Set<(u: ClientUpdate) => void>()
  const client = {
    hosts: () => [{ name: 'box', connected: true, projects: [], workspaces, sessions: [] }],
    on: (fn: (u: ClientUpdate) => void) => (fns.add(fn), () => void fns.delete(fn)),
    call: async () => [],
  } as unknown as Client
  const send = (u: ClientUpdate) => fns.forEach((fn) => fn(u))
  state.notices = []
  connect(client)
  send({ type: 'hosts' })
  send({ type: 'notice', host: 'box', workspace: asWorkspaceId('w1'), text: '✕ w1: files not copied: .env' })
  await Bun.sleep(0)
  send({ type: 'hosts' })
  expect(shown(notices()).map((x) => x.text)).toEqual(['w1: files not copied: .env'])
  workspaces = []
  send({ type: 'hosts' })
  await Bun.sleep(0)
  send({ type: 'hosts' })
  expect(shown(notices())).toEqual([])
})
