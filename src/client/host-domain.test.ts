import { afterEach, expect, test } from 'bun:test'

import { until } from '../test-hostd.ts'
import { createMockClient } from './mock.ts'
import { loadStatus, loadUsage, peekStatus, readSettings, scope } from './scope.ts'
import { connect, resetStore } from './store.ts'

afterEach(resetStore)

// The hosts domain over the mock: two readers of one host share one host.system poll; a drop clears its load and
// keeps its readers and the host's settings last read; back up, one poll again and a fresh history.
test('two readers share one poll, and a drop clears the load, not the settings, until the host is back', async () => {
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

  const v = await readSettings(c.call, 'local')
  await scope.emit('hosts.seen', { hosts: [{ name: 'local', up: false }], at: 2 })
  expect(box()).toMatchObject({ system: [], downSince: 2, want: { system: 2 } })
  expect(box().settings).toEqual(v)

  await scope.emit('hosts.seen', { hosts: [{ name: 'local', up: true }], at: 3 })
  await until(() => box().system.length === 1)
  expect(box().downSince).toBe(0)
  expect(calls.filter((x) => x === 'local host.system')).toHaveLength(2)
})

// host.status in the hosts domain: a refresh asks hostd to look again and keeps the known status until it answers
// (no flicker); a failed read keeps it too, beside its error.
test('a status refresh and a failed read keep the known status', async () => {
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
})

// agent.usage in the hosts domain (the human, 2026-11-28: as the app had it): an empty or failed reading of the same
// account keeps the last good one shown; another account's shows at once.
test('a usage reading that is empty or failed keeps the last good one of its account', async () => {
  const c = createMockClient()
  connect(c)
  const good = await loadUsage(c.call, 'local', 'claude')
  expect(good.windows.length).toBeGreaterThan(0)
  const shown = () => scope.read('hosts').by.local!.usage.claude
  await scope.emit('hosts.usage', { host: 'local', agent: 'claude', u: { windows: [], fetchedAt: Date.now() } })
  expect(shown()).toBe(good)
  await loadUsage((() => Promise.reject(new Error('local is disconnected'))) as never, 'local', 'claude')
  expect(shown()).toBe(good)
  const other = { windows: [], fetchedAt: Date.now(), account: { id: 'someone-else' } }
  await scope.emit('hosts.usage', { host: 'local', agent: 'claude', u: other as never })
  expect(shown()).toEqual(other as never)
})
