import { afterEach, expect, jest, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement } from 'react'

import { asProjectId } from '../ids.ts'
import type { Session } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { FAILS } from './host-domain.ts'
import { createMockClient, mockLimits } from './mock.ts'
import {
  loadStatus,
  loadUsage,
  modelsOf,
  peekModels,
  peekStatus,
  readKitLib,
  readKits,
  needStatus,
  readSettings,
  scope,
  usePageRead,
} from './scope.ts'
import { connect, key, resetStore, see, select, sessionOf, state, versionOf } from './store.ts'
import type { HostState } from './types.ts'

afterEach(resetStore)
// A host whole as a client says it, up or down: the hosts domain's link follows it.
const link = (name: string, connected: boolean, at: number, h?: HostState) =>
  scope.emit('hosts.snapshot', {
    host: { ...(h ?? { name, projects: [], workspaces: [], sessions: [] }), connected },
    at,
  })

// The hosts domain over the mock: two readers of one host share one host.system poll. A drop (the human, 2026-11-28)
// clears the load, keeps its readers, and drops an answer that comes after it; its reads' answers stay, marked down
// (the human, 2026-11-30: a down host's pages show its last answers). Back up, one poll again and hostd's history, and
// needStatus reads the kept status again: its answer replaces the mark.
test('two readers share one poll; a drop clears the load and keeps the answers marked down till a read', async () => {
  const c = createMockClient()
  const calls: string[] = []
  const call = c.call
  c.call = ((host, method, params) => (calls.push(`${host} ${method}`), call(host, method, params))) as typeof c.call
  connect(c)
  const box = () => scope.read('hosts').by.local!
  expect(box().up).toBe(true)

  await scope.emit('hosts.watch', { host: 'local', kind: 'system' })
  await scope.emit('hosts.watch', { host: 'local', kind: 'system' })
  await until(() => !!box().system)
  expect(calls.filter((x) => x === 'local host.system')).toHaveLength(1)

  const settings = await readSettings(c.call, 'local'),
    status = await loadStatus(c.call, 'local')
  const late = readSettings(c.call, 'local')
  await link('local', false, 2, c.hosts()[0])
  expect(box()).toMatchObject({ system: null, load: [], downSince: 2, want: { system: 2 } })
  // a page shows the last answers and the host down, not a load that never ends
  expect(box().reads.status).toMatchObject({ v: status, err: 'local is disconnected' })
  expect(box().reads.settings).toMatchObject({ v: settings, err: 'local is disconnected' })
  await late
  expect(box().reads.settings?.err).toBe('local is disconnected') // it landed nowhere
  // a render on a host that dropped asks it no listing, so it can never loop on its failures
  for (let i = 0; i < 3; i++) modelsOf(c.call, 'local', 'claude')
  expect(calls.filter((x) => x === 'local agent.models')).toHaveLength(0)

  await link('local', true, 3, c.hosts()[0])
  await until(() => !!box().system)
  expect(box().downSince).toBe(0)
  expect(calls.filter((x) => x === 'local host.system')).toHaveLength(2)
  expect(box().reads.status).toMatchObject({ v: status, err: 'local is disconnected' }) // stale till a read lands
  needStatus(c.call, 'local')
  await until(() => !box().reads.status?.err)
  expect(box().reads.status?.stale).toBe(false)
  expect(calls.filter((x) => x === 'local host.status')).toHaveLength(2)
})

// A page's read (usePageRead): a down host's last answer with the down text; back up, the kept one shows no more (it
// would show as live, its form on), the read again's failure shows alone, and its next answer shows.
test("a page shows a down host's last answer marked down, and back up only a read after the return", async () => {
  const c = createMockClient()
  let fail = false
  const call = ((h, m, p) => (fail ? Promise.reject(new Error('boom')) : c.call(h, m, p))) as typeof c.call
  connect(c)
  let shown = { v: null as unknown, err: '', reload: async () => {} }
  const Reader = () => ((shown = usePageRead(call, 'local', 'settings')), null)
  const s = await act(() => testRender(createElement(Reader), { width: 20, height: 2 }))
  try {
    await until(() => !!shown.v, 5000, 'the settings')
    const before = shown.v
    await act(() => link('local', false, 2, c.hosts()[0]))
    expect(shown).toMatchObject({ v: before, err: 'local is disconnected' })
    fail = true
    await act(() => link('local', true, 3, c.hosts()[0])) // its return reads again: it fails
    await until(() => shown.err === 'boom', 5000, 'the failure')
    expect(shown.v).toBeNull()
    fail = false
    await act(() => shown.reload())
    expect(shown).toMatchObject({ v: before, err: '' })
  } finally {
    act(() => s.renderer.destroy())
  }
})

// host.status in the hosts domain: a refresh asks hostd to look again and keeps the known status until it answers
// (no flicker); a failed read keeps it beside its error, till FAILS in a row drop it (the human, 2026-11-28).
test('a status refresh and a failed read keep the known status, FAILS failures drop it', async () => {
  const c = createMockClient()
  const asked: unknown[] = []
  let answer = (_: unknown) => {},
    fail = (_: Error) => {}
  const call = ((_h: string, _m: string, p: unknown) => (
    asked.push(p),
    new Promise((r, j) => ((answer = r as (_: unknown) => void), (fail = j)))
  )) as typeof c.call
  void loadStatus(call, 'box')
  expect(peekStatus('box')).toBeUndefined()
  answer(await c.call('local', 'host.status', {}))
  await until(() => !!peekStatus('box'))
  const known = peekStatus('box')
  const again = loadStatus(call, 'box', true)
  expect(peekStatus('box')).toBe(known)
  fail(new Error('box is disconnected'))
  await again.catch(() => {})
  expect(peekStatus('box')).toBe(known)
  expect(scope.read('hosts').by.box!.reads.status?.err).toBe('box is disconnected')
  expect(asked).toEqual([{}, { refresh: true }])
  for (let i = 1; i < FAILS; i++) {
    const r = loadStatus(call, 'box')
    fail(new Error('box is disconnected'))
    await r.catch(() => {})
  }
  expect(peekStatus('box')).toBeUndefined()
})

// agent.usage in the hosts domain (the human, 2026-11-28: as the app had it): an empty or failed reading of the same
// account keeps the last good one shown; another account's shows at once.
test('a usage reading that is empty or failed keeps the last good one of its account', async () => {
  const c = createMockClient()
  connect(c)
  const good = await loadUsage(c.call, 'local', 'claude')
  expect(good.windows.length).toBeGreaterThan(0)
  const shown = () => scope.read('hosts').by.local!.usage.claude
  await scope.emit('hosts.usage', {
    host: 'local',
    agent: 'claude',
    u: { windows: [], fetchedAt: Date.now() },
    at: Date.now(),
  })
  expect(shown()).toBe(good)
  await loadUsage((() => Promise.reject(new Error('local is disconnected'))) as never, 'local', 'claude')
  expect(shown()).toBe(good)
  const other = { windows: [], fetchedAt: Date.now(), account: { id: 'someone-else' } }
  await scope.emit('hosts.usage', { host: 'local', agent: 'claude', u: other as never, at: Date.now() })
  expect(shown()).toEqual(other as never)
})

// A listing under way is state, so a subscriber hears it (no store bridge): the ask marks it, the answer clears it.
test('a listing read marks its entry under way, and its answer clears the mark', async () => {
  const c = createMockClient()
  connect(c)
  const l = () => scope.read('hosts').by.local?.models['claude/']
  expect(modelsOf(c.call, 'local', 'claude')).toEqual([])
  expect(peekModels('local', 'claude')).toBeNull() // under way in the same render, before its mark lands
  await until(() => !!l()?.asking)
  await until(() => !!l()?.models)
  expect(l()?.asking).toBeUndefined()
  expect(peekModels('local', 'claude')?.models.length).toBeGreaterThan(0)
})

// The kits in the hosts domain (#831's rule, the human 2026-11-28): the library on its source and a host's kits are
// that host's answers. A failed library read keeps it beside its error, FAILS in a row drop it; a drop keeps both,
// the library marked down (kit-reads.ts shows a down source's down text, not its library).
test('a kit library read that fails keeps it till FAILS, and a host drop keeps its kits and library', async () => {
  const c = createMockClient()
  // its own host name: a kits page another file left mounted may still answer for local
  const call = ((_h: string, m: never, p: never) => c.call('local', m, p)) as typeof c.call
  const lib = await readKitLib(call, 'kitsrc')
  await readKits(call, 'kitsrc')
  const box = () => scope.read('hosts').by.kitsrc!
  expect(box().reads.kitLib?.v).toEqual(lib)
  expect(box().reads.kits?.v).not.toBeNull()
  const refuse = (() => Promise.reject(new Error('refused'))) as never
  await readKitLib(refuse, 'kitsrc').catch(() => {})
  expect(box()).toMatchObject({ reads: { kitLib: { v: lib, err: 'refused' } } })
  for (let i = 1; i < FAILS; i++) await readKitLib(refuse, 'kitsrc').catch(() => {})
  expect(box().reads.kitLib?.v).toBeNull()
  const kept = await readKitLib(call, 'kitsrc')
  await link('kitsrc', true, 1)
  await link('kitsrc', false, 2)
  expect(box()).toMatchObject({
    reads: { kits: { v: expect.anything(), err: '' }, kitLib: { v: kept, err: 'kitsrc is disconnected' } },
  })
  // a host first seen down says so too (host-state review r1: its entry started as BLANK, already down)
  await link('never', false, 3)
  expect(scope.read('hosts').by.never).toMatchObject({
    reads: { status: { err: 'never is disconnected' } },
    downSince: 0,
  })
})

// Host rows in the hosts domain, their one owner, over the mock: a snapshot read before an update stays as it was
// (frozen: no torn read), and a row's update moves the tree only when the sidebar's part of it moved, else its row:k
// alone (the open chat's replies, read as they come).
test('host rows: a snapshot never changes after an update; a row-only change moves its row alone', async () => {
  const speed = mockLimits.speed
  mockLimits.speed = 10
  try {
    const c = createMockClient()
    connect(c)
    const ws = await c.call('local', 'workspace.create', { project: asProjectId('p1'), mode: 'worktree' })
    const { id } = await c.call('local', 'session.create', { workspace: ws.id, agent: 'claude' })
    const k = key('local', id)
    await until(() => sessionOf(k))
    select(k)
    see(k)
    const h0 = state.hosts.find((h) => h.name === 'local')!,
      json = JSON.stringify(h0)
    expect(Object.isFrozen(h0.sessions)).toBe(true)
    const tree = () => versionOf((s) => s === 'tree')
    let last = sessionOf(k)!,
      t0 = tree()
    const moves: { fields: string[]; tree: boolean }[] = []
    c.on((u) => {
      if (u.type !== 'hosts') return
      const now = sessionOf(k)
      if (u.change && 'session' in u.change && u.change.session.id === id && now) {
        const fields = Object.keys({ ...last, ...now }).filter(
          (f) => JSON.stringify(last[f as keyof Session]) !== JSON.stringify(now[f as keyof Session]),
        )
        moves.push({ fields, tree: tree() !== t0 })
        last = now
      }
      t0 = tree()
    })
    await c.call('local', 'session.send', { session: id, text: 'hello there' })
    await until(() => sessionOf(k)?.status === 'idle' && moves.some((m) => m.fields.includes('said')))
    const rowOnly = ['said', 'lastSeq', 'replySeq', 'context', 'suggestion']
    expect(moves.filter((m) => m.fields.includes('status')).every((m) => m.tree)).toBe(true)
    const own = moves.filter((m) => m.fields.length && m.fields.every((f) => rowOnly.includes(f)))
    expect(own.length).toBeGreaterThan(0)
    expect(own.filter((m) => m.tree)).toEqual([])
    expect(JSON.stringify(h0)).toBe(json)
    expect(state.hosts.find((h) => h.name === 'local')).not.toBe(h0)
  } finally {
    mockLimits.speed = speed
  }
})

// A drop (the mock's server-1, every 60 s for 8 s): connected off and downSince on its snapshot, its rows kept (#831);
// back, downSince goes. Its answers kept, marked down: the first test.
test('a host drop keeps its rows and sets downSince; back, downSince goes', () => {
  jest.useFakeTimers()
  try {
    const c = createMockClient()
    connect(c)
    const s1 = () => state.hosts.find((h) => h.name === 'server-1')!,
      rows = s1().sessions.length
    expect(rows).toBeGreaterThan(0)
    jest.advanceTimersByTime(60_000)
    expect(s1()).toMatchObject({ connected: false, downSince: Date.now() })
    expect(s1().sessions.length).toBe(rows)
    expect(scope.read('hosts').by['server-1']!.reads.status?.err).toBe('server-1 is disconnected')
    jest.advanceTimersByTime(8000)
    expect(s1().connected).toBe(true)
    expect(s1().downSince).toBeUndefined()
  } finally {
    jest.useRealTimers()
  }
})

// A hub's members in the hosts domain (the human, 2026-11-29: as system): two readers share one host.info poll; a
// failed read keeps the last members beside its error; a drop clears them.
test('two hub readers share one host.info poll; a failure keeps the members, a drop clears them', async () => {
  const c = createMockClient()
  const calls: string[] = []
  const call = c.call
  c.call = ((host, method, params) => (calls.push(`${host} ${method}`), call(host, method, params))) as typeof c.call
  connect(c)
  const box = () => scope.read('hosts').by.local!
  await scope.emit('hosts.watch', { host: 'local', kind: 'hub' })
  await scope.emit('hosts.watch', { host: 'local', kind: 'hub' })
  await until(() => !!box().hub)
  expect(calls.filter((x) => x === 'local host.info')).toHaveLength(1)
  const known = box().hub
  await scope.emit('hosts.hub', { host: 'local', err: 'refused' }) // the poll's failed read
  expect(box()).toMatchObject({ hub: known, hubErr: 'refused' })
  await link('local', false, 2, c.hosts()[0])
  expect(box()).toMatchObject({ hub: null, hubErr: '' })
})
