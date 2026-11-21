import { expect, test } from 'bun:test'

import { createMockClient } from '../client/mock.ts'
import { appHarness } from './app-harness.tsx'

// The host popup's install runs hidden (client/installs.ts), no suspend: its row spins; failed, ⏎ on its row opens the
// log popup (no filter line), whose r runs it hidden again.
test('host popup: install spins in its row; failed, its row opens the log, r retries', async () => {
  const runs: string[] = []
  let end = (_: number) => {}
  const base = createMockClient()
  const client = {
    ...base,
    hidden: (host: string, _: string[], onData: (s: string) => void) => (
      runs.push(host),
      onData('downloading graphifyy\nerror: no uv\n'),
      new Promise<number>((r) => (end = r))
    ),
  }
  const h = await appHarness({ client })
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('Tab', 'H')
  await h.until('the install row', (s) => s.includes('install graphify'))
  await h.type('graphify')
  await h.keys('Enter')
  await h.until('its spinner', (s) => s.includes('installing graphify…'))
  end(1)
  await h.until('its failure', (s) => /✕ graphify on \S+: install failed \(exit 1\)/.test(s))
  await h.keys('Enter')
  const log = await h.until('the log', (s) => s.includes('Install log: graphify on') && s.includes('error: no uv'))
  expect(log).toContain('r retry')
  expect(log).not.toContain('graphify▏') // no filter line
  await h.keys('r')
  await h.until('its spinner again', (s) => s.includes('installing graphify…'))
  expect(runs.length).toBe(2)
})
