// The hub (hub.ts): hub.set connects this hostd to each member's, over ssh with the hub's own key, and again after a
// restart from what it stored.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { createClient } from '../client/conn.ts'
import { type AdapterStart, type HostInfo, type Session, TRACKER_SECRETS, type Workspace } from '../protocol.ts'
import { testHome } from '../test-hostd.ts'
import { git } from './git.ts'
import { cleanup, client, commit, servers, start, temp, until } from './hostd-harness.ts'

afterEach(cleanup)

const MAIN = join(import.meta.dir, '../main.ts')
let was: string | undefined, dir: string
// ssh as the hub runs it: options skipped, the alias's .home file names the member's home, the rest runs there (a
// real hostd, which the bridge starts: one in this process would refuse a bridge this process started).
beforeAll(async () => {
  dir = await testHome()
  was = process.env.DUCKDOCK_SSH
  process.env.DUCKDOCK_SSH = join(dir, 'ssh')
  writeFileSync(
    join(dir, 'ssh'),
    `#!/bin/sh
echo "$@" >> ${dir}/ssh.log
while [ $# -gt 0 ]; do case "$1" in -F|-o) shift 2;; -*) shift;; *) break;; esac; done
h="$1"; shift
DUCKDOCK_HOME="$(cat ${dir}/$h.home)" exec "$@"
`,
    { mode: 0o755 },
  )
  writeFileSync(join(dir, 'dd'), `#!/bin/sh\nexec ${process.execPath} ${MAIN} "$@"\n`, { mode: 0o755 })
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
  if (was === undefined) delete process.env.DUCKDOCK_SSH
  else process.env.DUCKDOCK_SSH = was
})

const member = (name: string) => ({
  block: `Host ${name}\n  HostName ${name}.example\n  #duckdock bin=${dir}/dd`,
  known: `${name}.example ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOmember`,
})
const info = (c: Awaited<ReturnType<typeof client>>) => c.call<HostInfo>('host.info')

test('a hub connects to its members with its own key, and again after a restart', async () => {
  writeFileSync(join(dir, 'm1.home'), await temp())
  const home = await temp()
  let s = await start(home)
  let c = await client(s.path)
  const { key } = await c.call<{ key: string }>('hub.set', { members: [member('m1')] })
  expect(key).toMatch(/^ssh-ed25519 \S+ duckdock-hub$/)
  await until(async () => (await info(c)).hub?.[0]?.connected === true, 20_000)
  expect(await info(c)).toMatchObject({ version: expect.any(String), hub: [{ name: 'm1', connected: true }] })
  const cfg = readFileSync(join(home, 'hub', 'ssh_config'), 'utf8')
  expect(cfg).toContain(`IdentityFile "${join(home, 'hub', 'id_ed25519')}"`)
  expect(cfg).toContain('StrictHostKeyChecking yes')
  expect(readFileSync(join(home, 'hub', 'known_hosts'), 'utf8')).toBe(member('m1').known + '\n')
  expect(readFileSync(join(dir, 'ssh.log'), 'utf8')).toContain(`-F ${join(home, 'hub', 'ssh_config')}`)

  c.close()
  await servers.splice(servers.indexOf(s), 1)[0]!.stop()
  s = await start(home)
  c = await client(s.path)
  await until(async () => (await info(c)).hub?.[0]?.connected === true, 20_000)

  await c.call('hub.set', { members: [] })
  expect((await info(c)).hub).toBeUndefined()
}, 60_000)

// The hub's side of a member, as createClient through via makes it (the member here reached as "local"): the offer
// alone, the member's own secrets untouched; an agent's ticket call there is run with the hub's trackers.
test("a hub's connection answers a member's tickets with its trackers, and touches nothing else there", async () => {
  const home = await temp(),
    src = await temp()
  await git(src, ['init', '-q', '-b', 'main'])
  await commit(src, 'init', '--allow-empty')
  const starts: AdapterStart[] = []
  const app = await client((await start(home, async (o) => (starts.push(o), fake(o)))).path)
  await app.call('secret.set', { name: TRACKER_SECRETS.jira, value: 'member-token' })
  const asked: string[] = []
  const was = process.env.DUCKDOCK_HOME
  process.env.DUCKDOCK_HOME = home
  const hub = createClient(
    ['local'],
    {
      read: () => ({ jira: { site: 'https://j.example', email: 'a@b', token: 'hub-token' } }),
      fetch: (async (_url: string, init?: RequestInit) => (
        asked.push(new Headers(init?.headers).get('authorization') ?? ''),
        new Response('{}', { status: 500 })
      )) as typeof fetch,
    },
    undefined,
    { config: join(home, 'none') },
  )
  try {
    await until(() => hub.hosts()[0]?.connected, 10_000)
    await hub.trackersChanged?.()
    const p = await app.call('project.add', { path: src })
    const ws: Workspace = await app.call('workspace.create', { project: p.id, mode: 'worktree', branch: 'eng-1-x' })
    const s: Session = await app.call('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
    await app.call('session.send', { session: s.id, text: 'hi' })
    await until(() => starts[0], 3000)
    expect(starts[0]!.mcp!.env.DUCKDOCK_MCP_TICKETS).toBe('1') // the hub's offer serves it
    await expect(
      app.call('tracker.call', { token: starts[0]!.mcp!.env.DUCKDOCK_MCP_TOKEN, op: 'get' }),
    ).rejects.toThrow()
    expect(asked.length).toBeGreaterThan(0)
    expect(new Set(asked)).toEqual(new Set([`Basic ${btoa('a@b:hub-token')}`]))
    expect((await app.call<{ name: string }[]>('secret.list')).map((x) => x.name)).toEqual([TRACKER_SECRETS.jira])
  } finally {
    await hub.removeHost('local')
    process.env.DUCKDOCK_HOME = was
    app.close()
  }
}, 60_000)

// The client's side: a host it learns is a hub (the hub notification hub.set sends) gets the tokens, in relay mode too.
test('a client gives a hub its tracker tokens once hub.set makes it one', async () => {
  const home = await temp()
  await start(home)
  const was = process.env.DUCKDOCK_HOME
  process.env.DUCKDOCK_HOME = home
  const c = createClient(['local'], {
    read: () => ({ agents: 'relay', jira: { site: 'https://j.example', email: 'a@b', token: 'tok' } }),
  })
  try {
    await until(() => c.hosts()[0]?.connected, 10_000)
    const secrets = async () => (await c.call('local', 'secret.list', {})).map((x) => x.name)
    await c.trackersChanged?.()
    expect(await secrets()).toEqual([]) // relay: the client keeps them
    await c.call('local', 'hub.set', { members: [member('gone')] })
    await until(() => c.hosts()[0]?.hub?.length, 3000)
    await c.trackersChanged?.()
    expect(await secrets()).toEqual([TRACKER_SECRETS.jira])
  } finally {
    await c.removeHost('local')
    process.env.DUCKDOCK_HOME = was
  }
})

test('hub.set refuses a member twice, a block that is not one, and one that would run a command here', async () => {
  const c = await client((await start(await temp())).path)
  await expect(c.call('hub.set', { members: [member('a'), member('a')] })).rejects.toThrow('member a appears twice')
  await expect(c.call('hub.set', { members: [{ ...member('a'), block: 'HostName x' }] })).rejects.toThrow(
    'a Host block',
  )
  const proxy = { ...member('a'), block: `${member('a').block}\n  ProxyCommand sh -c id` }
  await expect(c.call('hub.set', { members: [proxy] })).rejects.toThrow('ProxyCommand sh -c id is not allowed')
})
