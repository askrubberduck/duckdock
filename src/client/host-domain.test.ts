import { afterEach, expect, test } from 'bun:test'

import { until } from '../test-hostd.ts'
import { FAILS } from './host-domain.ts'
import { createMockClient } from './mock.ts'
import {
  loadStatus,
  loadUsage,
  modelsOf,
  peekModels,
  peekStatus,
  readKitLib,
  readKits,
  readSettings,
  scope,
} from './scope.ts'
import { connect, resetStore } from './store.ts'

afterEach(resetStore)

// The hosts domain over the mock: two readers of one host share one host.system poll. A drop (the human, 2026-11-28)
// clears the load and every answer of the host, keeps its readers, and drops an answer that comes after it; back up,
// one poll again and a fresh history.
test('two readers share one poll, and a drop clears the load and the answers until the host is back', async () => {
  const c = createMockClient()
  const calls: string[] = []
  const call = c.call
  c.call = ((host, method, params) => (calls.push(`${host} ${method}`), call(host, method, params))) as typeof c.call
  connect(c)
  const box = () => scope.read('hosts').by.local!
  expect(box().up).toBe(true)

  await scope.emit('hosts.watch', { host: 'local', kind: 'system' })
  await scope.emit('hosts.watch', { host: 'local', kind: 'system' })
  await until(() => box().system.length === 1)
  expect(calls.filter((x) => x === 'local host.system')).toHaveLength(1)

  await readSettings(c.call, 'local')
  await loadStatus(c.call, 'local')
  const late = readSettings(c.call, 'local')
  await scope.emit('hosts.seen', { hosts: [{ name: 'local', up: false }], at: 2 })
  expect(box()).toMatchObject({ system: [], downSince: 2, want: { system: 2 }, settings: null, status: null })
  expect(box().statusErr).toBe('local is disconnected') // a page shows the host down, not a load that never ends
  await late
  expect(box().settings).toBeNull()
  // a render on a host that dropped asks it no listing, so it can never loop on its failures
  for (let i = 0; i < 3; i++) modelsOf(c.call, 'local', 'claude')
  expect(calls.filter((x) => x === 'local agent.models')).toHaveLength(0)

  await scope.emit('hosts.seen', { hosts: [{ name: 'local', up: true }], at: 3 })
  await until(() => box().system.length === 1)
  expect(box().downSince).toBe(0)
  expect(calls.filter((x) => x === 'local host.system')).toHaveLength(2)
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
    new Promise((r, j) => ((answer = r), (fail = j)))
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
  expect(scope.read('hosts').by.box!.statusErr).toBe('box is disconnected')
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
// that host's answers. A failed library read keeps it beside its error, FAILS in a row drop it; a drop drops both.
test('a kit library read that fails keeps it till FAILS, and a host drop drops its kits and library', async () => {
  const c = createMockClient()
  // its own host name: a kits page another file left mounted may still answer for local
  const call = ((_h: string, m: never, p: never) => c.call('local', m, p)) as typeof c.call
  const lib = await readKitLib(call, 'kitsrc')
  await readKits(call, 'kitsrc')
  const box = () => scope.read('hosts').by.kitsrc!
  expect(box().kitLib).toEqual(lib)
  expect(box().kits).not.toBeNull()
  const refuse = (() => Promise.reject(new Error('refused'))) as never
  await readKitLib(refuse, 'kitsrc').catch(() => {})
  expect(box()).toMatchObject({ kitLib: lib, kitLibErr: 'refused' })
  for (let i = 1; i < FAILS; i++) await readKitLib(refuse, 'kitsrc').catch(() => {})
  expect(box().kitLib).toBeNull()
  await readKitLib(call, 'kitsrc')
  await scope.emit('hosts.seen', { hosts: [{ name: 'kitsrc', up: true }], at: 1 })
  await scope.emit('hosts.seen', { hosts: [{ name: 'kitsrc', up: false }], at: 2 })
  expect(box()).toMatchObject({ kits: null, kitLib: null, kitLibErr: 'kitsrc is disconnected' })
})
