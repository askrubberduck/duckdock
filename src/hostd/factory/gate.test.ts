// The factory's gate (factory/gate.ts): a builder's proposal, the human's go, clarify, defer and kill,
// and the intake of tickets. Scripted agents, a fake gh, the tracker as a relaying client.
import { afterEach, describe, expect, test } from 'bun:test'

import {
  placeOf,
  AGENT_METHODS,
  type FactoryItem,
  type FactoryMetrics,
  originKey,
  type Session,
  type Workspace,
  type GateVerdict,
} from '../../protocol.ts'
import { openDb } from '../db.ts'
import {
  putAt,
  act,
  aTick,
  cleanup,
  fakeFetch,
  fakeGh,
  line,
  linearMove,
  type Mode,
  polls,
  ticketAt,
  until,
  seats,
  worded,
} from '../hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// The factory gate (factory/factory.ts propose, gate): a line builder's proposal waits for the human's go; a go gets its ticket in the mapped tracker. Scripted agents, a fake gh.
describe('a proposal through the gate', () => {
  // Linear as recorded: the started move (issue, issueUpdate), a create (teams, issueCreate) and its relation.
  let fail: Response | null = null,
    held: Promise<void> | null = null
  const calls = fakeFetch(/linear\.app/, async (r) => {
    const q: string = r.body.query
    if (fail && q.includes('issueCreate')) return fail.clone()
    if (held && q.includes('issueCreate')) await held
    return q.includes('teams(')
      ? { data: { teams: { nodes: [{ id: 'team-1' }] } } }
      : q.includes('issueCreate')
        ? {
            data: {
              issueCreate: {
                success: true,
                issue: { id: 'uuid-42', identifier: 'ENG-42', url: 'https://linear.app/x/issue/ENG-42' },
              },
            },
          }
        : q.includes('issueRelationCreate')
          ? { data: { issueRelationCreate: { success: true } } }
          : linearMove(r)
  })
  afterEach(() => void ((fail = null), (held = null)))
  const creates = () => calls.filter((x) => x.body.query.includes('issueCreate')).length
  // The repo mapped to Linear's ENG, synced here; the project trusted (a create is a write).
  async function mapped(c: Awaited<ReturnType<typeof line>>['c'], p: Awaited<ReturnType<typeof line>>['p']) {
    await c.call('project.setTrust', { project: p.id, mode: 'trusted' })
    await c.call('secret.set', { name: 'DUCKDOCK_LINEAR_KEY', value: 'lin_api_x' })
    await c.call('tracker.sync', {
      trackers: { linear: {}, repos: { [originKey(p.origin!)!]: { tracker: 'linear', team: 'ENG' } } },
    })
  }

  // ENG-1 working on the line, its builder's token in hand.
  async function builder(factory: object = {}, mode: Mode = 'hang') {
    const l = await line(mode, factory)
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await l.reach('ENG-1', 'build')
    const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
    const propose = (title: string, t = token) =>
      l.c.call<{ key: string }>('factory.propose', { token: t, title, prompt: `do ${title}` })
    return { ...l, token, propose }
  }

  test("a builder's proposals lie put off and ask nothing: no wip place, no chat; a fourth from the run, another chat or the reviewer is refused", async () => {
    const { c, p, propose, list, reach, a } = await builder({ wip: 2 })
    expect([(await propose('a')).key, (await propose('b')).key, (await propose('c')).key]).toEqual([
      'FP-1',
      'FP-2',
      'FP-3',
    ])
    await expect(propose('d')).rejects.toThrow('this run has proposed 3 tasks already')
    const fp = (await list()).items.find((i) => i.key === 'FP-1')!
    expect(fp).toMatchObject({
      state: 'deferred',
      waits: [],
      spawnedFrom: 'ENG-1',
      source: 'agent',
      reason: null,
      prompt: 'a\n\ndo a',
    })
    expect((await list()).log.find((l) => l.key === 'FP-1')).toMatchObject({
      from: null,
      to: 'deferred',
      reason: 'from ENG-1 run 1',
    })
    // wip 2: ENG-2 starts beside ENG-1, the three proposals hold no place
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
    await reach('ENG-2', 'build')
    // working comes before its chat starts: wait for that chat, then a tick in which the proposals start none
    await until(async () => (await list()).items.find((i) => i.key === 'ENG-2')?.session, 10_000, "ENG-2's chat")
    await aTick()
    expect((await list()).items.map((i) => `${i.key} ${i.state}`).sort()).toEqual([
      'ENG-1 build',
      'ENG-2 build',
      'FP-1 deferred',
      'FP-2 deferred',
      'FP-3 deferred',
    ]) // created in one ms: no order
    expect(await c.call<Session[]>('session.list')).toHaveLength(2)
    // a chat off the line
    const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'side' })
    const side = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await c.call('session.send', { session: side.id, text: 'hi' })
    await until(() => a.tokens[2] ?? null, 10_000, "the side chat's agent")
    await expect(propose('e', a.tokens[2])).rejects.toThrow('this chat builds no item now')
    const { listed } = await import('../../mcp/mcp.ts') // the tool: in a builder chat alone
    expect(
      listed({ write: true, tickets: true, builder: true })
        .filter((t) => t.name.startsWith('factory'))
        .map((t) => t.name),
    ).toEqual(['factory_propose', 'factory_ask', 'factory_dispute', 'factory_already'])
    expect(listed({ write: true, tickets: true, reviewer: true }).some((t) => t.name === 'factory_propose')).toBe(false)
  }, 30_000)

  test('the reviewer cannot propose; the builder still can while its item is reviewed', async () => {
    const { c, p, reach, a, list } = await line('commit', { ...seats(1) })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    await reach('ENG-1', 'review')
    const i = await until(() => a.revs[0]?.token ?? null, 10_000, 'the reviewer')
    await expect(c.call('factory.propose', { token: i, title: 'x', prompt: 'y' })).rejects.toThrow(
      'this chat builds no item now',
    )
    expect(await c.call('factory.propose', { token: a.tokens[0], title: 'x', prompt: 'y' })).toEqual({ key: 'FP-1' })
    expect((await list()).items).toHaveLength(2)
  }, 20_000)

  test("the human's verdicts on a proposal: go queues it, kill drops it; theirs alone", async () => {
    expect(AGENT_METHODS).not.toContain('factory.act')
    expect(AGENT_METHODS).toContain('factory.propose')
    const { c, p, propose, item, list } = await builder()
    await propose('a')
    await expect(propose('a')).rejects.toThrow('the same task is FP-1 (deferred)') // not counted for the run
    await expect(c.call('factory.enqueue', { project: p.id, key: 'fp-1' })).rejects.toThrow(
      'FP-1 is already on the line (deferred)',
    )
    for (const x of ['b', 'c']) await propose(x)
    const gate = async (key: string, verdict: GateVerdict, note = '') =>
      worded(await act(c, p.id, key, { do: verdict, note }))
    expect(await gate('fp-1', 'go')).toMatchObject({ key: 'FP-1', state: 'queued', reason: 'by the human' })
    await expect(gate('FP-1', 'go')).rejects.toThrow(
      'FP-1 is at queued: only a proposed or deferred item is at the gate',
    )
    expect(await gate('FP-3', 'kill', 'not now')).toMatchObject({ state: 'dropped', reason: 'not now' })
    await expect(gate('ENG-1', 'kill')).rejects.toThrow('ENG-1 is at build')
    expect((await list()).log.filter((l) => l.key !== 'ENG-1').map((l) => `${l.key} ${l.from} ${l.to}`)).toEqual([
      'FP-1 null deferred',
      'FP-2 null deferred',
      'FP-3 null deferred',
      'FP-1 deferred queued',
      'FP-3 deferred dropped',
    ])
    // no tracker for this repo: it goes on as FP-1, waiting for ENG-1's wip place
    await aTick()
    expect(await item('FP-1')).toMatchObject({ state: 'queued' })
    // runs from their go on: FP-3, killed at the gate, never was one; FP-1 is
    const [m] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect([m!.closed.dropped, m!.limited.n]).toEqual([0, 2])
  }, 30_000)

  test("go with the repo's tracker: a ticket (relates to its source's), the item on the line under its key; a failure: as FP-<n>", async () => {
    const { c, p, propose, list, item } = await builder()
    await mapped(c, p)
    await propose('Extract the store')
    await propose('b')
    await act(c, p.id, 'FP-1', { do: 'go' })
    const it = await until(async () => (await item('ENG-42')) ?? null, 10_000, "under the ticket's key")
    expect(it).toMatchObject({
      state: 'queued',
      spawnedFrom: 'ENG-1',
      source: 'agent',
      prompt: 'Extract the store\n\ndo Extract the store',
    })
    expect(await item('FP-1')).toBeUndefined()
    const made = calls.find((x) => x.body.query.includes('issueCreate'))
    expect(made!.body.variables.input).toMatchObject({
      teamId: 'team-1',
      title: 'Extract the store',
      description: 'Kind: code\n\ndo Extract the store',
    }) // the ticket is its spec from now on
    expect(calls.find((x) => x.body.query.includes('issueRelationCreate'))!.body.variables.input).toEqual({
      issueId: 'uuid-42',
      relatedIssueId: 'uuid-ENG-1',
      type: 'related',
    })
    expect((await list()).log.filter((l) => l.key === 'ENG-42').map((l) => `${l.from} ${l.to} ${l.reason}`)).toEqual([
      'null deferred from ENG-1 run 1',
      'deferred queued by the human',
      'queued queued ticket for FP-1',
    ])
    fail = new Response('{}', { status: 503 })
    await act(c, p.id, 'FP-2', { do: 'go' })
    await until(
      async () => (await list()).log.find((l) => l.key === 'FP-2' && l.reason?.startsWith('tracker:')) ?? null,
      10_000,
      'the tracker note',
    )
    await aTick()
    expect(await item('FP-2')).toMatchObject({ state: 'queued' })
  }, 30_000)

  test('the rename is one transaction: a failed log rename leaves the item and its log under FP-1', async () => {
    const { c, p, propose, item, list, home } = await builder()
    await mapped(c, p)
    const db = openDb(home)
    db.raw.run(
      "CREATE TRIGGER no_rename BEFORE UPDATE OF key ON factory_log BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await propose('a')
    await act(c, p.id, 'FP-1', { do: 'go' })
    expect((await reachState(item, 'FP-1', 'hold')).reason).toContain('disk full')
    expect(await item('ENG-42')).toBeUndefined()
    expect((await list()).log.some((l) => l.key === 'ENG-42')).toBe(false)
  }, 30_000)

  test('a proposal is one write: a failed log row leaves no item, so the run still gets only 3', async () => {
    const { propose, list, home } = await builder()
    const db = openDb(home)
    db.raw.run(
      "CREATE TRIGGER no_log BEFORE INSERT ON factory_log WHEN NEW.to_state = 'deferred' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(propose('a')).rejects.toThrow('disk full')
    db.raw.run('DROP TRIGGER no_log')
    expect((await list()).items.filter((i) => i.key !== 'ENG-1')).toEqual([])
    for (const x of ['b', 'c', 'd']) await propose(x)
    await expect(propose('e')).rejects.toThrow('this run has proposed 3 tasks already')
    expect((await list()).items.filter((i) => i.key !== 'ENG-1').length).toBe(3)
  }, 30_000)

  test('[factory] proposals = 0: a run proposes nothing', async () => {
    const { propose, list } = await builder({ proposals: 0 })
    await expect(propose('e')).rejects.toThrow('[factory] proposals = 0 in this project')
    expect((await list()).items.filter((i) => i.key !== 'ENG-1')).toEqual([])
  }, 30_000)

  test('a create cut short (a restart) is not made again: the item goes on as FP-<n>, told to check the tracker for a duplicate', async () => {
    const { c, p, propose, item, list, home } = await builder()
    await mapped(c, p)
    let release = () => {}
    held = new Promise((r) => (release = r))
    await propose('a')
    await propose('b')
    await act(c, p.id, 'FP-1', { do: 'go' })
    await until(() => creates() === 1 || null, 10_000, "FP-1's create out")
    const db = openDb(home),
      fileOf = (k: string) =>
        (db.raw.query('SELECT file FROM factory_items WHERE key = ?').get(k) as { file: number }).file
    expect(fileOf('FP-1')).toBe(2) // marked before the call
    putAt(db.raw, 'queued', "key = 'FP-2'")
    db.raw.run("UPDATE factory_items SET file = 2 WHERE key = 'FP-2'") // as a restart finds one whose create was out
    const note = 'ticket create interrupted: check the tracker for a duplicate'
    await until(
      async () => (await list()).log.find((l) => l.key === 'FP-2' && l.reason === note) ?? null,
      10_000,
      'its note',
    )
    expect(await item('FP-2')).toMatchObject({ state: 'queued', reason: note })
    expect(fileOf('FP-2')).toBe(0)
    expect(creates()).toBe(1)
    release()
    await until(async () => (await item('ENG-42')) ?? null, 10_000, 'FP-1 under its ticket')
  }, 30_000)

  test('limits hold before the first send: 0 is refused in [factory]; one already over parks the item unsent', async () => {
    for (const [f, err] of [
      [{ maxTurns: 0 }, 'maxTurns must be a whole number, 1 or more'],
      [{ maxUsd: 0 }, 'maxUsd must be a number over 0'],
    ] as const) {
      await expect(line('hang', f)).rejects.toThrow(`local.factory.${err}`)
    }
    const { c, p, reach, a, home } = await line('hang')
    await c.call('factory.halt', { project: p.id, on: true })
    await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
    openDb(home).raw.run('UPDATE factory_items SET turns = 30')
    await c.call('factory.halt', { project: p.id, on: false })
    expect((await reach('ENG-1', 'hold')).reason).toBe('30 turns')
    await aTick()
    expect(a.sends).toEqual([])
  }, 30_000)

  const reachState = <T extends FactoryItem>(item: (k: string) => Promise<T>, key: string, state: string) =>
    until(async () => ((x) => (x && placeOf(x) === state ? x : null))(await item(key)), 10_000, `${key} ${state}`)
})

// The entry criterion (protocol.ts FactoryFact) for every source, and [factory.intake]: a ticket in the intake status
// goes to work by itself (source tracker:<status>). A fact failed: it is put off and asks nothing, "not ready: <fact>:
// <what to fix>" on its status, read again when its ticket changes or the human puts it on. Scripted agents, the tracker
// as a relaying client has it (hostd-harness tracker), strict: a key never put is no ticket of the mapping.
describe('the intake', () => {
  const READY = { category: 'todo', state: 'Ready' } as const
  const rig = async (factory: object = {}) => {
    const l = await line('hang', factory)
    l.tk.strict = true
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // its status comments are writes
    await l.c.call('factory.halt', { project: l.p.id, on: true }) // queued stays queued: the test reads it there
    const at = (key: string, state: string) =>
      until(async () => ((i) => (i?.state === state ? i : null))(await l.item(key)), 10_000, `${key} ${state}`)
    const status = (key: string) =>
      l.tk.asks.filter((x) => x.op === 'comment' && x.args.key === key).at(-1)?.args.text ?? ''
    return { ...l, at, status }
  }

  test('a ticket in the status goes to work, one without criteria too; a fact failed puts it off with why on its ticket, and an edit sends it on; outside the status or the mapping, or with no assignee, nothing', async () => {
    const { tk, at, item, list, status, enqueue } = await rig({ intake: { status: 'ready' } })
    await enqueue('ENG-9', 'on the line already') // the human's, then moved to the intake status
    tk.put('ENG-9', 'on the line already', READY)
    tk.put('ENG-1', 'Fix the login.', { ...READY, criteria: null })
    tk.put('ENG-2', 'Sign the contract.', { ...READY, kind: 'owner' })
    tk.put('ENG-7', 'Waits.', { ...READY, blockedBy: [{ key: 'ENG-70', state: 'In Progress', category: 'started' }] })
    tk.put('ENG-8', 'Another status.')
    tk.put('ENG-6', 'Run this for me.', { ...READY, assignee: undefined }) // a stranger's issue
    tk.listed.push(ticketAt('OPS-1', READY)) // listed, but no ticket of the repo's mapping
    const one = await at('ENG-1', 'queued')
    expect(one).toMatchObject({ source: 'tracker:ready', reason: null, waits: [] })
    expect(one.prompt).toContain('- The goal that the ticket states is reached')
    expect(one.prompt).toContain('Fix the login.')
    expect(await at('ENG-7', 'queued')).toMatchObject({ waits: [{ kind: 'blockers' }], blockedBy: ['ENG-70'] })
    expect(await at('ENG-2', 'deferred')).toMatchObject({
      reason: expect.stringMatching(/^not ready: kind: ENG-2 is of kind "owner"/),
      waits: [{ kind: 'go', by: 'ticket' }], // never the human's
    })
    await until(() => status('ENG-2').includes('not ready: kind: ENG-2') || null, 10_000, "ENG-2's status")
    expect(status('ENG-2')).toContain('State: deferred')
    tk.put('ENG-2', 'Write the contract.', READY) // updatedAt moves
    expect((await at('ENG-2', 'queued')).prompt).toContain('Write the contract.')
    const keys = (await list()).items.map((i) => i.key)
    expect(['ENG-6', 'ENG-8', 'OPS-1'].filter((k) => keys.includes(k))).toEqual([])
    expect((await item('ENG-9')).source).toBe('human')
  }, 30_000)

  test('a tracker outage enqueues nothing; once it answers, the ticket enters', async () => {
    const { tk, list, at } = await rig({ intake: { status: 'Ready' } })
    tk.listFail = 'linear: 503'
    tk.put('ENG-1', 'x', READY)
    await polls(5)
    expect((await list()).items).toEqual([])
    tk.listFail = null
    await at('ENG-1', 'queued')
  }, 30_000)

  test("an epic is put off; the human's go on it puts its open tickets on, each on its own, and the epic leaves", async () => {
    const { c, p, tk, at, item } = await rig({ intake: { status: 'ready' } })
    tk.put('ENG-50', 'A child.', { category: 'started', state: 'In Progress' }) // outside the intake status: the epic's go alone puts it on
    tk.put('ENG-5', 'An epic.', { ...READY, children: ['ENG-50'] })
    expect((await at('ENG-5', 'deferred')).reason).toBe(
      'not ready: epic: ENG-5 is an epic: go puts its open tickets on, each on its own',
    )
    expect(worded(await act(c, p.id, 'ENG-5', { do: 'go' }))).toMatchObject({
      state: 'dropped',
      reason: 'split into its tickets: ENG-50',
    })
    expect((await item('ENG-50')).state).toBe('queued')
  }, 30_000)
})
