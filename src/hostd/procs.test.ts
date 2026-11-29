import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import type { AdapterFactory, HostProcs, Project, Session, Workspace } from '../protocol.ts'
import { cleanup, client, repo, start, until } from './hostd-harness.ts'

afterEach(cleanup)

// An agent with a process of its own, reported as claude reports its CLI.
const withProc: AdapterFactory = async (o) => {
  const p = Bun.spawn(['sleep', '30'])
  o.agentPid?.(p.pid)
  const a = await fake(o)
  return { ...a, stop: async () => (p.kill(), a.stop()) }
}

test("host.procs: hostd's tree, hostd first; an agent's process names its chat, a script's its workspace", async () => {
  const dir = realpathSync(await repo())
  mkdirSync(join(dir, '.duckdock'))
  writeFileSync(join(dir, '.duckdock/settings.toml'), '[scripts.run.dev]\ncommand = "sleep 30"\n')
  const { call } = await client((await start(dir, withProc)).path)
  await call('settings.setHost', { patch: { shell: '/bin/sh' } })
  const p = await call<Project>('project.add', { path: dir })
  await call('project.setTrust', { project: p.id, mode: 'trusted' })
  const ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  const s = await call<Session>('session.create', { workspace: ws.id, agent: 'claude', permission: 'ask', plan: false })
  await call('session.send', { session: s.id, text: 'hi' })
  await call('script.run', { workspace: ws.id, name: 'dev' })

  const r = await until(
    async () => {
      const x = await call<HostProcs>('host.procs', {})
      return x.procs.some((q) => q.session) && x.procs.some((q) => q.script) && x.hist.length ? x : undefined
    },
    10_000,
    'the agent, the script and the load history',
  )
  // hostd samples its load with no reader, so a panel that opens shows a spark at once (it started blank each time)
  expect(r.hist.at(-1)!.cpus).toBe(r.load.cpus)
  expect(r.procs[0]!.pid).toBe(process.pid) // an in-process hostd
  expect(r.load.cpus).toBeGreaterThan(0)
  expect(r.load.cpuSpeed).toBeGreaterThanOrEqual(0)
  expect(r.load.cpuUsage).toBeGreaterThanOrEqual(0)
  expect(r.load.cpuUsage).toBeLessThanOrEqual(1)
  expect(r.load.ownCpu).toBeGreaterThanOrEqual(0)
  expect(r.load.ownCpu).toBeLessThanOrEqual(1)
  expect(r.load.memAvailable).toBeGreaterThan(0)
  expect(r.load.memAvailable).toBeLessThanOrEqual(r.load.memTotal)
  expect(r.load.ownMem).toBeGreaterThan(0)
  const pids = new Set(r.procs.map((q) => q.pid))
  for (const q of r.procs) {
    expect(q.cpu).toBeGreaterThanOrEqual(0)
    expect(q.cpu).toBeLessThanOrEqual(100)
  }
  for (const q of r.procs.slice(1)) expect(pids.has(q.ppid)).toBe(true)
  expect(r.procs.find((q) => q.session)).toMatchObject({ name: 'sleep', session: s.id })
  expect(r.procs.find((q) => q.script)).toMatchObject({ script: { workspace: ws.id, name: 'dev' } })
  await call('script.stop', { workspace: ws.id, name: 'dev' })
})
