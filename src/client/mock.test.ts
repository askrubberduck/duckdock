import { expect, setSystemTime, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { type DockSettings, FACTORY_KINDS, type HostError, isKind, LIVE, midTurn, ONCE_MS } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { applyRow } from './host-rows.ts'
import { createMockClient, mockLimits, mockTickets } from './mock.ts'
import { newChat } from './store.ts'
import type { Client } from './types.ts'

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

const m = (name: string) => ({
  block: `Host ${name}\n  HostName ${name}.example`,
  known: `${name}.example ssh-ed25519 AAAA`,
})

test("the mock's hub enqueue runs a rid once, as hostd's once: its answer as it was then, kind done past ONCE_MS", async () => {
  const c = createMockClient(),
    project = asProjectId('p1'),
    put = (rid: string) => c.call('local', 'factory.enqueue', { project, key: 'ENG-142', hub: 'local', epoch: 1, rid })
  await c.call('local', 'hub.set', { members: [m('local')], epoch: 1 })
  await c.call('local', 'settings.setLocal', { project, patch: { factory: { wip: 9 } } })
  const first = structuredClone(await put('r1'))
  expect(first).toMatchObject({ items: [{ key: 'ENG-142', state: 'queued' }] })
  await c.call('local', 'factory.release', { project, key: 'ENG-142', to: 'm2', hub: 'local', epoch: 1 })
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

// The results are bounded, the record that a rid ran is not: a rid whose result went never runs again.
test("the mock never runs a rid twice, past its results' bound too", async () => {
  const c = createMockClient(),
    project = asProjectId('p1'),
    post = (rid: string) => c.call('local', 'board.say', { project, text: 'hi', rid })
  await post('r0')
  await Promise.all(Array.from({ length: 1000 }, (_, i) => post(`r${i + 1}`)))
  expect(isKind(await post('r0').catch((x: unknown) => x), 'done')).toBe(true)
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

test("the mock refuses an older epoch's hub call with kind hub, and releases a queued item as moved, as hostd does", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  await c.call('local', 'hub.join', { hub: 'new', epoch: 2 })
  await expect(c.call('local', 'hub.join', { hub: 'old', epoch: 1 })).rejects.toThrow('epoch 2')
  const r = await c
    .call('local', 'factory.enqueue', { project, key: 'ENG-142', hub: 'old', epoch: 1 })
    .catch((x: unknown) => x)
  expect(isKind(r, 'hub')).toBe(true)
  const q = (await c.call('local', 'factory.list', {})).items.find(
    (x) => x.project === project && x.state === 'queued' && !x.workspace,
  )!
  const release = { project, key: q.key, to: 'm2', hub: 'new', epoch: 2 }
  expect(
    isKind(await c.call('local', 'factory.release', { ...release, epoch: 1 }).catch((x: unknown) => x), 'hub'),
  ).toBe(true)
  expect(await c.call('local', 'factory.release', release)).toMatchObject({ state: 'dropped', why: { code: 'moved' } })
})

// The mock's hub as hostd's: its members joined by hub.set in its epoch, a ticket placed on one by hub-policy's rules,
// held there; a held one moved (dropped as moved on its source).
test("the mock's hub places a ticket on one member and moves a queued one, as hostd's does", async () => {
  const c = createMockClient(),
    origin = 'github.com/me/demo'
  await c.call('server-1', 'settings.setLocal', { project: asProjectId('p5'), patch: { factory: { wip: 3 } } })
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')], epoch: 1 })
  expect((await c.call('server-1', 'factory.room', {})).hub).toEqual({ name: 'local', epoch: 1 })
  const placed = await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })
  expect(placed).toMatchObject({ host: 'server-1', state: 'held' }) // local's demo: wip 1, its line busy
  const e = await c.call('local', 'hub.enqueue', { origin, key: 'API-88' }).catch((x: unknown) => x)
  expect([isKind(e, 'claimed'), (e as HostError).host]).toEqual([true, 'server-1'])
  const item = async (host: string) => (await c.call(host, 'factory.list', {})).items.find((i) => i.key === 'API-88')
  expect((await item('server-1'))?.state).toBe('queued')
  // a member's own enqueue of a key the hub gave another: refused, kind claimed
  const own = await c
    .call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'API-88' })
    .catch((x: unknown) => x)
  expect(isKind(own, 'claimed')).toBe(true)
  await c.call('local', 'settings.setLocal', { project: asProjectId('p1'), patch: { factory: { wip: 9 } } })
  expect(await c.call('local', 'hub.move', { origin, key: 'API-88', to: 'local' })).toMatchObject({
    host: 'local',
    state: 'held',
  })
  expect((await item('server-1'))?.why?.code).toBe('moved')
  expect((await item('local'))?.state).toBe('queued')
})

// hostd's drop: a member's put refused after its claim (no item made) frees the key for another member.
test("the mock's member drops its claim when its put is refused: another member's enqueue goes on", async () => {
  const c = createMockClient(),
    t = mockTickets()
  await c.call('server-1', 'settings.setLocal', { project: asProjectId('p5'), patch: { factory: { wip: 3 } } })
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')], epoch: 1 })
  await t.edit('API-88', { body: 'No kind line.' }) // readOf refuses it, after the claim
  try {
    const no = await c
      .call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'API-88' })
      .catch((x: unknown) => x)
    expect([no instanceof Error, isKind(no, 'claimed')]).toEqual([true, false])
  } finally {
    await t.edit('API-88', { body: undefined })
  }
  const r = await c.call('server-1', 'factory.enqueue', { project: asProjectId('p5'), key: 'API-88' })
  expect(r.items[0]).toMatchObject({ key: 'API-88' })
})

// Its tick, as hostd's: a member's intake ticket taken in and placed; a free claim (its member halted) placed once it
// can be.
test("the mock's hub tick places the members' intake and its free claims", async () => {
  const c = createMockClient(),
    origin = 'github.com/me/demo',
    p5 = asProjectId('p5')
  await c.call('server-1', 'settings.setLocal', {
    project: p5,
    patch: { factory: { wip: 3, intake: { status: 'Todo' } } },
  })
  await c.call('local', 'factory.halt', { project: asProjectId('p1'), on: true })
  await c.call('local', 'factory.halt', { project: p5, on: true })
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')], epoch: 1 })
  expect(await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })).toMatchObject({ state: 'free' })
  await c.call('local', 'factory.halt', { project: p5, on: false })
  const on = async (key: string) =>
    (await c.call('server-1', 'factory.list', {})).items.some((i) => i.key === key) || null
  await until(() => on('API-88'), 5000, 'API-88 placed by the tick')
  await until(() => on('ENG-151'), 5000, 'the intake ticket ENG-151 placed by the tick')
  expect(
    (await c.call('local', 'hub.lines', {})).claims
      .filter((x) => x.key === 'API-88' || x.key === 'ENG-151')
      .map((x) => `${x.key} ${x.host} ${x.state}`),
  ).toEqual(['API-88 server-1 held', 'ENG-151 server-1 held'])
}, 15_000)

// The policy's inputs as hostd gives them: the host's wip cap counts, and a member off line is no candidate.
test("the mock's hub counts the host's wip cap and places nothing on a member off line", async () => {
  const c = createMockClient(),
    origin = 'github.com/me/demo'
  await c.call('server-1', 'settings.setLocal', { project: asProjectId('p5'), patch: { factory: { wip: 3 } } })
  await c.call('server-1', 'settings.setHost', { patch: { factory: { wip: 0 } } })
  expect((await c.call('server-1', 'factory.room', {})).wip).toBe(0)
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')], epoch: 1 })
  await c.call('local', 'hub.lines', {}) // its rooms read once: the origin active
  const s1 = c.hosts().find((h) => h.name === 'server-1')!
  s1.connected = false
  try {
    expect((await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })).host).toBeNull()
  } finally {
    s1.connected = true
  }
  const again = await c.call('local', 'hub.enqueue', { origin, key: 'API-88' })
  expect(again.host).not.toBe('server-1') // its cap: no free place
})

// A member that never reported holds back every origin: the hub decides nothing till it joins.
test("the mock's hub activates no origin while a member never reported, off line or unreachable", async () => {
  for (const gone of ['server-1', 'gone']) {
    const c = createMockClient(),
      s1 = c.hosts().find((h) => h.name === 'server-1')!
    s1.connected = gone !== 'server-1'
    try {
      await c.call('local', 'hub.set', { members: [m('local'), m(gone)], epoch: 1 })
      const e = await c.call('local', 'hub.enqueue', { origin: 'github.com/me/demo', key: 'API-88' }).catch((x) => x)
      expect(isKind(e, 'hub')).toBe(true)
      expect((await c.call('local', 'hub.lines', {})).active).toEqual([])
    } finally {
      s1.connected = true
    }
  }
})

test("the mock refuses to release an item queued again after it started, as hostd's startedRun does", async () => {
  const c = createMockClient(),
    i = (await c.call('local', 'factory.list', {})).items.find((x) => x.state === 'waiting-human' && x.workspace)!
  await c.call('local', 'factory.resolve', { project: i.project, key: i.key, to: 'queued' })
  await c.call('local', 'hub.join', { hub: 'h', epoch: 1 })
  const e = await c
    .call('local', 'factory.release', { project: i.project, key: i.key, to: 'server-1', hub: 'h', epoch: 1 })
    .catch((x: unknown) => x)
  expect([isKind(e, 'started'), (e as Error).message]).toEqual([true, expect.stringContaining('queued, started')])
})

test("the mock runs a hub's rid once, as hostd's once, and refuses it in a later epoch", async () => {
  const c = createMockClient(),
    project = asProjectId('p1')
  await c.call('local', 'hub.set', { members: [m('local')], epoch: 1 })
  await c.call('local', 'settings.setLocal', { project, patch: { factory: { wip: 9 } } })
  const p = { project, key: 'API-88', hub: 'local', epoch: 1, rid: 'r1' }
  const first = (await c.call('local', 'factory.enqueue', p)).items[0]!
  expect((await c.call('local', 'factory.enqueue', p)).items[0]).toMatchObject({ key: first.key, run: first.run })
  await c.call('local', 'hub.join', { hub: 'h2', epoch: 2 }) // the hub moved
  expect(isKind(await c.call('local', 'factory.enqueue', p).catch((x: unknown) => x), 'hub')).toBe(true) // the hub first
})

test("the mock's hub.set: a dropped member off line gets its hub.leave once it is back, as hostd's", async () => {
  const c = createMockClient()
  await c.call('local', 'hub.set', { members: [m('local'), m('server-1')], epoch: 1 })
  const s1 = c.hosts().find((h) => h.name === 'server-1')!
  s1.connected = false
  try {
    await c.call('local', 'hub.set', { members: [m('local')], epoch: 1 })
  } finally {
    s1.connected = true
  }
  expect((await c.call('server-1', 'factory.room', {})).hub).toEqual({ name: 'local', epoch: 1 }) // off line: nothing reached it yet
  await c.call('local', 'hub.lines', {}) // the hub's next look: it is back
  expect((await c.call('server-1', 'factory.room', {})).hub).toBeNull()
})

test("the mock's board refuses an unknown project, as hostd does", async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.connected && h.projects.length)!
  await expect(c.call(h.name, 'board.seen', { project: asProjectId('nope') })).rejects.toThrow('no project nope')
  await expect(c.call(h.name, 'board.say', { project: asProjectId('nope'), text: 'x' })).rejects.toThrow('no project')
  expect((await c.call(h.name, 'board.say', { project: h.projects[0]!.id, text: 'x' })).author).toEqual({
    kind: 'human',
  })
})

test("the mock's feed levels follow hostd's rule: feedOff names the widest, a tag of one out of it is refused", async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.connected && h.sessions.some((s) => !s.archivedAt && !s.workspace.archivedAt))!
  const s = h.sessions.find((s) => !s.archivedAt && !s.workspace.archivedAt)!
  const off = () =>
    c
      .hosts()
      .find((x) => x.name === h.name)!
      .sessions.find((x) => x.id === s.id)!.feedOff
  const project = s.workspace.projectId
  await c.call(h.name, 'board.off', { session: s.id, off: true })
  expect(off()).toBe('chat')
  await expect(c.call(h.name, 'board.say', { project, text: `@${s.handle} look` })).rejects.toThrow(
    `@${s.handle} is out of the feed (off for it): untag it`,
  )
  await c.call(h.name, 'board.workspaceOff', { id: s.workspace.id, off: true })
  expect(off()).toBe('workspace')
  await c.call(h.name, 'settings.setHost', { patch: { feed: false } })
  await c.call(h.name, 'settings.setLocal', { project, patch: { feed: true } })
  expect(off()).toBe('host') // a project's on does not lift its host's off
  await c.call(h.name, 'settings.setHost', { patch: { feed: null } })
  await c.call(h.name, 'board.workspaceOff', { id: s.workspace.id, off: false })
  await c.call(h.name, 'board.off', { session: s.id, off: false })
  expect(off()).toBeUndefined()
})

test("the mock's app layer: the client's dock.json on every host, merged under the host as hostd's", async () => {
  const c = createMockClient(() => ({ branchPrefix: 'app/', factory: { maxTurns: 7 } }))
  const p1 = asProjectId('p1')
  expect(await c.call('local', 'settings.get', { project: p1 })).toMatchObject({
    app: { branchPrefix: 'app/' },
    effective: { branchPrefix: 'app/', factory: { maxTurns: 7 } },
    from: { branchPrefix: 'app', 'factory.maxTurns': 'app' },
  })
  await c.call('local', 'settings.setHost', { patch: { branchPrefix: 'me/' } })
  expect((await c.call('local', 'settings.get', {})).from).toMatchObject({ branchPrefix: 'host' })
})

test("the mock's repo layer: dock.json's repos by origin on every host's trusted copy, as hostd's", async () => {
  let d: DockSettings = {
    branchPrefix: 'app/',
    repos: {
      'github.com/me/demo': { branchPrefix: 'demo/', env: { T: '${secret:NPM}' }, factory: { on: true, maxTurns: 4 } },
    },
  }
  const c = createMockClient(() => d)
  const demo = (h: string) =>
    c
      .hosts()
      .find((x) => x.name === h)!
      .projects.find((p) => p.name === 'demo')!
  expect(await c.call('local', 'settings.get', { project: demo('local').id })).toMatchObject({
    repoHeld: true,
    effective: { branchPrefix: 'app/' },
  })
  await c.call('local', 'secret.set', { name: 'NPM', value: 'n' })
  for (const [h, missing] of [
    ['local', undefined],
    ['server-1', ['NPM']],
  ] as [string, string[] | undefined][]) {
    await c.call(h, 'project.setTrust', { project: demo(h).id, mode: 'trusted' })
    const v = await c.call(h, 'settings.get', { project: demo(h).id })
    expect(v).toMatchObject({
      repo: d.repos!['github.com/me/demo'],
      effective: { branchPrefix: 'demo/', factory: { maxTurns: 4 } },
      from: { branchPrefix: 'repo', 'factory.maxTurns': 'repo' },
    })
    expect([v.repoHeld, v.repoMissing]).toEqual([undefined, missing])
  }
  const notes = await c.call('local', 'settings.get', { project: asProjectId('p3') })
  expect(notes.repo).toBeUndefined()
  expect(notes.from).toMatchObject({ branchPrefix: 'app' })
  // A dock every host refuses: each host's in failed, none thrown; the hosts keep the one before.
  d = { repos: { x: { env: { PATH: '/x' } } } }
  const failed = await c.dockChanged!()
  expect(failed.map((f) => f.host)).toEqual(c.hosts().map((h) => h.name))
  expect(failed[0]!.error).toContain('dock.repos.x.env.PATH may only be set')
  expect((await c.call('local', 'settings.get', { project: demo('local').id })).effective.branchPrefix).toBe('demo/')
})

test("the mock's settings.useRepo: an untrusted copy opts in to its repo layer alone, as hostd's", async () => {
  const c = createMockClient(() => ({ repos: { 'github.com/me/demo': { branchPrefix: 'demo/' } } }))
  const p = c
    .hosts()
    .find((x) => x.name === 'local')!
    .projects.find((x) => x.name === 'demo')!
  const get = () => c.call('local', 'settings.get', { project: p.id })
  expect(await get()).toMatchObject({ repoHeld: true, effective: { branchPrefix: 'duckdock/' } })
  await c.call('local', 'settings.useRepo', { project: p.id, on: true })
  const v = await get()
  expect(v).toMatchObject({ useRepo: true, effective: { branchPrefix: 'demo/' } })
  expect([v.repoHeld, v.trust?.state === 'trusted']).toEqual([undefined, false])
  await c.call('local', 'settings.useRepo', { project: p.id, on: false })
  expect(await get()).toMatchObject({ repoHeld: true, effective: { branchPrefix: 'duckdock/' } })
})

test("the mock's app MCP servers: a secret a host lacks marks the server there, as hostd's mcpMissing", async () => {
  const env = { T: '${secret:LINEAR_TOKEN}' }
  const c = createMockClient(() => ({ mcp: { lin: { command: 'lin', env, repos: [] } } }))
  await c.call('local', 'settings.setHost', { patch: { env: null } }) // the seed's
  await c.call('local', 'settings.setHost', { patch: { env: { GH: '${secret:GH_TOKEN}' } } }) // spread under its env
  expect((await c.call('local', 'settings.get', {})).mcpMissing).toEqual({ lin: ['GH_TOKEN', 'LINEAR_TOKEN'] })
  await c.call('local', 'settings.setHost', { patch: { env: null } })
  expect((await c.call('local', 'settings.get', {})).mcpMissing).toEqual({ lin: ['LINEAR_TOKEN'] })
  await c.call('local', 'secret.set', { name: 'LINEAR_TOKEN', value: 'v' })
  expect((await c.call('local', 'settings.get', {})).mcpMissing).toBeUndefined()
  await c.call('local', 'settings.setHost', { patch: { mcp: { lin: { command: 'lin', repos: [] } } } }) // the host's wins
  await c.call('local', 'secret.delete', { name: 'LINEAR_TOKEN' })
  expect((await c.call('local', 'settings.get', {})).mcpMissing).toBeUndefined()
})

test("the mock's Project.layout follows hostd's: a folder's chats, a repo's workspaces, a local layout over both", async () => {
  const c = createMockClient()
  const layout = (id: string) => c.hosts()[0]!.projects.find((p) => p.id === id)?.layout
  expect([layout('p1'), layout('p3')]).toEqual(['workspaces', 'chats']) // demo, notes
  await c.call('local', 'settings.setLocal', { project: asProjectId('p1'), patch: { layout: 'chats' } })
  expect(layout('p1')).toBe('chats')
  await c.call('local', 'settings.setLocal', { project: asProjectId('p1'), patch: { layout: null } })
  expect(layout('p1')).toBe('workspaces')
})

test('a folder chat with a PR and no folder workspace yet is refused at workspace.create, as hostd does: no chat starts', async () => {
  const m = createMockClient(),
    calls: string[] = []
  const c: Client = { ...m, call: (host, method, p) => (calls.push(method), m.call(host, method, p)) }
  await expect(
    newChat(c, 'local', { path: '/Users/me/code/web', mode: 'folder', pr: 7, agent: 'claude' }),
  ).rejects.toThrow('pr takes a worktree workspace and no branch')
  expect(calls).toEqual(['project.add', 'workspace.list', 'workspace.create'])
})

test("the mock's hosts updates name what changed: a copy folded from them equals hosts() after a run", async () => {
  const speed = mockLimits.speed
  mockLimits.speed = 10
  const c = createMockClient()
  let copy = structuredClone(c.hosts())
  let rows = 0
  c.on((u) => {
    if (u.type !== 'hosts') return
    if (!u.host) return void (copy = structuredClone(c.hosts()))
    const i = copy.findIndex((h) => h.name === u.host)
    copy[i] = u.change
      ? (rows++, applyRow(copy[i]!, structuredClone(u.change)))
      : structuredClone(c.hosts().find((h) => h.name === u.host)!)
  })
  // After each step: a whole-host update would mend what an earlier wrong change broke.
  const step = async <T>(p: Promise<T>) => {
    const r = await p
    expect(copy).toEqual(structuredClone(c.hosts()))
    return r
  }
  try {
    const h = 'local'
    const project = (await step(c.call(h, 'project.add', { path: '/Users/me/code/web' }))).id
    await step(c.call(h, 'project.rename', { id: project, name: 'web2' }))
    const ws = await step(c.call(h, 'workspace.create', { project, mode: 'worktree' }))
    const s = await step(c.call(h, 'session.create', { workspace: ws.id, agent: 'claude' }))
    await step(c.call(h, 'session.rename', { session: s.id, title: 'named' })) // labels its workspace too
    await step(c.call(h, 'session.send', { session: s.id, text: 'hello there' }))
    await step(c.call(h, 'session.configure', { session: s.id, model: 'opus' }))
    await step(c.call(h, 'workspace.rename', { id: ws.id, label: 'with a chat' }))
    await step(c.call(h, 'project.setTrust', { project, mode: 'ask' }))
    await step(until(() => c.hosts()[0]!.sessions.find((x) => x.id === s.id)?.status === 'idle'))
    await step(c.call(h, 'session.archive', { session: s.id }))
    await step(c.call(h, 'session.restore', { session: s.id }))
    await step(c.call(h, 'session.remove', { session: s.id }))
    await step(until(() => c.hosts()[0]!.workspaces.find((x) => x.id === ws.id)?.setup?.state === 'ok'))
    await step(c.call(h, 'workspace.remove', { id: ws.id }))
    await step(c.call(h, 'project.remove', { id: project }))
    expect(rows).toBeGreaterThan(10)
  } finally {
    mockLimits.speed = speed
  }
})

test('the mock archives and restores a chat as hostd does: its turn stopped, the same refusals', async () => {
  const c = createMockClient()
  const h = c.hosts().find((h) => h.name === 'local')!
  const { items } = await c.call(h.name, 'factory.list', {})
  const line = new Set(
    items.flatMap((i) => [
      ...(i.session && LIVE.includes(i.state) ? [i.session] : []),
      ...(i.reviewer && i.state === 'reviewing' ? [i.reviewer] : []),
    ]),
  )
  const s = h.sessions.find((s) => midTurn(s.status) && !line.has(s.id) && !s.workspace.archivedAt)!
  const err = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: Error) => e.message,
    )
  expect(await err(c.call(h.name, 'session.restore', { session: s.id }))).toBe(`chat ${s.title} is not archived`)
  const a = await c.call(h.name, 'session.archive', { session: s.id })
  expect([a.status, typeof a.archivedAt]).toEqual(['idle', 'number'])
  expect(await err(c.call(h.name, 'session.archive', { session: s.id }))).toBe(`chat ${s.title} is archived already`)
  expect(await err(c.call(h.name, 'session.send', { session: s.id, text: 'x' }))).toBe(
    `chat ${s.title} is archived; restore it first`,
  )
  expect((await c.call(h.name, 'session.restore', { session: s.id })).archivedAt).toBeUndefined()
  const held = h.sessions.find((s) => line.has(s.id))!
  expect(await err(c.call(h.name, 'session.archive', { session: held.id }))).toBe(
    `chat ${held.title} works for a factory item; resolve the item first`,
  )
})

// As hostd: owner/repo clones by gh, refused where gh has no login; a created repo is the project's origin and is on
// GitHub after; a project made without github has no remote.
test("the mock's clone and create follow hostd's gh rules", async () => {
  const c = createMockClient()
  const gh = await c.call('server-1', 'project.clone', { url: 'me/x', path: '~/src/x' }).catch((e: Error) => e)
  expect(isKind(gh, 'gh')).toBe(true)
  const r = await c.call('local', 'project.create', { name: 'dd206', parent: '~/code', github: { owner: 'me' } })
  expect(r.project).toMatchObject({
    origin: 'https://github.com/me/dd206.git',
    approvedOrigin: 'https://github.com/me/dd206.git',
  })
  expect(
    (await c.call('local', 'project.match', { origin: r.github && 'url' in r.github ? r.github.url : '' })).map(
      (p) => p.id,
    ),
  ).toEqual([r.project.id])
  expect((await c.call('local', 'gh.repos', {})).repos.map((x) => x.name)).toContain('me/dd206')
  await expect(
    c.call('local', 'project.create', { name: 'dd206', parent: '~', github: { owner: 'me' } }),
  ).rejects.toThrow(/exists on GitHub/)
  const bare = await c.call('local', 'project.create', { name: 'dd206b', parent: '~/code' })
  expect(bare.project).toMatchObject({ origin: null, approvedOrigin: null })
})

test("the mock's new folders stay on their host and in their mock", async () => {
  const c = createMockClient()
  await c.call('local', 'fs.mkdir', { path: '/srv/dd206' })
  expect(await c.call('server-1', 'fs.mkdir', { path: '/srv/dd206' })).toEqual({ path: '/srv/dd206' })
  const names = (x: { dirs: { name: string }[] }) => x.dirs.map((d) => d.name)
  expect(names(await createMockClient().call('local', 'fs.list', { path: '/srv' }))).not.toContain('dd206')
})

test("the mock answers a chat's run asks as hostd: the rules first, then an auto chat's reviewer, stopped on 3 denies", async () => {
  const speed = mockLimits.speed
  mockLimits.speed = 20
  const c = createMockClient(),
    h = 'local'
  try {
    const project = (await c.call(h, 'project.add', { path: '/Users/me/code/web' })).id
    const ws = await c.call(h, 'workspace.create', { project, mode: 'worktree' })
    await c.call(h, 'settings.setHost', {
      patch: {
        permissions: {
          rules: { push: { prefix: [['git'], ['push']], decision: 'deny', why: 'not from here' } },
          review: { model: { agent: 'claude', model: 'haiku' } },
        },
      },
    })
    const s = await c.call(h, 'session.create', { workspace: ws.id, agent: 'claude', permission: 'auto' })
    const chat = () =>
      c
        .hosts()
        .find((x) => x.name === h)!
        .sessions.find((x) => x.id === s.id)!
    const resolved = async () =>
      (await c.call(h, 'session.events', { session: s.id, since: 0 })).flatMap((e) =>
        e.type === 'approval_resolved' ? [[e.by, e.decision]] : [],
      )
    const run = async (command: string, status: 'idle' | 'needs-approval') => {
      const was = chat().lastSeq
      await c.call(h, 'session.send', { session: s.id, text: `run ${command}` })
      await until(() => chat().lastSeq > was + 3 && chat().status === status)
    }
    await run('git push', 'idle')
    await run('ls', 'idle')
    expect(await resolved()).toEqual([
      ['rule', 'deny'],
      ['reviewer', 'allow'],
    ])
    await run('rm -rf x', 'needs-approval')
    expect((await resolved()).slice(2)).toEqual([
      ['reviewer', 'deny'],
      ['reviewer', 'deny'],
      ['reviewer', 'deny'],
    ])
    expect([chat().autoStop, chat().approval?.tool]).toEqual(['row', 'Bash'])
    await c.call(h, 'session.approve', { session: s.id, id: chat().approval!.id, decision: 'allow' })
    expect(chat().autoStop).toBeUndefined()
    // allowed by hand: the agent says what it ran
    await until(() => chat().status === 'idle')
    const said = (await c.call(h, 'session.events', { session: s.id, since: 0 })).flatMap((e) =>
      e.type === 'assistant_text' ? [e.text] : [],
    )
    expect(said.at(-1)).toBe('Ran rm -rf x.')
  } finally {
    mockLimits.speed = speed
  }
})

// R2-6: the mock pauses and resumes its queue by hostd's rules, not its own copy.
test("the mock's queue: a Stop pauses it, a steer resumes it and sends the row", async () => {
  const c = createMockClient()
  const h = c
    .hosts()
    .find((h) => h.connected && h.sessions.some((s) => s.status === 'working' && s.agent === 'claude'))!
  const id = h.sessions.find((s) => s.status === 'working' && s.agent === 'claude')!.id
  const row = () =>
    c
      .hosts()
      .find((x) => x.name === h.name)!
      .sessions.find((s) => s.id === id)!
  await c.call(h.name, 'session.send', { session: id, text: 'queued one', rid: 'r1' })
  expect(row().queue?.map((q) => [q.text, q.rid])).toEqual([['queued one', 'r1']])
  await c.call(h.name, 'session.interrupt', { session: id })
  expect(row()).toMatchObject({ status: 'idle', queuePaused: true })
  await c.call(h.name, 'session.queue', { session: id, id: row().queue![0]!.id, action: 'steer' })
  expect(row().queue).toBeUndefined()
  const said = async () =>
    (await c.call(h.name, 'session.events', { session: id, since: 0 })).some(
      (e) => e.type === 'user' && e.text === 'queued one',
    )
  await until(said, 5000, 'its user event')
})
