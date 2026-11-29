import { afterAll, afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement } from 'react'

import { until } from '../test-hostd.ts'
import { useArtifacts } from './artifacts.ts'
import { createMockClient } from './mock.ts'
import { mockLimits } from './mock/seed.ts'
import { scope } from './scope.ts'
import { connect, resetStore } from './store.ts'

afterEach(resetStore)
const speed = mockLimits.speed
afterAll(() => void (mockLimits.speed = speed))

// One copy of a workspace's artifacts for both frontends: read as a reader shows it, read again when a chat there
// publishes one (the mock's demo play publishes README.md at its turn's end), each call counted.
test("a workspace's artifacts are read as shown, and again on a chat's artifact event", async () => {
  mockLimits.speed = 50
  const c = createMockClient()
  const call = c.call
  let reads = 0
  c.call = ((host, method, params) => (
    method === 'workspace.artifacts' && reads++,
    call(host, method, params)
  )) as typeof c.call
  connect(c)
  const ws = c
    .hosts()
    .find((h) => h.name === 'local')!
    .workspaces.find((w) => w.id === 'a3f9')!
  const Reader = () => (useArtifacts(c, 'local', ws), null)
  const s = await act(() => testRender(createElement(Reader), { width: 20, height: 2 }))
  try {
    const read = () => scope.read('hosts').by.local?.reads[`artifacts/${ws.id}`]?.v
    await until(() => read(), 5000, 'the first read')
    expect(read()!.some((a) => a.kind === 'published')).toBe(false)
    await until(() => read()?.some((a) => a.kind === 'published'), 10_000, 'the published one')
    expect(read()!.find((a) => a.kind === 'published')).toMatchObject({ path: 'README.md', title: 'Logging notes' })
    expect(reads).toBeGreaterThan(1)
  } finally {
    s.renderer.destroy()
  }
}, 15_000)
