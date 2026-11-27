// Chat event delivery for the app's client (ws.ts over `duckdock serve`): see client/sync-cases.ts.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import { syncCases } from '../client/sync-cases.ts'
import { createWsClient } from '../client/ws.ts'
import { until } from '../test-hostd.ts'
import { spawnServe } from './serve-fixture.ts'

// serve on the test's hostd, its HOME elsewhere: no hosts file of the user's.
await syncCases(async (home) => {
  const uiHome = join(home, 'ui')
  mkdirSync(uiHome)
  const { DUCKDOCK_MOCK: _, ...env } = process.env
  const { p: serve, url } = await spawnServe({ ...env, HOME: uiHome, XDG_CONFIG_HOME: uiHome })
  const app = createWsClient(url)
  await app.ready
  return {
    name: 'app (ws.ts over serve)',
    host: 'local',
    client: app,
    up: () => app.connected() && !!app.hosts()[0]?.connected,
    down: async () => {
      app.disconnect()
      await until(() => !app.connected())
    },
    back: () => app.reconnect(),
    cut: () => (app.disconnect(), void setTimeout(app.reconnect, 100)), // after the reconnect that is finishing
    stop: async () => {
      app.disconnect()
      serve.kill('SIGKILL')
      await serve.exited
    },
  }
})
