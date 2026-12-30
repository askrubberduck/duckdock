import { expect, test } from 'bun:test'

import { nativeName, tmuxNew } from '../lib/tmux.ts'
import { type DockSettings, isKind, waitIdOf, placeOf } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'
import { applyRow } from './hosts/rows.ts'
import { createMockClient, mockLimits, mockTickets } from './mock.ts'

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

test('the mock refuses on a halted line what hostd refuses, and journals the note of an act', async () => {
  const c = createMockClient(),
    list = () => c.call('local', 'factory.list', {}),
    item = async (key: string) => (await list()).items.find((x) => x.key === key)!
  const doc = await item('ENG-164')
  const choose = () =>
    c.call('local', 'factory.act', {
      project: doc.project,
      key: doc.key,
      wait: waitIdOf(doc, 'choose'),
      act: { do: 'choose', outcome: 'accept' },
    })
  await c.call('local', 'factory.halt', { project: doc.project, on: true })
  await expect(choose()).rejects.toThrow('the line is halted: ENG-164 waits for it to run again')
  await c.call('local', 'factory.halt', { project: doc.project, on: false })
  expect(placeOf(await choose())).toBe('accepted')
  const pr = (await list()).items.find((x) => waitIdOf(x, 'sign') !== undefined && placeOf(x) === 'merge')!
  await c.call('local', 'factory.act', {
    project: pr.project,
    key: pr.key,
    wait: waitIdOf(pr, 'sign'),
    act: { do: 'sign', note: 'read it' },
  })
  expect((await list()).log.filter((l) => l.key === pr.key).map((l) => l.reason)).toContain(
    `accepted by the human at ${pr.sha!.slice(0, 12)}: read it`,
  )
})

test("the mock's repo layer: dock.json's repos by origin on every host's trusted copy, as hostd's", async () => {
  let d: DockSettings = {
    branchPrefix: 'app/',
    repos: {
      'github.com/me/demo': {
        branchPrefix: 'demo/',
        env: { T: '${secret:NPM}' },
        factory: { on: true, maxTurns: 4 },
        plan: false,
      },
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
    under: { repo: { plan: true, branchPrefix: 'app/' }, local: { plan: true, branchPrefix: 'app/' } },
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
      under: { repo: { plan: true, branchPrefix: 'app/' }, local: { plan: false, branchPrefix: 'demo/' } },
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

test("the mock's hosts updates name what changed: a copy folded from them equals its own rows after a run", async () => {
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
    expect(copy).toEqual(structuredClone(c.db()))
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

test("a chat open in its agent's terminal holds the mock's archive and remove as hostd's; force ends that terminal", async () => {
  const c = createMockClient(),
    h = 'local'
  const project = (await c.call(h, 'project.add', { path: '/Users/me/code/held' })).id
  const opened = async () => {
    const w = await c.call(h, 'workspace.create', { project, mode: 'worktree' }),
      s = await c.call(h, 'session.create', { workspace: w.id, agent: 'claude' })
    await c.call(h, 'session.release', { session: s.id })
    let ended = 0
    const exit = () => void ended++
    const o = { cols: 80, rows: 24, by: 'mac', env: {}, data() {}, size() {}, room: () => true, exit }
    c.terminal!({ ...o, host: h, argv: tmuxNew(nativeName(s.id), '/') })
    return { id: w.id, session: s.id, ended: () => ended }
  }
  for (const m of ['session.archive', 'session.remove', 'workspace.archive', 'workspace.remove'] as const) {
    const x = await opened()
    const go = (force?: true) => c.call(h, m, { id: x.id, session: x.session, ...(force && { force }) })
    expect(isKind(await go().catch((e: unknown) => e), 'busy')).toBe(true)
    expect([(await c.call(h, 'host.terms', {})).sessions, x.ended()]).toEqual([[x.session], 0])
    await go(true)
    expect([(await c.call(h, 'host.terms', {})).sessions, x.ended()]).toEqual([[], 1])
  }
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
    const ap = chat().approval!.id
    await c.call(h, 'session.approve', { session: s.id, id: ap, decision: 'allow' })
    expect(chat().autoStop).toBeUndefined()
    // as hostd: a stop on an ask that no longer waits is refused
    await expect(c.call(h, 'session.approve', { session: s.id, id: ap, decision: 'deny', stop: true })).rejects.toThrow(
      /no pending approval/,
    )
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
