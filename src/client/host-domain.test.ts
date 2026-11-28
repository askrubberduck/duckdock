import { afterEach, expect, test } from 'bun:test'

import { until } from '../test-hostd.ts'
import { createMockClient } from './mock.ts'
import { readSettings, scope } from './scope.ts'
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
