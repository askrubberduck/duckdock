import { afterEach, expect, test } from 'bun:test'

import { mockInstall } from '../client/mock.ts'
import { appHarness } from './app-harness.tsx'

const run0 = mockInstall.run
afterEach(() => void (mockInstall.run = run0))

// The host popup's install is an op of the host's queue (client/installs/installs.ts), no suspend: its row spins; failed, ⏎ on its row opens the
// log popup (no filter line), whose r runs it hidden again.
test('host popup: install spins in its row; failed, its row opens the log, r retries', async () => {
  const runs: string[] = []
  let end = (_: number) => {}
  mockInstall.run = (host, _, say) => (
    runs.push(host),
    say('downloading graphifyy\nerror: no uv\n'),
    new Promise<number>((r) => (end = r))
  )
  const h = await appHarness()
  await h.until('the workspaces', (s) => s.includes('Request logging'))
  await h.keys('Tab', 'H')
  await h.until('the host popup', (s) => s.includes('── Host ──'))
  await h.type('graphify')
  await h.until('the install row', (s) => s.includes('graphify  — ↓')) // a missing tool, as the app's Version
  await h.keys('Enter')
  await h.until('its spinner', (s) => s.includes('installing graphify…'))
  end(1)
  await h.until('its failure', (s) => /graphify {2}— ! {2}graphify on \S+: install failed \(exit 1\)/.test(s))
  await h.keys('Enter')
  const log = await h.until('the log', (s) => s.includes('Install log: graphify on') && s.includes('error: no uv'))
  expect(log).toContain('r retry')
  expect(log).not.toContain('graphify▏') // no filter line
  await h.keys('r')
  await h.until('its spinner again', (s) => s.includes('installing graphify…'))
  expect(runs.length).toBe(2)
})
