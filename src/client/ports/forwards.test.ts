import { afterEach, expect, test } from 'bun:test'

import { until } from '../../test-hostd.ts'
import { createMockClient } from '../mock.ts'
import { peekPorts, scope } from '../scope.ts'
import { connect, resetStore } from '../store.ts'
import { bindForwards } from './forwards.ts'
import { macUrl } from './loopback.ts'
import { portUrl } from './ports.ts'

afterEach(() => (bindForwards(undefined), resetStore()))

// The bug: a remote workspace port's forward (its Open or Copy) stayed till serve or the TUI exited, its local port
// taken after the server stopped. Over the mock: a port its host lists is held, its ports watched; the script stops,
// and the forward is given back by its id, the watch ends.
test('a workspace port forward is given back once its port stops listening', async () => {
  const c = createMockClient()
  connect(c)
  const freed: number[] = []
  bindForwards((id) => freed.push(id))
  const w = c
    .hosts()
    .find((h) => h.name === 'server-1')!
    .workspaces.find((x) => !x.archivedAt && x.port !== undefined)!
  await c.call('server-1', 'script.run', { workspace: w.id, name: 'dev' })
  await scope.emit('hosts.watch', { host: 'server-1', kind: 'ports' })
  await until(() => peekPorts('server-1', w.id).length > 0, 10_000)
  const p = peekPorts('server-1', w.id)[0]!
  const url = await macUrl(portUrl(p), 'server-1', async () => ({ port: 41000, id: 7 }))
  expect(url).toBe('http://127.0.0.1:41000/')
  expect(scope.read('portForwards').held).toEqual([{ host: 'server-1', port: p.port, id: 7 }])
  await scope.emit('hosts.unwatch', { host: 'server-1', kind: 'ports' })
  expect(scope.read('hosts').by['server-1']?.want.ports).toBe(1) // the held forward's own watch
  await c.call('server-1', 'script.stop', { workspace: w.id, name: 'dev' })
  await until(() => freed.length > 0, 20_000)
  expect(freed).toEqual([7]) // after two answers without its port
  expect(scope.read('portForwards')).toEqual({ held: [], drop: [] })
  await until(() => scope.read('hosts').by['server-1']?.want.ports === 0)
}, 40_000) // a ports poll every 5 s, two to drop
