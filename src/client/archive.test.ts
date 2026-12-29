import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Workspace } from '../protocol.ts'
import { asWorkspaceId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'
import { restoreHost } from './archive-pick.ts'
import { archiveRunner } from './archive-run.ts'
import { key, state, type Key } from './store.ts'
import type { Client, ClientUpdate, HostState } from './types.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

function rig(fail = false) {
  const dir = mkdtempSync(join(tmpdir(), 'dd-archive-run-'))
  dirs.push(dir)
  const hosts: HostState[] = [{ name: 'vps', connected: false, projects: [], workspaces: [], sessions: [] }]
  const fns = new Set<(u: ClientUpdate) => void>()
  const calls: string[] = []
  const client = {
    hosts: () => hosts,
    on: (f: (u: ClientUpdate) => void) => (fns.add(f), () => fns.delete(f)),
    call: async (_h: string, m: string) => {
      calls.push(m)
      if (fail && m === 'archive.list') throw new Error('ssh: connection lost')
      return m === 'host.info' ? { home: '/home/u', version: '1' } : { files: [] }
    },
  } as unknown as Client
  const changed: number[] = []
  const r = archiveRunner({
    client,
    dock: () => ({ archive: { on: true, dir } }),
    every: () => () => {},
    changed: () => changed.push(1),
  })
  const connect = () => {
    hosts[0]!.connected = true
    fns.forEach((f) => f({ type: 'hosts' }))
  }
  return { r, dir, calls, connect }
}

// The archive's walk: each host pulled once it connects, a failed run kept; under the hub only the hub and hosts
// outside it; a restore goes where the archive is, and moves the pins of every workspace the target took.
test('archive: pull on connect, a failure kept; to the hub, its members not pulled here; a restore moves the pins', async () => {
  {
    const a = rig()
    expect(a.calls).toEqual([])
    a.connect()
    await until(() => existsSync(join(a.dir, 'vps/archive.json')))
    expect(a.r.status().hosts.vps).toMatchObject({ home: '/home/u', files: 0 })

    const b = rig(true)
    b.connect()
    await until(() => !!b.r.status().hosts.vps?.error)
    expect(b.r.status().hosts.vps?.error).toBe('ssh: connection lost')
  }
  {
    const dir = mkdtempSync(join(tmpdir(), 'dd-archive-run-'))
    dirs.push(dir)
    const host = (name: string, hub?: string[]): HostState => ({
      name,
      connected: true,
      projects: [],
      workspaces: [],
      sessions: [],
      ...(hub && { hub }),
    })
    const hosts = [host('hub', ['m1']), host('m1'), host('vps')]
    const pulled = new Set<string>(),
      sent: string[] = []
    const fns = new Set<(u: ClientUpdate) => void>()
    const client = {
      hosts: () => hosts,
      on: (f: (u: ClientUpdate) => void) => (fns.add(f), () => fns.delete(f)),
      call: async (h: string, m: string) => {
        if (m === 'archive.list') pulled.add(h)
        if (m === 'archive.restoreTo' || m === 'archive.restore') sent.push(`${h} ${m}`)
        if (m === 'archive.restore') throw new Error('stopped here')
        return m === 'host.info' ? { home: '/home/u', version: '1' } : { files: [] }
      },
    } as unknown as Client
    const r = archiveRunner({
      client,
      dock: () => ({ archive: { on: true, to: 'hub', dir } }),
      every: () => () => {},
      changed: () => {},
    })
    fns.forEach((f) => f({ type: 'hosts' }))
    await until(() => pulled.size === 2)
    await until(() => !!r.status().hosts.hub && !!r.status().hosts.vps) // its run over both: m1 was never asked
    expect([...pulled].toSorted()).toEqual(['hub', 'vps'])
    await expect(r.now('m1')).rejects.toThrow('m1 is not archived here')
    // A member's archive is the hub's; one outside the hub is this machine's, so it is restored from here.
    await r.restore('m1', 'vps')
    await expect(r.restore('vps', 'm1')).rejects.toThrow('stopped here')
    expect(sent).toEqual(['hub archive.restoreTo', 'm1 archive.restore'])
  }
  {
    const w = { id: asWorkspaceId('w1') } as Workspace
    const host = (name: string, workspaces: Workspace[]): HostState => ({
      name,
      connected: true,
      projects: [],
      workspaces,
      sessions: [],
    })
    state.hosts = [host('lost', []), host('fresh', [])] // lost: down since this client started; fresh: not yet listed again
    const moved: [Key, Key][] = []
    await restoreHost('lost', 'fresh', {
      restore: async () => {},
      workspaces: async (h) => (h === 'fresh' ? [w] : []),
      rekey: (a, b) => moved.push([a, b]),
      removeHost: async () => {},
    })
    expect(moved).toEqual([[key('lost', w.id), key('fresh', w.id)]])
  }
})

// A host's own clean over every host's (archive-rule.ts archiveClean): off there cleans nothing; a host without its own
// cleans past every host's days.
test("archive: a host's own clean off cleans nothing there; another host cleans past every host's days", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-archive-run-'))
  dirs.push(dir)
  const host = (name: string): HostState => ({ name, connected: true, projects: [], workspaces: [], sessions: [] })
  const hosts = [host('vps'), host('box')]
  const file = { path: '.claude/projects/-x/a.jsonl', size: 1, mtime: Date.now() - 30 * 86_400_000, kind: 'tail' }
  const cleaned: string[] = []
  const fns = new Set<(u: ClientUpdate) => void>()
  const client = {
    hosts: () => hosts,
    on: (f: (u: ClientUpdate) => void) => (fns.add(f), () => fns.delete(f)),
    call: async (h: string, m: string, p: { days?: number }) => {
      if (m === 'host.info') return { home: '/home/u', version: '1' }
      if (m === 'archive.list') return { files: [file], list: 'l', roots: [] }
      if (m === 'archive.read') return { data: Buffer.from('x').toString('base64') }
      if (m === 'archive.clean') return (cleaned.push(`${h} ${p.days}`), { files: 1, bytes: 1 })
      return {}
    },
  } as unknown as Client
  archiveRunner({
    client,
    dock: () => ({ archive: { on: true, dir, clean: 7, hosts: { vps: { clean: 'off' } } } }),
    every: () => () => {},
    changed: () => {},
  })
  fns.forEach((f) => f({ type: 'hosts' }))
  await until(() => ['vps', 'box'].every((h) => existsSync(join(dir, h, 'archive.json'))))
  expect(cleaned).toEqual(['box 7'])
})
