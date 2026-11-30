import { afterAll, afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, createElement } from 'react'

import { asSessionId, asWorkspaceId } from '../ids.ts'
import { mergeArtifacts } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { useArtifacts, watchFile } from './artifacts.ts'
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

// A fork copies its source's events with their ts: the mock lists a publish as hostd does (mergeArtifacts), under the
// chat that made it, not under its fork.
test("a fork's copy of a publish keeps its source chat", async () => {
  mockLimits.speed = 50
  const c = createMockClient()
  const id = asSessionId('a3f9')
  const e = await until(
    async () => (await c.call('local', 'session.events', { session: id, since: 0 })).find((x) => x.type === 'artifact'),
    10_000,
    "the demo chat's publish",
  )
  const fork = await c.call('local', 'session.fork', { session: id, seq: e.seq })
  const ws = asWorkspaceId('a3f9')
  expect(fork.workspace.id).toBe(ws)
  const list = await c.call('local', 'workspace.artifacts', { id: ws })
  expect(list.find((a) => a.path === 'README.md')).toMatchObject({ kind: 'published', session: id })
}, 15_000)

// An open file read again as the agent works (step 3): the demo chat's tool results in its workspace stale a text file
// (README.md), never a file read whole (logo.png), which only a publish of its own path stales; another workspace's
// work stales neither.
test("an open text file goes stale with the agent's edits; a file read whole only with its own publish", async () => {
  mockLimits.speed = 50
  const c = createMockClient()
  connect(c)
  const n = { text: 0, whole: 0, other: 0 }
  const offs = [
    watchFile(c, 'local', 'a3f9', 'README.md', () => n.text++),
    watchFile(c, 'local', 'a3f9', 'logo.png', () => n.whole++),
    watchFile(c, 'local', 'e441', 'README.md', () => n.other++),
  ]
  try {
    await until(
      async () =>
        (await c.call('local', 'session.events', { session: asSessionId('a3f9'), since: 0 })).some(
          (e) => e.type === 'artifact',
        ) && n.text > 0,
      10_000,
      "the demo chat's edits and its publish",
    )
    expect(n).toEqual({ text: n.text, whole: 0, other: 0 })
    // a turn in another workspace (e441) stales its own file, not a3f9's
    await until(
      async () =>
        (await c.call('local', 'session.events', { session: asSessionId('a3f9'), since: 0 })).some(
          (e) => e.type === 'turn_end',
        ),
      10_000,
      "the demo chat's turn end",
    )
    const was = n.text
    await c.call('local', 'session.send', { session: asSessionId('e441'), text: 'add a test' })
    await until(() => n.other > 0, 10_000, "e441's tool result")
    expect(n.text).toBe(was)
  } finally {
    for (const off of offs) off()
  }
}, 15_000)

// workspace.artifacts' merge (protocol.ts, hostd's and the mock's) over a Claude Doc (artifacts.html 2b): the doc stays
// as its link while no published file names it as its original; a copy published with that url takes its place.
test('a Claude Doc is a link artifact till a published copy names it', () => {
  const at = (ts: number) => ({ session: asSessionId('s'), seq: ts, ts })
  const doc = {
    e: {
      type: 'artifact' as const,
      path: 'https://claude.ai/artifact/x',
      url: 'https://claude.ai/artifact/x',
      doc: true as const,
      title: 'Plan',
      ...at(1),
    },
    session: asSessionId('s'),
  }
  const copy = {
    e: { type: 'artifact' as const, path: 'docs/plan.md', url: 'https://claude.ai/artifact/x', ...at(2) },
    session: asSessionId('s'),
  }
  expect(mergeArtifacts([], [doc]).map((a) => [a.kind, a.path])).toEqual([['doc', 'https://claude.ai/artifact/x']])
  expect(mergeArtifacts([], [doc, copy]).map((a) => [a.kind, a.path])).toEqual([['published', 'docs/plan.md']])
})
