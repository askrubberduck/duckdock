// The hub (hub.ts): hub.set connects this hostd to each member's, over ssh with the hub's own key, and again after a
// restart from what it stored.
import { Database } from 'bun:sqlite'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { fake } from '../adapters/fake.ts'
import { createClient } from '../client/conn.ts'
import {
  HostError,
  HUB_LEASE_MS,
  isKind,
  type AdapterStart,
  type FactoryRoom,
  type HostInfo,
  type Result,
  type Session,
  TRACKER_SECRETS,
  type Workspace,
} from '../protocol.ts'
import { testHome } from '../test-hostd.ts'
import { accountProbe } from './accounts.ts'
import { openDb } from './db.ts'
import { git, tryGit } from './git.ts'
import { cleanup, client, commit, fakeGh, line, servers, start, temp, until } from './hostd-harness.ts'
import { createHubLine, type HubCall } from './hub-line.ts'
import { limits } from './limits.ts'

afterEach(cleanup)
fakeGh()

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
  // Its key in (client/hub.ts setHub), hub.set again takes the member, at once.
  expect((await c.call<{ joined: string[] }>('hub.set', { members: [member('m1')] })).joined).toEqual(['m1'])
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

// The hub's placing (hub-line.ts), its members real hostds (line rigs of one origin), its calls straight to them.
const READY = { category: 'todo', state: 'Ready' } as const
const probe = accountProbe.claudeStatus
beforeAll(() => {
  accountProbe.claudeStatus = async () => ({ loggedIn: true, authMethod: 'claude.ai', email: 'a@b' }) // a working account
})
afterAll(() => {
  accountProbe.claudeStatus = probe
})
type Rig = Awaited<ReturnType<typeof line>>
async function members(n: number) {
  const ms: Record<string, Rig> = {}
  for (let i = 1; i <= n; i++) ms[`m${i}`] = await line('hang', { intake: { status: 'Ready' }, wip: 2 })
  const url = (await tryGit(ms.m1!.src, ['remote', 'get-url', 'origin']))!
  for (const m of Object.values(ms)) await git(m.src, ['remote', 'set-url', 'origin', url])
  const origin = (await ms.m1!.c.call<FactoryRoom>('factory.room')).projects[0]!.origin
  return { ms, origin }
}
// hubOf: a hub as it starts (a restart); hubSet: one the human's hub.set just made the members' hub (it takes them).
const hubOf = (ms: Record<string, Rig>, self: string, raw: Database, o: { call?: HubCall; off?: Set<string> } = {}) => {
  const h = createHubLine({
    raw,
    self: () => self,
    call: o.call ?? ((h, m, p) => ms[h]!.c.call(m, p)),
    members: () => Object.keys(ms).map((name) => ({ name, connected: !o.off?.has(name) })),
    log: () => {},
  })
  return h
}
const hubSet = async (...a: Parameters<typeof hubOf>) => {
  const h = hubOf(...a)
  await h.take(Object.keys(a[0]))
  return h
}
const keys = async (m: Rig) => (await m.list()).items.map((i) => `${i.key} ${i.state} ${i.run}`)

test('two members of one origin, one intake ticket: exactly one runs it, after a hub restart mid-placement too', async () => {
  const { ms } = await members(2)
  for (const m of Object.values(ms)) m.tk.put('ENG-1', 'One.', READY)
  const raw = new Database(':memory:')
  await (await hubSet(ms, 'hub', raw)).tick()
  await ms.m1!.reach('ENG-1', 'working') // a tie: the name
  expect(await keys(ms.m2!)).toEqual([])
  // The reply to its enqueue lost: the claim stays placing; the next hub sends it again with its rid, run once.
  for (const m of Object.values(ms)) m.tk.put('ENG-2', 'Two.', READY)
  const lost: HubCall = (h, m, p) =>
    ms[h]!.c.call(m, p).then((r) => {
      if (m === 'factory.enqueue') throw new HostError('disconnected', 'gone')
      return r
    })
  await hubOf(ms, 'hub', raw, { call: lost }).tick()
  const placing = raw
    .query<{ host: string; state: string; rid: string }, []>(
      "SELECT host, state, rid FROM hub_claims WHERE key = 'ENG-2'",
    )
    .get()!
  expect(placing).toMatchObject({ host: 'm2', state: 'placing' }) // m1's place is held
  const again = hubOf(ms, 'hub', raw)
  await again.tick()
  expect(again.lines().claims.map((c) => `${c.key} ${c.host} ${c.state} ${c.rid === placing.rid}`)).toEqual([
    'ENG-1 m1 placed false',
    'ENG-2 m2 placed true',
  ])
  await ms.m2!.reach('ENG-2', 'working')
  expect([await keys(ms.m1!), await keys(ms.m2!)]).toEqual([['ENG-1 working 1'], ['ENG-2 working 1']])
  // An epic's placing cut after its first child's put: the rid's retry keeps that one and puts the rest.
  for (const k of ['ENG-11', 'ENG-12']) ms.m1!.tk.put(k, `${k}.`)
  ms.m1!.tk.put('ENG-10', 'An epic.', { children: ['ENG-11', 'ENG-12'] })
  const epic = { project: ms.m1!.p.id, hub: 'hub', rid: 'epic-1' }
  await ms.m1!.c.call('factory.enqueue', { ...epic, key: 'ENG-11' })
  const all = await ms.m1!.c.call<Result<'factory.enqueue'>>('factory.enqueue', { ...epic, key: 'ENG-10' })
  expect([all.items.map((i) => `${i.key} ${i.run}`), all.skipped]).toEqual([['ENG-11 1', 'ENG-12 1'], []])
  // A restart with m2 down: its room kept from before, so the hub waits for it.
  for (const m of Object.values(ms)) m.tk.put('ENG-3', 'Three.', READY)
  const down = hubOf(ms, 'hub', raw, { off: new Set(['m2']) })
  await down.tick()
  expect(down.lines().claims.find((c) => c.key === 'ENG-3')).toMatchObject({
    state: 'pending',
    why: 'waits for m2, off line',
  })
}, 60_000)

test('a member keeps running its started items while the hub is down; the hub places nothing new', async () => {
  const was = limits.prPollMs
  limits.prPollMs = 200 // the members' own intake polls, read at their start
  try {
    const { ms, origin } = await members(1)
    const alone = await line('hang', { intake: { status: 'Ready' } }) // no hub: its own intake
    ms.m1!.tk.put('ENG-1', 'One.', READY)
    const hub = await hubSet(ms, 'hub', new Database(':memory:'))
    await hub.tick()
    await ms.m1!.reach('ENG-1', 'working')
    // The hub down: no tick. Its member's intake waits for it; one with no hub takes its own.
    ms.m1!.tk.put('ENG-2', 'Two.', READY)
    alone.tk.put('ENG-2', 'Two.', READY)
    await alone.reach('ENG-2', 'proposed')
    await Bun.sleep(600)
    expect(await keys(ms.m1!)).toEqual(['ENG-1 working 1'])
    // A member off line: the hub, back, still places nothing of its origin.
    const off = hubOf(ms, 'hub', new Database(':memory:'), { off: new Set(['m1']) })
    await off.tick()
    expect((await off.enqueue({ origin, key: 'ENG-2' })).state).toBe('pending')
    expect(await keys(ms.m1!)).toEqual(['ENG-1 working 1'])
  } finally {
    limits.prPollMs = was
  }
}, 60_000)

test("an old hub's enqueue is refused with kind hub after the hub moved", async () => {
  const { ms, origin } = await members(1)
  const oldRaw = new Database(':memory:'),
    old = await hubSet(ms, 'old', oldRaw)
  await old.tick()
  ms.m1!.tk.put('ENG-9', 'Placed by the old hub.')
  const placed = { project: ms.m1!.p.id, key: 'ENG-9', hub: 'old', rid: 'r0' }
  await ms.m1!.c.call('factory.enqueue', placed)
  // The old hub's own hub.set again, its join's reply lost: the member joined it, the call says not.
  const lostJoin: HubCall = (h, m, p) =>
    ms[h]!.c.call(m, p).then((r) => {
      if (m === 'hub.join') throw new HostError('disconnected', 'gone')
      return r
    })
  expect(await hubOf(ms, 'old', oldRaw, { call: lostJoin }).take(['m1'])).toEqual([])
  const next = hubOf(ms, 'new', new Database(':memory:'))
  expect(await next.take(['m1'])).toEqual(['m1']) // the human's hub.set on the new hub, later
  await next.tick()
  // The old hub reconnected, its rooms kept or none (a fresh db): its join takes nothing back.
  expect(await hubOf(ms, 'old', new Database(':memory:')).tick()).toBeUndefined()
  const oldAgain = hubOf(ms, 'old', oldRaw)
  await oldAgain.tick()
  expect((await ms.m1!.c.call<FactoryRoom>('factory.room')).hub).toBe('new')
  expect(oldAgain.lines().rooms[0]).toMatchObject({ host: 'm1', mine: false })
  // Its retry of a rid that ran: refused too, not answered from the item that rid made.
  expect(isKind(await ms.m1!.c.call('factory.enqueue', placed).catch((x: unknown) => x), 'hub')).toBe(true)
  expect((await ms.m1!.c.call<FactoryRoom>('factory.room')).hub).toBe('new')
  ms.m1!.tk.put('ENG-1', 'One.')
  const e = await ms
    .m1!.c.call('factory.enqueue', { project: ms.m1!.p.id, key: 'ENG-1', hub: 'old', rid: 'r1' })
    .catch((x: unknown) => x)
  expect(isKind(e, 'hub')).toBe(true)
  expect(await old.enqueue({ origin, key: 'ENG-1' })).toMatchObject({
    state: 'pending',
    why: expect.stringContaining('hub is new'),
  })
  expect((await keys(ms.m1!)).map((k) => k.split(' ')[0])).toEqual(['ENG-9']) // the rid's one item, no second
  // The new hub lets it go (hub.leave): free, it is the hub's that still lists it (moveHub names one it could not stop).
  await ms.m1!.c.call('hub.leave', { hub: 'new' })
  await hubOf(ms, 'old', oldRaw).tick()
  expect((await ms.m1!.c.call<FactoryRoom>('factory.room')).hub).toBe('old')
}, 60_000)

test('hub.move of a queued item: dropped as moved on the source, queued on the target; a started one is refused', async () => {
  const { ms, origin } = await members(2)
  const raw = new Database(':memory:'),
    hub = await hubSet(ms, 'hub', raw)
  await hub.tick()
  const open = { key: 'ENG-70', state: 'In Progress', category: 'started' } as const
  for (const m of Object.values(ms)) m.tk.put('ENG-1', 'Waits.', { blockedBy: [open] }) // queued, never started
  expect(await hub.enqueue({ origin, key: 'ENG-1', host: 'm1' })).toMatchObject({ host: 'm1', state: 'placed' })
  await hub.tick()
  expect(await hub.move({ origin, key: 'ENG-1', to: 'm2' })).toMatchObject({ host: 'm2', state: 'placed' })
  expect((await ms.m1!.item('ENG-1')) as object).toMatchObject({
    state: 'dropped',
    why: { code: 'moved', args: { to: 'm2' } },
  })
  expect(await ms.m2!.item('ENG-1')).toMatchObject({ state: 'queued', blocked: true })
  for (const m of Object.values(ms)) m.tk.put('ENG-2', 'Runs.')
  await hub.enqueue({ origin, key: 'ENG-2', host: 'm1' })
  await ms.m1!.reach('ENG-2', 'working')
  await hub.tick()
  await expect(hub.move({ origin, key: 'ENG-2', to: 'm2' })).rejects.toThrow('only one not started moves')
  expect((await ms.m1!.item('ENG-2')).state).toBe('working')
  expect(await ms.m2!.item('ENG-2')).toBeUndefined()
  // The source's reply to its release lost: released still, the next tick sends the release again (as it is there),
  // then places it on the target.
  for (const m of Object.values(ms)) m.tk.put('ENG-3', 'Waits.', { blockedBy: [open] })
  await hub.enqueue({ origin, key: 'ENG-3', host: 'm1' })
  await hub.tick()
  const lost: HubCall = (h, m, p) =>
    ms[h]!.c.call(m, p).then((r) => {
      if (m === 'factory.release') throw new HostError('disconnected', 'gone')
      return r
    })
  expect(await hubOf(ms, 'hub', raw, { call: lost }).move({ origin, key: 'ENG-3', to: 'm2' })).toMatchObject({
    host: 'm2',
    state: 'released',
  })
  expect((await ms.m1!.item('ENG-3')).state).toBe('dropped')
  await hub.tick()
  expect(hub.lines().claims.find((c) => c.key === 'ENG-3')).toMatchObject({ host: 'm2', state: 'placed' })
  expect(await ms.m2!.item('ENG-3')).toMatchObject({ state: 'queued' })
}, 60_000)

test('two hub.move calls at once of one item: one after the other, the item on one line only', async () => {
  const { ms, origin } = await members(3)
  const hub = await hubSet(ms, 'hub', new Database(':memory:'))
  await hub.tick()
  const open = { key: 'ENG-70', state: 'In Progress', category: 'started' } as const
  for (const m of Object.values(ms)) m.tk.put('ENG-1', 'Waits.', { blockedBy: [open] })
  await hub.enqueue({ origin, key: 'ENG-1', host: 'm1' })
  await hub.tick()
  const both = await Promise.allSettled([
    hub.move({ origin, key: 'ENG-1', to: 'm2' }),
    hub.move({ origin, key: 'ENG-1', to: 'm3' }),
  ])
  expect(both.map((x) => x.status)).toEqual(['fulfilled', 'fulfilled'])
  const live = []
  for (const [h, m] of Object.entries(ms)) if ((await m.item('ENG-1'))?.state === 'queued') live.push(h)
  expect(live).toEqual(['m3'])
  expect(hub.lines().claims).toMatchObject([{ key: 'ENG-1', host: 'm3', state: 'placed' }])
}, 60_000)

// Its hub dropped it while it was off line (no hub.leave reached it) or died: the lease runs out on the member's clock,
// it takes its own intake again, and a hub's plain join, at its next tick, takes it.
test("a member whose hub's lease ran out is free: its own intake again, and another hub's tick takes it", async () => {
  const { ms } = await members(1)
  await (await hubSet(ms, 'old', new Database(':memory:'))).tick()
  const next = hubOf(ms, 'new', new Database(':memory:'))
  await next.tick()
  expect((await ms.m1!.c.call<FactoryRoom>('factory.room')).hub).toBe('old') // the old one's lease holds
  openDb(ms.m1!.home).setSettings('hub', { seen: Date.now() - HUB_LEASE_MS - 1000 })
  expect((await ms.m1!.c.call<FactoryRoom>('factory.room')).hub).toBeNull()
  await next.tick()
  expect((await ms.m1!.c.call<FactoryRoom>('factory.room')).hub).toBe('new')
  expect(next.lines().rooms[0]).toMatchObject({ host: 'm1', mine: true })
}, 60_000)
