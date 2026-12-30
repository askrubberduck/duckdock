import { afterEach, expect, test } from 'bun:test'

import { until } from '../../test-hostd.ts'
import { createMockClient } from '../mock.ts'
import { scope, waitPort } from '../scope.ts'
import { connect, resetStore } from '../store.ts'

afterEach(resetStore)

// A script this client starts, over the mock (its dev script listens on the workspace's port, as hostd's host.ports
// sees it): its host's ports are watched while the wait lasts, the port lands in heard once, and the watch ends.
test('a started script that listens is heard once, and its ports watch ends with the wait', async () => {
  const c = createMockClient()
  connect(c)
  const w = c.hosts()[0]!.workspaces.find((x) => !x.archivedAt && x.port !== undefined)!
  await c.call('local', 'script.run', { workspace: w.id, name: 'dev' }) // listening at once in the mock
  await waitPort('local', w.id, 'dev')
  expect(scope.read('hosts').by.local?.want.ports).toBe(1)
  await until(() => scope.read('scriptPorts').heard.length > 0, 10_000)
  expect(scope.read('scriptPorts').heard).toEqual([
    { host: 'local', name: 'dev', port: expect.objectContaining({ workspace: w.id, port: w.port, script: 'dev' }) },
  ])
  expect(scope.read('scriptPorts').waits).toEqual({})
  await until(() => scope.read('hosts').by.local?.want.ports === 0)
  await scope.emit('scriptPorts.said', { n: 1 })
  expect(scope.read('scriptPorts').heard).toEqual([])
  await c.call('local', 'script.stop', { workspace: w.id, name: 'dev' })
})
