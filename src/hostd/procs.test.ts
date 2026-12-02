import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import type { AdapterFactory, HostProcs, Project, Session, Workspace, WorkspacePort } from '../protocol.ts'
import { tmuxNew } from '../tmux.ts'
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
  const c = await client((await start(dir, withProc)).path),
    { call } = c
  // a frontend asks for the load: hostd samples it from then on, keeps its history and sends each next one
  await call('host.load', { on: true })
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
  // a panel that opens shows the history at once (it started blank each time), and the load comes as pushed
  expect(r.hist.at(-1)!.cpus).toBe(r.load.cpus)
  await until(() => c.notes.some((n) => n.method === 'load' && n.params.load.cpus === r.load.cpus), 10_000, 'a load')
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

// The own load left out duckdock's terminals: their tmux server's parent is launchd or init (2026-12-02).
test.skipIf(!Bun.which('tmux'))("host.procs: duckdock's tmux server and what runs in it are hostd's tree", async () => {
  const dir = realpathSync(await repo())
  const { call } = await client((await start(dir)).path)
  const sock = mkdtempSync('/tmp/dd-tp-') // its own: never the human's server; short, for the socket path
  const env = { ...process.env, TMUX_TMPDIR: sock, TMUX: undefined }
  try {
    const argv = tmuxNew('dd-w-1', dir, ['sleep', '321'])
    argv.splice(argv.indexOf('-A'), 1, '-d') // no terminal to attach
    expect(Bun.spawnSync(argv, { env }).exitCode).toBe(0)
    const server = Number(
      Bun.spawnSync(['tmux', '-L', 'duckdock', 'display', '-p', '#{pid}'], { env }).stdout.toString(),
    )
    // until: hostd keeps a sample for a second
    const procs = await until(
      async () => {
        const x = (await call<HostProcs>('host.procs', {})).procs
        return x.some((q) => q.ppid === server && q.name === 'sleep') ? x : undefined
      },
      5000,
      'the tmux server in the tree',
    )
    expect(procs.find((q) => q.pid === server)).toMatchObject({ ppid: process.pid })
  } finally {
    Bun.spawnSync(['tmux', '-L', 'duckdock', 'kill-server'], { env })
    rmSync(sock, { recursive: true, force: true })
  }
})

// A process listens in a workspace's dir: host.ports names the workspace by its cwd, and a script's server by its
// script. A server the human started (here the test's own child, no child of hostd) shows with neither.
test("host.ports: a workspace's listening ports, a script's by its name, the human's own by none", async () => {
  const dir = realpathSync(await repo())
  mkdirSync(join(dir, '.duckdock'))
  writeFileSync(join(dir, 'serve.js'), "console.log(Bun.serve({ port: 0, fetch: () => new Response('') }).port)\n")
  writeFileSync(join(dir, '.duckdock/settings.toml'), `[scripts.run.dev]\ncommand = "${process.execPath} serve.js"\n`)
  const { call } = await client((await start(dir)).path)
  await call('settings.setHost', { patch: { shell: '/bin/sh' } })
  const p = await call<Project>('project.add', { path: dir })
  await call('project.setTrust', { project: p.id, mode: 'trusted' })
  const ws = await call<Workspace>('workspace.create', { project: p.id, mode: 'folder' })
  await call('script.run', { workspace: ws.id, name: 'dev' })
  const own = Bun.spawn([process.execPath, 'serve.js'], { cwd: dir, stdout: 'ignore' })
  try {
    const r = await until(
      async () => {
        const x = (await call<{ ports: WorkspacePort[] }>('host.ports', {})).ports
        return x.some((q) => q.script) && x.some((q) => q.pid === own.pid) ? x : undefined
      },
      15_000,
      'the script and the own server',
    )
    expect(r.find((q) => q.script)).toMatchObject({ workspace: ws.id, script: 'dev' })
    const { v6: _, ...mine } = r.find((q) => q.pid === own.pid)! // v6 on macOS: Bun's *:port is an IPv6 socket
    expect(mine).toEqual({
      workspace: ws.id,
      port: expect.any(Number),
      name: expect.any(String),
      pid: own.pid,
    })
  } finally {
    own.kill()
    await call('script.stop', { workspace: ws.id, name: 'dev' })
  }
})
