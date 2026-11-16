import { expect, setSystemTime, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { FACTORY_KINDS, isKind, midTurn, ONCE_MS } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { createMockClient, mockTickets } from './mock.ts'

// The mock reads a ticket as hostd does (factory-policy readOf): a Kind the project does not define stays off the line.
test("the mock's factory.enqueue refuses a Kind the project does not define", async () => {
  const t = mockTickets(),
    was = await t.view('ENG-142')
  await t.edit('ENG-142', { body: 'Kind: dance\n\n## Acceptance criteria\n- it dances' })
  try {
    await expect(
      createMockClient().call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' }),
    ).rejects.toThrow(`ENG-142's Kind must be one of ${FACTORY_KINDS.join(', ')}`)
  } finally {
    await t.edit('ENG-142', { body: was.body })
  }
})

test('the mock refuses a busy workspace with kind busy, as hostd does', async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.connected && h.sessions.some((s) => midTurn(s.status)))!
  const s = h.sessions.find((s) => midTurn(s.status))!
  const e = await c.call(h.name, 'workspace.remove', { id: s.workspace.id }).catch((e: unknown) => e)
  expect([isKind(e, 'busy'), isKind(e, 'dirty')]).toEqual([true, false])
})

test('the mock refuses a switch over uncommitted changes with kind dirty, as hostd does', async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.connected)!
  const w = h.workspaces.find(
    (w) =>
      w.mode === 'worktree' && !w.archivedAt && !h.sessions.some((s) => s.workspace.id === w.id && midTurn(s.status)),
  )!
  await expect(c.call(h.name, 'workspace.switch', { id: w.id, branch: 'dd-other' })).rejects.toMatchObject({
    kind: 'dirty',
    message: 'uncommitted changes; commit or archive first',
  })
})

test("the mock's factory.rank orders a project's queue (queued, not blocked), as hostd's", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  const ranks = async () =>
    Object.fromEntries(
      (await c.call('local', 'factory.list', { project })).items
        .filter((i) => i.state === 'queued' && !i.blocked)
        .map((i) => [i.key, i.rank]),
    )
  await c.call('local', 'factory.enqueue', { project, key: 'ENG-142' })
  expect(await ranks()).toEqual({ 'ENG-142': 2, 'ENG-162': 5 }) // seeded by its ticket's priority
  expect(await c.call('local', 'factory.rank', { project, key: 'eng-162', before: 'eng-142' })).toMatchObject({
    rank: 1,
  })
  await c.call('local', 'factory.rank', { project, key: 'ENG-162', before: null })
  expect(await ranks()).toEqual({ 'ENG-142': 2, 'ENG-162': 3 })
  await expect(c.call('local', 'factory.rank', { project, key: 'ENG-165', before: null })).rejects.toThrow(
    'ENG-165 is blocked: only a queued item is ordered',
  )
  await expect(c.call('local', 'factory.rank', { project, key: 'ENG-160', before: null })).rejects.toThrow(
    'ENG-160 is pr: only a queued item is ordered',
  )
  await expect(c.call('local', 'factory.rank', { project, key: 'ENG-999', before: null })).rejects.toThrow(
    'no factory item ENG-999 in project p1',
  )
})

test("DD-138: the mock's factory.enqueue before a queued key places it there; one not queued refused first, as hostd's", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  const order = async () =>
    (await c.call('local', 'factory.list', { project })).items
      .filter((i) => i.state === 'queued' && !i.blocked)
      .sort((a, b) => a.rank - b.rank)
      .map((i) => i.key)
  expect(await order()).toEqual(['ENG-162'])
  await expect(c.call('local', 'factory.enqueue', { project, key: 'ENG-142', before: 'ENG-165' })).rejects.toThrow(
    'ENG-165 is not queued in this project', // blocked: no place in the queue
  )
  expect((await c.call('local', 'factory.list', { project })).items.some((i) => i.key === 'ENG-142')).toBe(false)
  await c.call('local', 'factory.enqueue', { project, key: 'ENG-142', before: null }) // null: last (priority 2: else first)
  expect(await order()).toEqual(['ENG-162', 'ENG-142'])
  await c.call('local', 'factory.enqueue', { project, key: 'API-88', before: 'eng-142' }) // no priority: else last
  expect(await order()).toEqual(['ENG-162', 'API-88', 'ENG-142'])
  // one on its blockers keeps no place: said so, as hostd's notes
  expect((await c.call('local', 'factory.enqueue', { project, key: 'ENG-151', before: 'ENG-162' })).notes).toEqual([
    { key: 'ENG-151', why: 'blocked' },
  ])
})

test("DD-131: the mock's factory.list carries the merge queue as hostd's: [factory.merge] projects' PRs, in order", async () => {
  const l = await createMockClient().call('local', 'factory.list', {})
  const prs = (p: string) => l.items.filter((i) => i.project === p && i.state === 'pr').map((i) => i.key)
  expect(l.mergeQueue[asProjectId('p1')]).toEqual(prs('p1')) // p1 has a rule
  expect(Object.keys(l.mergeQueue)).toEqual(['p1'])
})

test("DD-126: the mock's factory.list carries p1's release line as hostd's: its next tag, candidate and last tags", async () => {
  const l = await createMockClient().call('local', 'factory.list', {})
  expect(Object.keys(l.releases)).toEqual(['p1']) // p1 has a rule
  expect(l.releases[asProjectId('p1')]).toMatchObject({ next: 'v0.4.13', sha: l.signoff?.p1 })
  expect(l.releases[asProjectId('p1')]?.tags.map((x) => [x.tag, x.n])).toEqual([
    ['v0.4.12', 1],
    ['v0.4.11', 0],
  ])
})

test("the mock refuses another hub's enqueue with kind hub, and releases a queued item as moved, as hostd does", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  await c.call('local', 'hub.join', { hub: 'new' })
  const e = await c.call('local', 'factory.enqueue', { project, key: 'ENG-142', hub: 'old' }).catch((x: unknown) => x)
  expect(isKind(e, 'hub')).toBe(true)
  await c.call('local', 'factory.enqueue', { project, key: 'ENG-142', hub: 'new' })
  expect(await c.call('local', 'factory.release', { project, key: 'ENG-142', to: 'm2' })).toMatchObject({
    state: 'dropped',
    why: { code: 'moved' },
  })
})

test("the mock's hub enqueue runs a rid once, as hostd's once: its answer as it was then, kind done past ONCE_MS", async () => {
  const c = createMockClient(),
    project = asProjectId('p1'),
    put = (rid: string) => c.call('local', 'factory.enqueue', { project, key: 'ENG-142', hub: 'h', rid })
  await c.call('local', 'hub.join', { hub: 'h' })
  const first = structuredClone(await put('r1'))
  expect(first).toMatchObject({ items: [{ key: 'ENG-142', state: 'queued' }] })
  await c.call('local', 'factory.release', { project, key: 'ENG-142', to: 'm2' })
  await put('r2')
  expect(await put('r1')).toEqual(first) // not the item as it is now (dropped, then queued again)
  setSystemTime(new Date(Date.now() + ONCE_MS))
  try {
    expect(isKind(await put('r1').catch((x: unknown) => x), 'done')).toBe(true)
  } finally {
    setSystemTime()
  }
  const line = await c.call('local', 'factory.list', {})
  expect(line.items.filter((i) => i.key === 'ENG-142' && i.state === 'queued')).toHaveLength(1)
})

test("the mock's epic enqueue with a rid enqueues each child: the rid is the epic's call, not its children's", async () => {
  const c = createMockClient(),
    p = { project: asProjectId('p1'), key: 'ENG-150', rid: 'e1' },
    r = await c.call('local', 'factory.enqueue', p),
    keys = [...r.items.map((i) => i.key), ...r.skipped.map((x) => x.key)]
  const children = (await mockTickets().view('ENG-150')).children?.map((t) => t.key) ?? []
  expect(children).toHaveLength(2)
  expect(keys.toSorted()).toEqual(children.toSorted())
  expect(await c.call('local', 'factory.enqueue', p)).toEqual(r)
})

// The mock's hub as hostd's: its members joined by hub.set, a ticket placed on one by hub-policy's rules, a queued one
// moved (dropped as moved on its source), a started one refused.
test("the mock's hub places a ticket on one member and moves a queued one, as hostd's does", async () => {
  const c = createMockClient(),
    origin = 'github.com/me/demo',
    m = (name: string) => ({
      block: `Host ${name}\n  HostName ${name}.example`,
      known: `${name}.example ssh-ed25519 AAAA`,
    })
  await c.call('server-1', 'settings.setLocal', { project: asProjectId('p5'), patch: { factory: { wip: 3 } } })
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')] })
  expect((await c.call('server-1', 'factory.room', {})).hub).toBe('local')
  const placed = await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })
  expect(placed).toMatchObject({ host: 'server-1', state: 'placed' }) // local's demo: wip 1, its line busy
  await expect(c.call('local', 'hub.enqueue', { origin, key: 'API-88' })).rejects.toThrow(
    'API-88 is placed on server-1',
  )
  const item = async (host: string) => (await c.call(host, 'factory.list', {})).items.find((i) => i.key === 'API-88')
  expect((await item('server-1'))?.state).toBe('queued')
  await c.call('local', 'settings.setLocal', { project: asProjectId('p1'), patch: { factory: { wip: 9 } } })
  expect(await c.call('local', 'hub.move', { origin, key: 'API-88', to: 'local' })).toMatchObject({
    host: 'local',
    state: 'placed',
  })
  expect((await item('server-1'))?.why?.code).toBe('moved')
  expect((await item('local'))?.state).toBe('queued')
  expect((await c.call('local', 'hub.lines', {})).conflicts).toEqual([])
})

// Its tick, as hostd's: a member's intake ticket taken in and placed; a claim pending (its member halted) placed once
// it can be.
test("the mock's hub tick places the members' intake and its pending claims", async () => {
  const c = createMockClient(),
    origin = 'github.com/me/demo',
    p5 = asProjectId('p5'),
    m = (name: string) => ({
      block: `Host ${name}\n  HostName ${name}.example`,
      known: `${name}.example ssh-ed25519 AAAA`,
    })
  await c.call('server-1', 'settings.setLocal', {
    project: p5,
    patch: { factory: { wip: 3, intake: { status: 'Todo' } } },
  })
  await c.call('local', 'factory.halt', { project: asProjectId('p1'), on: true })
  await c.call('local', 'factory.halt', { project: p5, on: true })
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')] })
  expect(await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })).toMatchObject({ state: 'pending' })
  await c.call('local', 'factory.halt', { project: p5, on: false })
  const on = async (key: string) =>
    (await c.call('server-1', 'factory.list', {})).items.some((i) => i.key === key) || null
  await until(() => on('API-88'), 5000, 'API-88 placed by the tick')
  await until(() => on('ENG-151'), 5000, 'the intake ticket ENG-151 placed by the tick')
  expect((await c.call('local', 'hub.lines', {})).claims.map((x) => `${x.key} ${x.host} ${x.state}`)).toEqual([
    'API-88 server-1 placed',
    'ENG-151 server-1 placed',
  ])
}, 15_000)

// The policy's inputs as hostd gives them: the host's wip cap counts, and a member off line keeps its projects (the
// hub waits for it).
test("the mock's hub counts the host's wip cap and waits for a member off line", async () => {
  const c = createMockClient(),
    origin = 'github.com/me/demo',
    m = (name: string) => ({
      block: `Host ${name}\n  HostName ${name}.example`,
      known: `${name}.example ssh-ed25519 AAAA`,
    })
  await c.call('server-1', 'settings.setLocal', { project: asProjectId('p5'), patch: { factory: { wip: 3 } } })
  await c.call('server-1', 'settings.setHost', { patch: { factory: { wip: 0 } } })
  expect((await c.call('server-1', 'factory.room', {})).wip).toBe(0)
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')] })
  await c.call('local', 'hub.lines', {}) // its rooms read once
  const s1 = c.hosts().find((h) => h.name === 'server-1')!
  s1.connected = false
  try {
    expect(await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })).toMatchObject({
      state: 'pending',
      why: 'waits for server-1, off line',
    })
  } finally {
    s1.connected = true
  }
  const again = await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })
  expect(again.host).not.toBe('server-1') // its cap: no free place
})

test("the mock's hub waits for a member off line since before its first report", async () => {
  const c = createMockClient(),
    m = (name: string) => ({
      block: `Host ${name}\n  HostName ${name}.example`,
      known: `${name}.example ssh-ed25519 AAAA`,
    })
  const s1 = c.hosts().find((h) => h.name === 'server-1')!
  s1.connected = false
  try {
    await c.call('local', 'hub.set', { members: [m('local'), m('server-1')] })
    expect(await c.call('local', 'hub.enqueue', { origin: 'github.com/me/demo', key: 'API-88' })).toMatchObject({
      state: 'pending',
      why: "waits for server-1's first report",
    })
  } finally {
    s1.connected = true
  }
})

test("the mock's hub waits for a member it cannot reach at all, as hostd's for one never connected", async () => {
  const c = createMockClient(),
    m = (name: string) => ({
      block: `Host ${name}\n  HostName ${name}.example`,
      known: `${name}.example ssh-ed25519 AAAA`,
    })
  await c.call('local', 'hub.set', { members: [m('local'), m('gone')] })
  expect(await c.call('local', 'hub.enqueue', { origin: 'github.com/me/demo', key: 'API-88' })).toMatchObject({
    state: 'pending',
    why: "waits for gone's first report",
  })
  expect((await c.call('local', 'hub.lines', {})).rooms.map((r) => `${r.host} ${r.online}`)).toEqual([
    'local true',
    'gone false',
  ])
})

test("the mock refuses to release an item queued again after it started, as hostd's startedRun does", async () => {
  const c = createMockClient(),
    i = (await c.call('local', 'factory.list', {})).items.find((x) => x.state === 'waiting-human' && x.workspace)!
  await c.call('local', 'factory.resolve', { project: i.project, key: i.key, to: 'queued' })
  await expect(c.call('local', 'factory.release', { project: i.project, key: i.key, to: 'server-1' })).rejects.toThrow(
    'queued, started: only one not started moves',
  )
})

test("the mock runs a hub's rid once, as hostd's once, and its hub sends one with each placing", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  await c.call('local', 'hub.join', { hub: 'h' })
  const p = { project, key: 'API-88', hub: 'h', rid: 'r1' }
  const first = (await c.call('local', 'factory.enqueue', p)).items[0]!
  expect((await c.call('local', 'factory.enqueue', p)).items[0]).toMatchObject({ key: first.key, run: first.run })
  await c.call('local', 'hub.leave', { hub: 'h' })
  await c.call('local', 'hub.join', { hub: 'h2' }) // the move: h lets it go first
  expect(isKind(await c.call('local', 'factory.enqueue', p).catch((x: unknown) => x), 'hub')).toBe(true) // the hub first
  const m = (name: string) => ({
    block: `Host ${name}\n  HostName ${name}.example`,
    known: `${name}.example ssh-ed25519 AAAA`,
  })
  await c.call('local', 'hub.leave', { hub: 'h2' }) // free again: hub.set's join takes it
  await c.call('local', 'hub.set', { members: [m('local')] })
  await c.call('local', 'settings.setLocal', { project, patch: { factory: { wip: 9 } } })
  expect((await c.call('local', 'hub.enqueue', { origin: 'github.com/me/demo', key: 'ENG-151' })).rid).toEqual(
    expect.any(String),
  )
})

test("the mock's hub.set: a dropped member off line gets its hub.leave once it is back, as hostd's", async () => {
  const c = createMockClient(),
    m = (name: string) => ({
      block: `Host ${name}\n  HostName ${name}.example`,
      known: `${name}.example ssh-ed25519 AAAA`,
    })
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')] })
  const s1 = c.hosts().find((h) => h.name === 'server-1')!
  s1.connected = false
  try {
    await c.call('local', 'hub.set', { members: [m('local')] })
  } finally {
    s1.connected = true
  }
  expect((await c.call('server-1', 'factory.room', {})).hub).toBe('local') // off line: nothing reached it yet
  await c.call('local', 'hub.lines', {}) // the hub's next look: it is back
  expect((await c.call('server-1', 'factory.room', {})).hub).toBeNull()
})
