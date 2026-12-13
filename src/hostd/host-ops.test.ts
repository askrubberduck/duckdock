import { expect, test } from 'bun:test'

import { SUDO_EXIT } from '../install-cmd.ts'
import type { HostOp } from '../protocol.ts'
import { createHostOps } from './host-ops.ts'

// A host's queue with a fake exec: each run waits for its end(code); present: the tools found after a run.
function rig(termMs?: number) {
  const runs: { argv: string[]; end: (code: number | null) => void }[] = []
  const seen: HostOp[][] = []
  const present = new Set<string>()
  const ops = createHostOps({
    changed: (l) => void seen.push(l),
    lines: () => [],
    env: () => ({}),
    status: async (t) => (present.has(t) ? { path: `/bin/${t}`, version: '1' } : null),
    reload: async () => {},
    updated: async () => {},
    tag: async () => 'latest',
    exec: (argv) => new Promise((end) => runs.push({ argv, end })),
    termMs,
  })
  const state = (key: string) => ops['host.ops']().find((o) => o.key === key)?.state
  const until = async (f: () => unknown) => {
    while (!f()) await Bun.sleep(1)
  }
  return { ops, runs, seen, present, state, until }
}

test('two ops run in order: the second is queued while the first runs', async () => {
  const r = rig()
  r.ops['tool.install']({ tool: 'graphify' })
  r.ops['tool.install']({ tool: 'gh' })
  await r.until(() => r.runs.length)
  expect([r.state('graphify'), r.state('gh'), r.runs.length]).toEqual(['running', 'queued', 1])
  r.present.add('graphify')
  r.runs[0]!.end(0)
  await r.until(() => r.runs.length === 2)
  expect([r.state('graphify'), r.state('gh')]).toEqual(['ok', 'running'])
  expect(r.seen.at(-1)!.map((o) => o.state)).toEqual(['ok', 'running']) // each change goes to the clients
})

test('a failed first op still starts the second; exit 0 without the tool is missing, sudo is password', async () => {
  const r = rig()
  r.ops['tool.install']({ tool: 'graphify' })
  r.ops['tool.install']({ tool: 'gh' })
  r.ops['tool.install']({ tool: 'git' })
  await r.until(() => r.runs.length)
  r.runs[0]!.end(1)
  await r.until(() => r.runs.length === 2)
  r.runs[1]!.end(0)
  await r.until(() => r.runs.length === 3)
  r.runs[2]!.end(SUDO_EXIT)
  await r.until(() => r.state('git') === 'password')
  expect([r.state('graphify'), r.state('gh')]).toEqual(['failed', 'missing'])
  expect(r.ops['host.ops']().find((o) => o.key === 'git')!.code).toBe(SUDO_EXIT)
})

test('a terminal run goes after the running op and before the queued ones, and holds the queue till its done', async () => {
  const r = rig()
  r.ops['tool.install']({ tool: 'graphify' })
  r.ops['tool.install']({ tool: 'gh' })
  await r.until(() => r.runs.length)
  const term = r.ops['tool.terminal']({ tool: 'git' })
  expect([r.state('graphify'), r.state('git'), r.state('gh')]).toEqual(['running', 'queued', 'queued'])
  r.runs[0]!.end(0)
  const { argv } = await term
  expect(argv[2]?.startsWith('exec </dev/null')).toBe(false) // the terminal's argv, not the hidden one
  expect([r.state('git'), r.state('gh'), r.runs.length]).toEqual(['terminal', 'queued', 1])
  r.present.add('git')
  const { run } = await term
  expect(await r.ops['tool.terminalDone']({ tool: 'git', run, code: 0 })).toEqual({ state: 'ok' })
  await r.until(() => r.runs.length === 2)
  expect([r.state('git'), r.state('gh')]).toEqual(['ok', 'running'])
})

test('a terminal run with no done fails after its bound, and the queue goes on', async () => {
  const r = rig(20)
  const a = await r.ops['tool.terminal']({ tool: 'git' })
  r.ops['tool.install']({ tool: 'gh' })
  await r.until(() => r.runs.length)
  expect([r.state('git'), r.state('gh')]).toEqual(['failed', 'running'])
  expect(r.ops['host.opLog']({ key: 'git' }).text).toContain('no end of the terminal run')
  // a second run of the tool: the first one's late done ends it not
  r.runs[0]!.end(0)
  const { run } = await r.ops['tool.terminal']({ tool: 'git' })
  await expect(r.ops['tool.terminalDone']({ tool: 'git', run: a.run, code: 0 })).rejects.toThrow(
    `git has no terminal run ${a.run}`,
  )
  expect(r.state('git')).toBe('terminal')
  await r.ops['tool.terminalDone']({ tool: 'git', run, code: 0 })
})

test('the same key twice returns one op, run once; a finished one is dropped, a running one is not', async () => {
  const r = rig()
  expect(r.ops['tool.install']({ tool: 'gh' })).toEqual({ key: 'gh' })
  expect(r.ops['tool.install']({ tool: 'gh', up: true })).toEqual({ key: 'gh' })
  await r.until(() => r.runs.length)
  expect(() => r.ops['host.opDrop']({ key: 'gh' })).toThrow('gh is still running')
  r.runs[0]!.end(1)
  await r.until(() => r.state('gh') === 'failed')
  expect([r.runs.length, r.ops['host.ops']().length]).toEqual([1, 1])
  r.ops['host.opDrop']({ key: 'gh' })
  expect(r.ops['host.ops']()).toEqual([])
})

test('a kit run waits for an install ahead of it', async () => {
  const r = rig()
  let ran = false
  r.ops['tool.install']({ tool: 'gh' })
  r.ops.queue({ key: 'kit/k/1', kind: 'kit', kit: 'k' }, async () => ((ran = true), { state: 'ok' }))
  await r.until(() => r.runs.length)
  expect([ran, r.state('kit/k/1')]).toEqual([false, 'queued'])
  r.runs[0]!.end(0)
  await r.until(() => r.state('kit/k/1') === 'ok')
  expect(ran).toBe(true)
})
