// The factory gate (factory.ts propose, gate, autopass): a line builder's proposal waits for the human's go, or the
// owner's rule's, within the week's cap; a go gets its ticket in the mapped tracker. Scripted agents, a fake gh.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'

import {
  AGENT_METHODS,
  originKey,
  type FactoryItem,
  type Result,
  type FactoryMetrics,
  type Session,
  type Workspace,
} from '../protocol.ts'
import { openDb } from './db.ts'
import { aTick, cleanup, fakeGh, line, type Mode, until, seats } from './hostd-harness.ts'

afterEach(cleanup)
fakeGh()

// Linear as recorded: the started move (issue, issueUpdate), a create (teams, issueCreate) and its relation.
let calls: any[] = [],
  fail: Response | null = null,
  held: Promise<void> | null = null
const real = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!url.includes('linear.app')) return real(url, init)
    const body = JSON.parse(String(init!.body)),
      q: string = body.query
    calls.push(body)
    if (fail && q.includes('issueCreate')) return fail.clone()
    if (held && q.includes('issueCreate')) await held
    return Response.json({
      data: q.includes('teams(')
        ? { teams: { nodes: [{ id: 'team-1' }] } }
        : q.includes('issueCreate')
          ? {
              issueCreate: {
                success: true,
                issue: { id: 'uuid-42', identifier: 'ENG-42', url: 'https://linear.app/x/issue/ENG-42' },
              },
            }
          : q.includes('issueRelationCreate')
            ? { issueRelationCreate: { success: true } }
            : q.includes('issueUpdate')
              ? { issueUpdate: { success: true } }
              : {
                  issue: {
                    id: `uuid-${body.variables.id}`,
                    team: {
                      states: { nodes: [{ id: 'st-progress', name: 'In Progress', type: 'started', position: 1 }] },
                    },
                  },
                },
    })
  }) as typeof fetch
})
afterAll(() => void (globalThis.fetch = real))
afterEach(() => void ((calls = []), (fail = null), (held = null)))
const creates = () => calls.filter((x) => x.query.includes('issueCreate')).length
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
  await l.reach('ENG-1', 'working')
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
    reason: 'no auto rule matches',
    prompt: 'a\n\ndo a',
  })
  expect((await list()).log.find((l) => l.key === 'FP-1')).toMatchObject({
    from: null,
    to: 'proposed',
    reason: 'from ENG-1 run 1',
  })
  // wip 2: ENG-2 starts beside ENG-1, the three proposals hold no place
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
  await reach('ENG-2', 'working')
  // working comes before its chat starts: wait for that chat, then a tick in which the proposals start none
  await until(async () => (await list()).items.find((i) => i.key === 'ENG-2')?.session, 10_000, "ENG-2's chat")
  await aTick()
  expect((await list()).items.map((i) => `${i.key} ${i.state}`).sort()).toEqual([
    'ENG-1 working',
    'ENG-2 working',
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
    listed(true, true, false, true)
      .filter((t) => t.name.startsWith('factory'))
      .map((t) => t.name),
  ).toEqual(['factory_propose', 'factory_ask', 'factory_dispute', 'factory_already'])
  expect(listed(true, true, true).some((t) => t.name === 'factory_propose')).toBe(false)
}, 30_000)

test('the reviewer cannot propose; the builder still can while its item is reviewed', async () => {
  const { c, p, reach, a, list } = await line('commit', { ...seats(1) })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  await reach('ENG-1', 'reviewing')
  const i = await until(() => a.revs[0]?.token ?? null, 10_000, 'the reviewer')
  await expect(c.call('factory.propose', { token: i, title: 'x', prompt: 'y' })).rejects.toThrow(
    'this chat builds no item now',
  )
  expect(await c.call('factory.propose', { token: a.tokens[0], title: 'x', prompt: 'y' })).toEqual({ key: 'FP-1' })
  expect((await list()).items).toHaveLength(2)
}, 20_000)

test("factory.gate: go queues, clarify keeps it with the note, defer parks it, kill drops it; the human's alone", async () => {
  expect(AGENT_METHODS).not.toContain('factory.gate')
  expect(AGENT_METHODS).toContain('factory.propose')
  const { c, p, propose, item, list } = await builder()
  await propose('a')
  await expect(propose('a')).rejects.toThrow('the same task is FP-1 (proposed)') // not counted for the run
  await expect(c.call('factory.enqueue', { project: p.id, key: 'fp-1' })).rejects.toThrow(
    'FP-1 is already on the line (proposed)',
  )
  for (const x of ['b', 'c']) await propose(x)
  const gate = (key: string, verdict: string, note?: string) =>
    c.call<FactoryItem>('factory.gate', { project: p.id, key, verdict, ...(note && { note }) })
  expect(await gate('fp-1', 'go')).toMatchObject({ key: 'FP-1', state: 'queued', reason: 'by the human' })
  await expect(gate('FP-1', 'go')).rejects.toThrow('FP-1 is queued; only a proposed or deferred item is at the gate')
  await expect(gate('FP-2', 'clarify')).rejects.toThrow('clarify needs a note')
  expect(await gate('FP-2', 'clarify', 'which store?')).toMatchObject({
    state: 'proposed',
    reason: 'clarify: which store?',
  })
  expect(await gate('FP-3', 'defer')).toMatchObject({ state: 'deferred' })
  await expect(gate('FP-3', 'clarify', 'x')).rejects.toThrow('FP-3 is deferred')
  expect(await gate('FP-3', 'kill', 'not now')).toMatchObject({ state: 'dropped', reason: 'not now' })
  await expect(gate('ENG-1', 'kill')).rejects.toThrow('ENG-1 is working')
  await expect(gate('FP-2', 'maybe')).rejects.toThrow('verdict must be "go"')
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

test("an auto rule lets a proposal go (go by rule), its limits under the project's; without rules none does", async () => {
  const { c, p, propose, list, reach, a, item } = await builder(
    { wip: 2, retries: 9, auto: [{ from: 'agent', maxUsd: 3, maxTurns: 1 }] },
    'held',
  )
  // its queued reason lasts till a tick starts it (wip 2): the journal below keeps it
  expect(await item((await propose('a')).key)).toMatchObject({ maxUsd: 3, maxTurns: 1 })
  expect((await list()).log.find((l) => l.key === 'FP-1' && l.to === 'queued')).toMatchObject({
    reason: 'go by rule 1',
    by: 'rule 1',
    p: null,
  })
  expect((await list()).log.find((l) => l.key === 'ENG-1' && l.to === 'working')).toMatchObject({ by: null, p: null }) // the line's own
  expect((await list()).log.find((l) => l.key === 'ENG-1' && l.to === 'queued')).toMatchObject({
    reason: 'by the human',
    by: 'the human',
  }) // the human's enqueue
  // it runs; its first turn is its rule's last (the project's is 30)
  await reach('FP-1', 'working')
  const emit = await until(() => a.emits[1] ?? null, 10_000, "its chat's turn")
  emit({ type: 'turn_complete', costUsd: 0.1 })
  expect((await reach('FP-1', 'waiting-human')).reason).toBe('1 turns')
  await c.call('settings.setLocal', { project: p.id, patch: { factory: { auto: [] } } })
  expect(await item((await propose('b')).key)).toMatchObject({
    state: 'proposed',
    reason: 'no auto rule matches',
    maxUsd: null,
  })
}, 30_000)

test("the week cap: the rule's spent of 7 days plus the candidate's maxUsd; a human's go passes it", async () => {
  const { c, p, propose, item, home } = await builder({ weekUsd: 5, auto: [{ from: 'agent', maxUsd: 3 }] })
  expect(await item((await propose('a')).key)).toMatchObject({ state: 'queued' })
  const db = openDb(home)
  db.raw.run("UPDATE factory_items SET spent = 2.5 WHERE key = 'FP-1'")
  expect(await item((await propose('b')).key)).toMatchObject({ state: 'proposed', reason: 'week cap ($2.5 of $5)' })
  expect((await c.call<Result<'factory.list'>>('factory.list', {})).week[p.id]).toBe(2.5) // the clients' Ways in
  expect(await c.call<FactoryItem>('factory.gate', { project: p.id, key: 'FP-2', verdict: 'go' })).toMatchObject({
    state: 'queued',
  })
  expect(
    db.raw.query("SELECT reason, by, p FROM factory_log WHERE key = 'FP-2' AND to_state = 'queued'").get(),
  ).toEqual({ reason: 'by the human', by: 'the human', p: null })
  db.raw.run("UPDATE factory_items SET spent = 9 WHERE key = 'FP-2'") // a human's go is not the rule's spent
  db.raw.run(`UPDATE factory_log SET ts = ts - ${8 * 86_400_000} WHERE key = 'FP-1'`) // out of the window
  expect(await item((await propose('c')).key)).toMatchObject({ state: 'queued', reason: 'go by rule 1' })
}, 30_000)

test('weekUsd = false: no cap', async () => {
  const { c, p, propose, item } = await builder({ weekUsd: 0, auto: [{ from: 'agent', maxUsd: 3 }] })
  expect(await item((await propose('a')).key)).toMatchObject({ state: 'proposed', reason: 'week cap ($0 of $0)' })
  await expect(c.call('settings.setLocal', { project: p.id, patch: { factory: { weekUsd: true } } })).rejects.toThrow(
    'local.factory.weekUsd must be a number',
  )
  await expect(
    c.call('settings.setLocal', { project: p.id, patch: { factory: { auto: [{ from: 'human' }] } } }),
  ).rejects.toThrow('local.factory.auto[0].from must be "agent"')
  await expect(
    c.call('settings.setLocal', { project: p.id, patch: { factory: { auto: [{ maxUsd: 1 }] } } }),
  ).rejects.toThrow('local.factory.auto[0].from must be "agent"')
  await c.call('settings.setLocal', { project: p.id, patch: { factory: { weekUsd: false } } })
  expect(await item((await propose('b')).key)).toMatchObject({ state: 'queued', reason: 'go by rule 1' })
}, 20_000)

test("go with the repo's tracker: a ticket (relates to its source's), the item on the line under its key; a failure: as FP-<n>", async () => {
  const { c, p, propose, list, item } = await builder()
  await mapped(c, p)
  await propose('Extract the store')
  await propose('b')
  await c.call('factory.gate', { project: p.id, key: 'FP-1', verdict: 'go' })
  const it = await until(async () => (await item('ENG-42')) ?? null, 10_000, "under the ticket's key")
  expect(it).toMatchObject({
    state: 'queued',
    spawnedFrom: 'ENG-1',
    source: 'agent',
    prompt: 'Extract the store\n\ndo Extract the store',
  })
  expect(await item('FP-1')).toBeUndefined()
  const made = calls.find((x) => x.query.includes('issueCreate'))
  expect(made.variables.input).toMatchObject({
    teamId: 'team-1',
    title: 'Extract the store',
    description: 'Kind: code\n\ndo Extract the store',
  }) // the ticket is its spec from now on
  expect(calls.find((x) => x.query.includes('issueRelationCreate')).variables.input).toEqual({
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
  await c.call('factory.gate', { project: p.id, key: 'FP-2', verdict: 'go' })
  await until(
    async () => (await list()).log.find((l) => l.key === 'FP-2' && l.reason?.startsWith('tracker:')) ?? null,
    10_000,
    'the tracker note',
  )
  await aTick()
  expect(await item('FP-2')).toMatchObject({ state: 'queued' })
}, 30_000)

test('the rename is one transaction: a failed log rename leaves the item and its go by rule under FP-1, the week cap counting it', async () => {
  const { c, p, propose, item, home } = await builder({ weekUsd: 5, auto: [{ from: 'agent', maxUsd: 3 }] })
  await mapped(c, p)
  const db = openDb(home)
  db.raw.run("CREATE TRIGGER no_rename BEFORE UPDATE OF key ON factory_log BEGIN SELECT RAISE(ABORT, 'disk full'); END")
  await propose('a')
  expect((await reachState(item, 'FP-1', 'waiting-human')).reason).toContain('disk full')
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

test('a run proposes up to [factory] proposals tasks; the next one is refused naming the limit', async () => {
  const { propose } = await builder({ proposals: 4 })
  for (const x of ['a', 'b', 'c', 'd']) await propose(x)
  await expect(propose('e')).rejects.toThrow('this run has proposed 4 tasks already ([factory] proposals = 4)')
}, 30_000)

test('proposals = 0 refuses factory_propose', async () => {
  const { propose, list } = await builder({ proposals: 0 })
  await expect(propose('a')).rejects.toThrow('[factory] proposals = 0 in this project')
  expect((await list()).items.filter((i) => i.state === 'proposed')).toEqual([])
}, 30_000)

test('a create cut short (a restart) is not made again: the item goes on as FP-<n>, told to check the tracker for a duplicate', async () => {
  const { c, p, propose, item, list, home } = await builder()
  await mapped(c, p)
  let release = () => {}
  held = new Promise((r) => (release = r))
  await propose('a')
  await propose('b')
  await c.call('factory.gate', { project: p.id, key: 'FP-1', verdict: 'go' })
  await until(() => creates() === 1 || null, 10_000, "FP-1's create out")
  const db = openDb(home),
    fileOf = (k: string) =>
      (db.raw.query('SELECT file FROM factory_items WHERE key = ?').get(k) as { file: number }).file
  expect(fileOf('FP-1')).toBe(2) // marked before the call
  db.raw.run("UPDATE factory_items SET state = 'queued', file = 2 WHERE key = 'FP-2'") // as a restart finds one whose create was out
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
    [{ auto: [{ from: 'agent', maxTurns: 0 }] }, 'auto[0].maxTurns must be a whole number, 1 or more'],
    [{ auto: [{ from: 'agent', maxUsd: 0 }] }, 'auto[0].maxUsd must be a number over 0'],
  ] as const) {
    await expect(line('hang', f)).rejects.toThrow(`local.factory.${err}`)
  }
  const { c, p, reach, a, home } = await line('hang')
  await c.call('factory.halt', { project: p.id, on: true })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  openDb(home).raw.run('UPDATE factory_items SET max_turns = 0') // a row from before the check
  await c.call('factory.halt', { project: p.id, on: false })
  expect((await reach('ENG-1', 'waiting-human')).reason).toBe('0 turns')
  await aTick()
  expect(a.sends).toEqual([])
}, 30_000)

const reachState = (item: (k: string) => Promise<FactoryItem>, key: string, state: string) =>
  until(async () => ((x) => (x?.state === state ? x : null))(await item(key)), 10_000, `${key} ${state}`)
