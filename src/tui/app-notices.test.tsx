import { test } from 'bun:test'

import { createMockClient } from '../client/mock.ts'
import { HostError } from '../protocol.ts'
import { appHarness } from './app-harness.tsx'

// The TUI had its own error text for a failed act: a lost host's error stayed on the status line after the host was back.
test("a disconnected host's failed acts are one error, gone as the host connects", async () => {
  const base = createMockClient(),
    said = new Set<Parameters<typeof base.on>[0]>()
  let up = true
  const client: typeof base = {
    ...base,
    hosts: () => base.hosts().map((x) => (x.name === 'local' ? { ...x, connected: up } : x)),
    on: (fn) => {
      const off = base.on(fn)
      said.add(fn)
      return () => (said.delete(fn), off())
    },
    call: async (host, m, p) => {
      if (host === 'local' && !up) throw new HostError('disconnected', 'local is gone', 'local')
      return base.call(host, m, p)
    },
  }
  const turn = (on: boolean) => {
    up = on
    for (const fn of said) fn({ type: 'hosts', host: 'local' })
  }
  const h = await appHarness({ client })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.idle()
  turn(false)
  for (const n of ['✕ local is gone', '✕ local is gone ×2']) {
    await h.type('/remote')
    await h.keys('Enter')
    await h.until(n, (s) => s.includes(n))
  }
  turn(true)
  await h.until('no error', (s) => !s.includes('local is gone'))
})
