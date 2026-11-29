import { test } from 'bun:test'

import { createMockClient } from '../client/mock.ts'
import { fresh } from './app-harness.tsx'

// A workspace's details (w) on the mock, whose dev script listens on the workspace's port as hostd's host.ports sees
// it: the port line names the port, its process and its script; the script stopped, its own port again.
test("a running script's port shows in its workspace's details", async () => {
  const client = createMockClient()
  const w = client.hosts()[0]!.workspaces.find((x) => x.name === 'a3f9')!
  const h = await fresh({ client })
  await client.call('local', 'script.run', { workspace: w.id, name: 'dev' })
  await h.keys('Tab', 'w')
  await h.until('the listening port', (s) => s.includes(`port: :${w.port} node · script dev`), 12_000)
  await client.call('local', 'script.stop', { workspace: w.id, name: 'dev' })
  await h.until('its own port again', (s) => s.includes(`port: ${w.port} `), 12_000)
}, 30_000)
