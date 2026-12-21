// The factory's gate (factory-gate.ts): a builder's proposal, the human's go, clarify, defer and kill, the rules
// and the week cap, and the intake of tickets. Scripted agents, a fake gh, the tracker as a relaying client.
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  placeOf,
  AGENT_METHODS,
  type FactoryItem,
  type FactoryMetrics,
  originKey,
  type Result,
  type Session,
  type Workspace,
  type GateVerdict,
} from '../protocol.ts'
import { openDb } from './db.ts'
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
} from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

const goRule = (source: string, set?: object) => ({ when: { source }, ...(set && { set }), go: true })

// The factory gate (factory.ts propose, gate, autopass): a line builder's proposal waits for the human's go, or the
// last matching rule's, within the week's cap; a go gets its ticket in the mapped tracker. Scripted agents, a fake gh.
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

  test("a builder's proposals wait in the gate: no wip place, no chat; a fourth from the run, another chat or the reviewer is refused", async () => {
    const { c, p, propose, list, reach, a } = await builder({ wip: 2 })
    expect([(await propose('a')).key, (await propose('b')).key, (await propose('c')).key]).toEqual([
      'FP-1',
      'FP-2',
      'FP-3',
    ])
    await expect(propose('d')).rejects.toThrow('this run has proposed 3 tasks already')
    const fp = (await list()).items.find((i) => i.key === 'FP-1')!
    expect(fp).toMatchObject({
      state: 'proposed',
      spawnedFrom: 'ENG-1',
      source: 'agent',
      acceptor: 'human',
      reason: 'no rule lets it go',
      prompt: 'a\n\ndo a',
    })
    expect((await list()).log.find((l) => l.key === 'FP-1')).toMatchObject({
      from: null,
      to: 'proposed',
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
      'FP-1 proposed',
      'FP-2 proposed',
      'FP-3 proposed',
    ]) // created in one ms: no order
    expect(await c.call<Session[]>('session.list')).toHaveLength(2)
    // a chat off the line
    const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'side' })
    const side = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await c.call('session.send', { session: side.id, text: 'hi' })
    await until(() => a.tokens[2] ?? null, 10_000, "the side chat's agent")
    await expect(propose('e', a.tokens[2])).rejects.toThrow('this chat builds no item now')
    const { listed } = await import('../mcp.ts') // the tool: in a builder chat alone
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

  test("the gate's verdicts: go queues, clarify keeps it with the note, defer parks it, kill drops it; the human's alone", async () => {
    expect(AGENT_METHODS).not.toContain('factory.act')
    expect(AGENT_METHODS).toContain('factory.propose')
    const { c, p, propose, item, list } = await builder()
    await propose('a')
    await expect(propose('a')).rejects.toThrow('the same task is FP-1 (proposed)') // not counted for the run
    await expect(c.call('factory.enqueue', { project: p.id, key: 'fp-1' })).rejects.toThrow(
      'FP-1 is already on the line (proposed)',
    )
    for (const x of ['b', 'c']) await propose(x)
    const gate = async (key: string, verdict: GateVerdict, note = '') =>
      worded(await act(c, p.id, key, { do: verdict, note }))
    expect(await gate('fp-1', 'go')).toMatchObject({ key: 'FP-1', state: 'queued', reason: 'by the human' })
    await expect(gate('FP-1', 'go')).rejects.toThrow(
      'FP-1 is at queued: only a proposed or deferred item is at the gate',
    )
    await expect(gate('FP-2', 'clarify')).rejects.toThrow('clarify needs a note')
    expect(await gate('FP-2', 'clarify', 'which store?')).toMatchObject({
      state: 'proposed',
      reason: 'clarify: which store?',
    })
    expect(await gate('FP-3', 'defer')).toMatchObject({ state: 'deferred' })
    await expect(gate('FP-3', 'clarify', 'x')).rejects.toThrow('FP-3 is deferred')
    expect(await gate('FP-3', 'kill', 'not now')).toMatchObject({ state: 'dropped', reason: 'not now' })
    await expect(gate('ENG-1', 'kill')).rejects.toThrow('ENG-1 is at build')
    expect((await list()).log.filter((l) => l.key !== 'ENG-1').map((l) => `${l.key} ${l.from} ${l.to}`)).toEqual([
      'FP-1 null proposed',
      'FP-2 null proposed',
      'FP-3 null proposed',
      'FP-1 proposed queued',
      'FP-2 proposed proposed',
      'FP-3 proposed deferred',
      'FP-3 deferred dropped',
    ])
    // no tracker for this repo: it goes on as FP-1, waiting for ENG-1's wip place
    await aTick()
    expect(await item('FP-1')).toMatchObject({ state: 'queued' })
    // runs from their go on: FP-3, killed at the gate, never was one; FP-1 is
    const [m] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
    expect([m!.closed.dropped, m!.limited.n]).toEqual([0, 2])
  }, 30_000)

  test("a rule lets a proposal go (go by rule), its limits under the project's; without rules none does", async () => {
    const { c, p, propose, list, reach, a, item } = await builder(
      { wip: 2, retries: 9, rules: [goRule('agent', { maxUsd: 3, maxTurns: 1 })] },
      'held',
    )
    // its queued reason lasts till a tick starts it (wip 2): the journal below keeps it
    expect(await item((await propose('a')).key)).toMatchObject({ maxUsd: 3, maxTurns: 1 })
    expect((await list()).log.find((l) => l.key === 'FP-1' && l.to === 'queued')).toMatchObject({
      reason: 'go by rule 1',
      by: 'rule 1',
      p: null,
    })
    expect((await list()).log.find((l) => l.key === 'ENG-1' && l.to === 'build')).toMatchObject({ by: null, p: null }) // the line's own
    expect((await list()).log.find((l) => l.key === 'ENG-1' && l.to === 'queued')).toMatchObject({
      reason: 'by the human',
      by: 'the human',
    }) // the human's enqueue
    // it runs; its first turn is its rule's last (the project's is 30)
    await reach('FP-1', 'build')
    const emit = await until(() => a.emits[1] ?? null, 10_000, "its chat's turn")
    emit({ type: 'turn_complete', costUsd: 0.1 })
    expect((await reach('FP-1', 'hold')).reason).toBe('1 turns')
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { rules: [] } } })
    expect(await item((await propose('b')).key)).toMatchObject({
      state: 'proposed',
      reason: 'no rule lets it go',
      maxUsd: null,
    })
  }, 30_000)

  test('a rule of a trusted file with a key that it cannot have lets nothing go', async () => {
    const { c, p, propose, item, src } = await builder()
    await c.call('project.setTrust', { project: p.id, mode: 'trusted' })
    mkdirSync(join(src, '.duckdock'))
    const when = (s: string) =>
      writeFileSync(
        join(src, '.duckdock', 'settings.toml'),
        `[[factory.rules]]\nwhen = { source = "agent"${s} }\ngo = true\n`,
      )
    when(', paths = "docs/**"')
    expect(await item((await propose('a')).key)).toMatchObject({ state: 'proposed', reason: 'no rule lets it go' })
    when('')
    expect(await item((await propose('b')).key)).toMatchObject({ state: 'queued', reason: 'go by rule 1' })
  }, 30_000)

  test("the week cap: the rule's spent of 7 days plus the candidate's maxUsd; a human's go passes it", async () => {
    const { c, p, propose, item, home } = await builder({ weekUsd: 5, rules: [goRule('agent', { maxUsd: 3 })] })
    expect(await item((await propose('a')).key)).toMatchObject({ state: 'queued' })
    const db = openDb(home)
    db.raw.run("UPDATE factory_items SET spent = 2.5 WHERE key = 'FP-1'")
    expect(await item((await propose('b')).key)).toMatchObject({ state: 'proposed', reason: 'week cap ($2.5 of $5)' })
    // factory.line says the same of it
    expect((await c.call<Result<'factory.line'>>('factory.line', { project: p.id, key: 'FP-2' })).item).toMatchObject({
      go: 1,
      waits: { code: 'weekCap' },
    })
    expect((await c.call<Result<'factory.list'>>('factory.list', {})).projects[p.id]?.week).toBe(2.5) // the clients' Ways in
    expect(await act(c, p.id, 'FP-2', { do: 'go' })).toMatchObject({
      state: 'queued',
    })
    expect(
      db.raw.query("SELECT reason, by, p FROM factory_log WHERE key = 'FP-2' AND to_state = 'queued'").get(),
    ).toEqual({ reason: 'by the human', by: 'the human', p: null })
    db.raw.run("UPDATE factory_items SET spent = 9 WHERE key = 'FP-2'") // a human's go is not the rule's spent
    db.raw.run(`UPDATE factory_log SET ts = ts - ${8 * 86_400_000} WHERE key = 'FP-1'`) // out of the window
    expect(await item((await propose('c')).key)).toMatchObject({ state: 'queued', reason: 'go by rule 1' })
  }, 30_000)

  test('an item that a rule let go starts with no more dollars than the week cap counted', async () => {
    const { c, p, propose, item, reach } = await builder({ wip: 1, rules: [goRule('agent', { maxUsd: 3 })] })
    await propose('a')
    expect(await item('FP-1')).toMatchObject({ state: 'queued', limits: { maxUsd: 3 } })
    const rules = [goRule('agent', { maxUsd: 9, maxTurns: 7 })]
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { wip: 2, rules } } })
    expect(await reach('FP-1', 'build')).toMatchObject({ limits: { maxUsd: 3, maxTurns: 7 } })
  }, 30_000)

  test('weekUsd = false: no cap', async () => {
    const { c, p, propose, item } = await builder({ weekUsd: 0, rules: [goRule('agent', { maxUsd: 3 })] })
    expect(await item((await propose('a')).key)).toMatchObject({ state: 'proposed', reason: 'week cap ($0 of $0)' })
    await c.call('settings.setLocal', { project: p.id, patch: { factory: { weekUsd: false } } })
    expect(await item((await propose('b')).key)).toMatchObject({ state: 'queued', reason: 'go by rule 1' })
  }, 20_000)

  test.each([
    [{ weekUsd: true }, 'local.factory.weekUsd must be a number'],
    [{ auto: [{ from: 'agent' }] }, 'local.factory.auto must be left out: use [[factory.rules]] with when'],
    [{ rules: [goRule('human')] }, 'local.factory.rules[0].when.source must be "agent", "chat", "tracker"'],
    [{ rules: [{ go: true }] }, 'local.factory.rules[0].when.source must be "agent", "chat", "tracker"'],
  ])('settings.setLocal refuses [factory] %j: %s', async (factory, error) => {
    const { c, p } = await builder()
    await expect(c.call('settings.setLocal', { project: p.id, patch: { factory } })).rejects.toThrow(error)
  })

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
      'null proposed from ENG-1 run 1',
      'proposed queued by the human',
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

  test('the rename is one transaction: a failed log rename leaves the item and its go by rule under FP-1, the week cap counting it', async () => {
    const { c, p, propose, item, home } = await builder({ weekUsd: 5, rules: [goRule('agent', { maxUsd: 3 })] })
    await mapped(c, p)
    const db = openDb(home)
    db.raw.run(
      "CREATE TRIGGER no_rename BEFORE UPDATE OF key ON factory_log BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await propose('a')
    expect((await reachState(item, 'FP-1', 'hold')).reason).toContain('disk full')
    expect(await item('ENG-42')).toBeUndefined()
    db.raw.run("UPDATE factory_items SET spent = 2.5 WHERE key != 'ENG-1'")
    expect(await item((await propose('b')).key)).toMatchObject({ state: 'proposed', reason: 'week cap ($2.5 of $5)' })
  }, 30_000)

  test('a proposal is one write: a failed log row leaves no item, so the run still gets only 3', async () => {
    const { propose, list, home } = await builder()
    const db = openDb(home)
    db.raw.run(
      "CREATE TRIGGER no_log BEFORE INSERT ON factory_log WHEN NEW.to_state = 'proposed' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    )
    await expect(propose('a')).rejects.toThrow('disk full')
    db.raw.run('DROP TRIGGER no_log')
    expect((await list()).items.filter((i) => i.state === 'proposed')).toEqual([])
    for (const x of ['b', 'c', 'd']) await propose(x)
    await expect(propose('e')).rejects.toThrow('this run has proposed 3 tasks already')
    expect((await list()).items.filter((i) => i.state === 'proposed').length).toBe(3)
  }, 30_000)

  test.each([4, 0])(
    'a run proposes up to [factory] proposals = %p tasks; the next one is refused naming the limit',
    async (n) => {
      const { propose, list } = await builder({ proposals: n })
      for (const x of ['a', 'b', 'c', 'd'].slice(0, n)) await propose(x)
      await expect(propose('e')).rejects.toThrow(
        n
          ? `this run has proposed ${n} tasks already ([factory] proposals = ${n})`
          : '[factory] proposals = 0 in this project',
      )
      expect((await list()).items.filter((i) => i.state === 'proposed').length).toBe(n)
    },
    30_000,
  )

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

  test('limits hold before the first send: 0 is refused in [factory] and in a rule; one already over parks the item unsent', async () => {
    for (const [f, err] of [
      [{ maxTurns: 0 }, 'maxTurns must be a whole number, 1 or more'],
      [{ maxUsd: 0 }, 'maxUsd must be a number over 0'],
      [{ rules: [goRule('agent', { maxTurns: 0 })] }, 'rules[0].set.maxTurns must be a whole number, 1 or more'],
      [{ rules: [goRule('agent', { maxUsd: 0 })] }, 'rules[0].set.maxUsd must be a number over 0'],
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
// enters the gate by itself (proposed, source tracker:<status>); a fact failed: it waits with "not ready: <fact>: <what
// to fix>" on its status, checked again when its ticket changes or the human puts it on. Scripted agents, the tracker as
// a relaying client has it (hostd-harness tracker), strict: a key never put is no ticket of the mapping.
describe('the intake', () => {
  const READY = { category: 'todo', state: 'Ready' } as const
  const rig = async (factory: object = {}) => {
    const l = await line('hang', factory)
    l.tk.strict = true
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // its status comments are writes
    const why = (key: string, reason: string) =>
      until(async () => ((await l.item(key))?.reason === reason ? l.item(key) : null), 10_000, `${key}: ${reason}`)
    const status = (key: string) =>
      l.tk.asks.filter((x) => x.op === 'comment' && x.args.key === key).at(-1)?.args.text ?? ''
    return { ...l, why, status }
  }

  test('intake: each failed fact waits proposed with its reason on its ticket; all met goes to the gate; outside the status or the mapping, nothing', async () => {
    const { tk, why, item, list, status, enqueue } = await rig({ intake: { status: 'ready' } })
    await enqueue('ENG-9', 'on the line already') // E6: the human's, then moved to the intake status
    tk.put('ENG-9', 'on the line already', READY)
    tk.put('ENG-1', 'All good.', READY)
    tk.put('ENG-2', 'No criteria.', { ...READY, criteria: null })
    tk.put('ENG-3', 'No kind.', { ...READY, kind: null })
    tk.put('ENG-4', 'Odd kind.', { ...READY, kind: 'chore' })
    tk.put('ENG-5', 'An epic.', { ...READY, children: ['ENG-50'] })
    tk.put('ENG-6', 'Closed.', { category: 'done', state: 'Ready' })
    tk.put('ENG-7', 'Waits.', { ...READY, blockedBy: [{ key: 'ENG-70', state: 'In Progress', category: 'started' }] })
    tk.put('ENG-8', 'Another status.')
    tk.listed.push(ticketAt('OPS-1', READY)) // listed, but no ticket of the repo's mapping
    expect(await why('ENG-1', 'no rule lets it go')).toMatchObject({ state: 'proposed', source: 'tracker:ready' })
    expect(
      (
        await why(
          'ENG-2',
          'not ready: criteria: ENG-2 has no list under an "Acceptance criteria" heading in its description: add its criteria',
        )
      ).state,
    ).toBe('proposed')
    await why('ENG-3', 'not ready: kind: ENG-3 has no "Kind: <name>" line in its description: add one')
    await until(
      async () =>
        (await item('ENG-4'))?.reason?.startsWith("not ready: kind: ENG-4's Kind must be one of code, research"),
      10_000,
      "ENG-4's kind",
    ) // intake reads the listing's tickets one by one: ENG-4 may come after ENG-3 is seen
    await why('ENG-5', 'not ready: epic: ENG-5 is an epic: go puts its open tickets on, each on its own')
    // A closed ticket: its wait is journaled, then a poll's sync drops it (done outside), so its reason may be gone.
    await until(
      async () =>
        (await list()).log.some(
          (l) =>
            l.key === 'ENG-6'
            && l.reason === 'not ready: open: ENG-6 is Ready in the tracker: only an open ticket goes on the line',
        ) || null,
      10_000,
      "ENG-6's wait",
    )
    expect(await why('ENG-7', 'no rule lets it go')).toMatchObject({
      state: 'proposed',
      waits: [{ kind: 'go' }, { kind: 'blockers' }],
      blockedBy: ['ENG-70'],
    }) // open blockers only: taken in
    await until(
      () => status('ENG-2').includes('not ready: criteria: ENG-2 has no list') || null,
      10_000,
      "ENG-2's status",
    )
    expect(status('ENG-2')).toContain('State: proposed')
    expect(status('ENG-1')).toBe('') // at the gate, nothing to fix
    const keys = (await list()).items.map((i) => i.key)
    expect([keys.includes('ENG-8'), keys.includes('OPS-1'), (await item('ENG-9')).source]).toEqual([
      false,
      false,
      'human',
    ])
  }, 30_000)

  test("re-entry: a not-ready ticket edited goes back to the gate; the human's enqueue of one waits with why, and once its ticket is fixed goes to the line", async () => {
    const { c, p, tk, why, list } = await rig({ intake: { status: 'Ready' }, rules: [goRule('agent')] })
    await c.call('factory.halt', { project: p.id, on: true }) // queued stays queued: the test reads it there
    tk.put('ENG-1', 'No criteria.', { ...READY, criteria: null })
    tk.put('ENG-2', 'No kind.', { ...READY, kind: null })
    await why(
      'ENG-1',
      'not ready: criteria: ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria',
    )
    await why('ENG-2', 'not ready: kind: ENG-2 has no "Kind: <name>" line in its description: add one')
    tk.put('ENG-1', 'Now with criteria.', READY) // updatedAt moves
    expect(await why('ENG-1', 'no rule lets it go')).toMatchObject({
      state: 'proposed',
      prompt: expect.stringContaining('Now with criteria.'),
    }) // a rule for agents, none for the tracker
    expect((await list()).log.some((l) => l.key === 'ENG-1' && l.reason === 'ready: back to the gate')).toBe(true)
    const r = await c.call<Result<'factory.enqueue'>>('factory.enqueue', {
      project: p.id,
      key: 'ENG-2',
    })
    expect(worded(r.items[0]!)).toMatchObject({
      state: 'proposed',
      reason: expect.stringMatching(/^not ready: kind: ENG-2 has no "Kind: <name>" line/),
    })
    tk.put('ENG-2', 'Kind: code\n\nFixed.', READY)
    expect(await why('ENG-2', null as never)).toMatchObject({ state: 'queued', source: 'tracker:Ready' }) // its source kept; the go the human's
    expect(
      (await list()).log.some((l) => l.key === 'ENG-2' && l.to === 'queued' && l.reason === 'ready: by the human'),
    ).toBe(true)
  }, 30_000)

  test("the human's enqueue of a ticket failing a fact: proposed, the reason returned and on its status; an edit re-checks it, then queued", async () => {
    const { c, p, tk, why, status, enqueue, list } = await rig()
    await c.call('factory.halt', { project: p.id, on: true })
    const it = await enqueue('ENG-1', 'No criteria yet.', { criteria: null })
    expect(it).toMatchObject({
      state: 'proposed',
      source: 'human',
      reason:
        'not ready: criteria: ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria',
    })
    await until(
      () => status('ENG-1').includes('not ready: criteria: ENG-1 has no list') || null,
      10_000,
      "ENG-1's status",
    )
    expect(status('ENG-1')).toContain('State: proposed')
    tk.put('ENG-1', 'Now with criteria.') // updatedAt moves
    expect(await why('ENG-1', null as never)).toMatchObject({
      state: 'queued',
      prompt: expect.stringContaining('Now with criteria.'),
    })
    expect((await list()).log.filter((l) => l.key === 'ENG-1').map((l) => l.to)).toEqual([
      'proposed',
      'proposed',
      'queued',
    ])
  }, 30_000)

  test("the gate's clarify writes not ready to the ticket; only an edit of it returns it to the gate", async () => {
    const { c, p, tk, why, status } = await rig({ intake: { status: 'Ready' } })
    tk.put('ENG-1', 'Unclear.', READY)
    await why('ENG-1', 'no rule lets it go')
    await act(c, p.id, 'ENG-1', { do: 'clarify', note: 'which screen?' })
    await until(
      () => status('ENG-1').includes('not ready: clarify: which screen?') || null,
      10_000,
      'the clarify on its status',
    )
    tk.put('ENG-1', 'Unclear.', READY) // updatedAt alone (as a comment moves it): no edit, it stays
    await polls(4)
    await why('ENG-1', 'clarify: which screen?')
    tk.put('ENG-1', 'The settings screen.', READY)
    await why('ENG-1', 'no rule lets it go')
  }, 30_000)

  test("an owner's rule for the tracker lets an intake ticket go by itself", async () => {
    const { c, p, tk, why } = await rig({ intake: { status: 'Ready' }, rules: [goRule('tracker')] })
    await c.call('factory.halt', { project: p.id, on: true })
    tk.put('ENG-1', 'Clear.', READY)
    expect(await why('ENG-1', 'go by rule 1')).toMatchObject({ state: 'queued', source: 'tracker:Ready' })
  }, 30_000)

  test('a tracker outage enqueues nothing; once it answers, the ticket enters', async () => {
    const { tk, list, why } = await rig({ intake: { status: 'Ready' } })
    tk.listFail = 'linear: 503'
    tk.put('ENG-1', 'x', READY)
    await polls(5)
    expect((await list()).items).toEqual([])
    tk.listFail = null
    await why('ENG-1', 'no rule lets it go')
  }, 30_000)

  test("the human's go on an epic at the gate: its open tickets go on, each on its own, and the epic leaves the gate", async () => {
    const { c, p, tk, why, item } = await rig({ intake: { status: 'ready' } })
    await c.call('factory.halt', { project: p.id, on: true }) // queued stays queued
    tk.put('ENG-50', 'A child.', { category: 'started', state: 'In Progress' }) // outside the intake status: the epic's go alone puts it on
    tk.put('ENG-5', 'An epic.', { ...READY, children: ['ENG-50'] })
    await why('ENG-5', 'not ready: epic: ENG-5 is an epic: go puts its open tickets on, each on its own')
    expect(worded(await act(c, p.id, 'ENG-5', { do: 'go' }))).toMatchObject({
      state: 'dropped',
      reason: 'split into its tickets: ENG-50',
    })
    expect((await item('ENG-50')).state).toBe('queued')
  }, 30_000)
})
