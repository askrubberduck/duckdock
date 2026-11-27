// Task kinds (factory.ts result, accept, the gate's research): a document kind's done is its builder's factory_result,
// reviewed, then accepted or rejected by the human; never a PR. Scripted agents (held: the test ends each turn), a
// fake gh, Linear's HTTP as recorded.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'

import {
  AGENT_METHODS,
  originKey,
  type AdapterFactory,
  type FactoryItem,
  type FactoryMetrics,
  type Session,
  type Workspace,
  type WorkspaceStatus,
} from '../protocol.ts'
import { acceptanceOf } from '../tickets.ts'
import { openDb } from './db.ts'
import { criteriaOf } from './factory-line.ts'
import { agent, aTick, cleanup, client, fakeGh, line, start, tracker, until, seats, ids } from './hostd-harness.ts'

afterEach(cleanup)
const { ghCalls, ghReset } = fakeGh()

let calls: any[] = [],
  commentFails = false
const real = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!url.includes('linear.app')) return real(url, init)
    const body = JSON.parse(String(init!.body)),
      q: string = body.query
    calls.push(body)
    return Response.json({
      data: q.includes('commentCreate')
        ? { commentCreate: { success: !commentFails } }
        : q.includes('issueUpdate')
          ? { issueUpdate: { success: true } }
          : {
              issue: {
                id: 'uuid-1',
                team: {
                  states: {
                    nodes: [
                      { id: 'st-progress', name: 'In Progress', type: 'started', position: 1 },
                      { id: 'st-done', name: 'Done', type: 'completed', position: 2 },
                    ],
                  },
                },
              },
            },
    })
  }) as typeof fetch
})
afterAll(() => void (globalThis.fetch = real))
afterEach(() => void ((calls = []), (commentFails = false)))

// The document's comment on the ticket, not the status's (factory.ts status).
const isDocComment = (x: any) =>
  x.query.includes('commentCreate') && x.variables.input.body.includes("'s result, accepted")
const DOC = '# Findings\n\nThe session lookup runs twice per request.'

// ENG-1 of kind on the line, working, its builder's token in hand; envs: each agent start's MCP env.
async function doc(factory: object = {}, kind = 'research') {
  const envs: Record<string, string>[] = []
  const l = await line(
    'held',
    factory,
    undefined,
    (f): AdapterFactory =>
      async (o) => (envs.push(o.mcp?.env ?? {}), f(o)),
  )
  await l.enqueue('ENG-1', 'x', { title: 'why are logins slow?', kind })
  await l.reach('ENG-1', 'working')
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  const turn = (n: number) => until(() => l.a.emits[n] ?? null, 10_000, `turn ${n + 1}`)
  const end = async (n: number, costUsd = 0.5) => (await turn(n))({ type: 'turn_complete', costUsd })
  const hand = (text: string, t = token) => l.c.call('factory.result', { token: t, text })
  const accept = (verdict: string, note?: string) =>
    l.c.call<FactoryItem>('factory.accept', { project: l.p.id, key: 'ENG-1', verdict, ...(note && { note }) })
  // The reviewer's verdict on its round-th brief (one reviewer chat, kept across rounds), its turn then ended.
  const judge = async (round: number, pass = true) => {
    const i = await until(
      () => ((l.a.revs[0]?.sends.length ?? 0) >= round ? l.a.revs[0]! : null),
      10_000,
      `review ${round}`,
    )
    await l.c.call('factory.verdict', {
      token: i.token,
      criteria: ids(i.sends[round - 1]!).map((id) => ({ id, pass: pass || id !== 'c1', evidence: 'read it' })),
    })
    i.emits.at(-1)!({ type: 'turn_complete' })
    return i
  }
  // The repo mapped to Linear, synced here, the project trusted.
  const mapped = async (map: object | null = { tracker: 'linear', team: 'ENG' }) => {
    await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
    await l.c.call('secret.set', { name: 'DUCKDOCK_LINEAR_KEY', value: 'lin_api_x' })
    await l.c.call('tracker.sync', {
      trackers: { linear: {}, ...(map && { repos: { [originKey(l.p.origin!)!]: map } }) },
    })
  }
  return { ...l, envs, token, turn, end, hand, accept, judge, mapped }
}

test("1: a research item's factory_result is reviewed and delivered (no PR, no wip place, kept over a restart), then accepted", async () => {
  ghReset()
  const { c, p, a, reach, hand, end, home, s } = await doc({ ...seats(1) })
  expect(a.sends[0]).toContain('hand it in with the factory_result tool')
  expect(a.sends[0]).not.toContain('Commit your work')
  await hand(DOC)
  await end(0)
  const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, "the reviewer's prompt")
  expect(i.sends[0]).toContain(DOC)
  expect(i.sends[0]).toContain('its conclusions rest on sources or data, not on assumptions')
  expect(i.sends[0]).not.toContain('git diff')
  await c.call('factory.verdict', {
    token: i.token,
    criteria: ids(i.sends[0]!).map((id) => ({ id, pass: true, evidence: 'read it' })),
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
  const d = await reach('ENG-1', 'delivered')
  expect([d.kind, d.result]).toEqual(['research', DOC])
  expect((await c.call<WorkspaceStatus>('workspace.status', { id: d.workspace! })).ahead).toBe(0) // no commits
  // a restart keeps the document
  c.close()
  await s.stop()
  const c2 = await client((await start(home, agent('held').factory)).path)
  await tracker(c2)
  const after = (await c2.call<{ items: FactoryItem[] }>('factory.list', {})).items.find((x) => x.key === 'ENG-1')!
  expect([after.state, after.result]).toEqual(['delivered', DOC])
  // the work is done: it holds no wip place (wip 1), ENG-2 starts beside it
  await c2.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
  await until(
    async () =>
      (await c2.call<{ items: FactoryItem[] }>('factory.list', {})).items.find((x) => x.key === 'ENG-2')?.state
        === 'working' || null,
    10_000,
    'ENG-2 working',
  )
  expect(
    await c2.call<FactoryItem>('factory.accept', { project: p.id, key: 'eng-1', verdict: 'accept' }),
  ).toMatchObject({ state: 'accepted', result: DOC, reason: 'by the human' })
  const { log } = await c2.call<{ log: { key: string; to: string }[] }>('factory.list', {})
  expect(log.filter((l) => l.key === 'ENG-1').map((l) => l.to)).toEqual([
    'proposed',
    'queued',
    'working',
    'claimed',
    'reviewing',
    'delivered',
    'accepted',
  ])
  expect(ghCalls().filter((l) => l.startsWith('pr '))).toEqual([])
  const [m] = await c2.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
  expect(m!.kinds).toEqual([{ kind: 'research', accepted: 1, rejected: 0, escaped: 0, usdPerAccepted: 0.5 }])
  expect([m!.closed, m!.inWindow]).toEqual([{ kept: 0, escaped: 0, closed: 0, dropped: 0 }, 0]) // code's: no held window
}, 40_000)

test("2: a turn's end without a document is the defect no result document, not no commits", async () => {
  const { a, reach, list, end } = await doc({ retries: 1 })
  await end(0)
  await until(() => (a.sends.length > 1 ? true : null), 10_000, 'the retry')
  expect(a.sends[1]).toContain('not done yet: no result document')
  expect((await list()).log.map((l) => l.reason)).toContain('retry: no result document')
  await end(1)
  expect((await reach('ENG-1', 'waiting-human')).reason).toBe('defect: no result document')
}, 20_000)

test('3: factory_result is refused to a chat off the line, the reviewer, an item not working and a code item; its size is capped', async () => {
  const { c, p, a, reach, item, hand, end, envs, token } = await doc({ ...seats(1), wip: 2 })
  await expect(hand('x'.repeat(100_001))).rejects.toThrow('text must be 1 to 100000 characters')
  await expect(hand('  ')).rejects.toThrow('text must be 1 to 100000 characters')
  await until(() => a.emits[0] ?? null, 10_000, "ENG-1's turn")
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-2' })
  const code = await until(() => a.tokens[1] ?? null, 10_000, "ENG-2's builder")
  await expect(hand(DOC, code)).rejects.toThrow('ENG-2 is a code task')
  const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree', name: 'side' })
  const side = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
  await c.call('session.send', { session: side.id, text: 'hi' })
  await expect(hand(DOC, await until(() => a.tokens[2] ?? null, 10_000, 'the side chat'))).rejects.toThrow(
    'this chat builds no item now',
  )
  await hand(DOC)
  await end(0)
  await reach('ENG-1', 'reviewing')
  const i = await until(() => a.revs[0]?.token ?? null, 10_000, 'the reviewer')
  await expect(hand(DOC, i)).rejects.toThrow('this chat builds no item now')
  await expect(hand(DOC)).rejects.toThrow('this chat builds no item now') // its own builder, the item reviewing
  expect((await item('ENG-1')).result).toBe(DOC)
  // the tool: listed in a document kind's builder chat alone
  const env = (t: string) => envs.find((e) => e.DUCKDOCK_MCP_TOKEN === t)!
  expect([env(token).DUCKDOCK_MCP_DOC, env(code).DUCKDOCK_MCP_DOC, env(i).DUCKDOCK_MCP_DOC]).toEqual([
    '1',
    undefined,
    undefined,
  ])
  const { listed } = await import('../mcp.ts')
  const names = (...f: boolean[]) =>
    listed(true, true, ...f)
      .filter((t) => t.name.startsWith('factory'))
      .map((t) => t.name)
  expect([names(false, true, true), names(false, true), names(true, false, true)]).toEqual([
    ['factory_propose', 'factory_ask', 'factory_dispute', 'factory_result'],
    ['factory_propose', 'factory_ask', 'factory_dispute', 'factory_already'], // a code builder: done already
    ['factory_verdict'],
  ])
  expect(AGENT_METHODS).toContain('factory.result')
}, 30_000)

test('4: reject sends it back to the same chat with the note, as an attempt; past retries it waits for the human', async () => {
  const { a, reach, item, hand, end, accept, judge, c, p } = await doc({ retries: 2 })
  await hand(DOC)
  await end(0)
  await judge(1)
  const d = await reach('ENG-1', 'delivered')
  await expect(c.call('factory.accept', { project: p.id, key: 'ENG-1', verdict: 'maybe' })).rejects.toThrow(
    'verdict must be "accept", "reject" or "seen"',
  )
  const r = await accept('reject', 'cite the profile')
  expect(r).toMatchObject({
    state: 'working',
    attempts: 1,
    turns: d.turns,
    costUsd: d.costUsd,
    session: d.session,
    reason: 'rejected: cite the profile',
    result: null,
  })
  await until(() => (a.sends.length > 1 ? true : null), 10_000, 'the note')
  expect(a.sends[1]).toContain('your document was not accepted: cite the profile')
  expect(await c.call<Session[]>('session.list')).toHaveLength(2) // the same builder chat, and its reviewer
  await end(1) // no new document: the stint's old one is not judged again
  await until(
    async () => ((await item('ENG-1')).reason === 'retry: no result document' ? true : null),
    10_000,
    'the defect',
  )
  await hand(`${DOC}\n\nProfile: p95 840 ms.`)
  await end(2)
  await judge(2)
  await reach('ENG-1', 'delivered')
  expect(await accept('reject')).toMatchObject({
    state: 'waiting-human',
    reason: 'rejected by the human',
    attempts: 2,
  })
  expect(a.sends).toHaveLength(3)
  const [m] = await c.call<FactoryMetrics[]>('factory.metrics', { project: p.id })
  expect(m!.kinds).toEqual([{ kind: 'research', accepted: 0, rejected: 2, escaped: 0, usdPerAccepted: null }])
}, 30_000)

test("5: the gate's research verdict queues a research item from the proposal and defers it after that", async () => {
  const l = await line('hang')
  await l.enqueue('ENG-1', 'x', { title: 'fix it' })
  await l.reach('ENG-1', 'working')
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  await expect(l.c.call('factory.propose', { token, title: 'x', prompt: 'y', kind: 'essay' })).rejects.toThrow(
    'factory_propose: kind must be one of code, research',
  )
  await l.c.call('factory.propose', {
    token,
    title: 'Split the store',
    prompt: 'do it\n\n## Acceptance criteria\n- the router no longer reads cookies',
    kind: 'plan',
  })
  const gate = (key: string, verdict: string, o: object = {}) =>
    l.c.call<FactoryItem>('factory.gate', { project: l.p.id, key, verdict, ...o })
  await expect(gate('FP-1', 'research', { kind: 'code' })).rejects.toThrow(
    'kind goes with go, clarify or defer, not research',
  )
  expect(await gate('FP-1', 'research')).toMatchObject({ state: 'deferred', reason: 'after FP-2', kind: 'plan' })
  const r = await l.item('FP-2')
  expect(r).toMatchObject({ state: 'queued', kind: 'research', spawnedFrom: 'FP-1', source: 'human' })
  expect(r.prompt).toStartWith('Research: Split the store\n\n')
  expect(r.prompt).toContain('> Split the store\n> \n> do it') // the task, quoted: context
  // its own criteria, not the task's
  expect(criteriaOf(acceptanceOf(r.prompt), 'research').map((x) => x.text)).toEqual([
    'the questions the task leaves open are named and each answered, or marked as unknown with what would answer it',
    'the options for doing it are compared, each with its cost and its risk',
    'one option is recommended, with why',
    'its conclusions rest on sources or data, not on assumptions',
    "it answers the task's question, and nothing outside the task",
  ])
  expect((await l.list()).log.filter((x) => x.key === 'FP-2').map((x) => `${x.from} ${x.to} ${x.reason}`)).toEqual([
    'null queued research for FP-1',
  ])
  expect(await gate('FP-1', 'go', { kind: 'code' })).toMatchObject({ state: 'queued', kind: 'code' }) // the human sets the kind
}, 30_000)

test("6: a code item is as before: kind code, no document, a PR; accept is the human's and only for a delivered item", async () => {
  ghReset()
  const { c, p, a, reach, enqueue } = await line('commit')
  expect((await enqueue('ENG-1', 'x', { kind: 'essay' })).reason).toStartWith(
    "not ready: kind: ENG-1's Kind must be one of",
  ) // its ticket's Kind line
  // another key: ENG-1's ticket fixed would send it to the line by itself (recheck), racing an enqueue of it
  await enqueue('ENG-2', 'x', { title: 'fix it' })
  expect(await reach('ENG-2', 'pr')).toMatchObject({ kind: 'code', result: null })
  expect(a.sends[0]).toContain('Commit your work')
  await expect(c.call('factory.accept', { project: p.id, key: 'ENG-2', verdict: 'accept' })).rejects.toThrow(
    'ENG-2 is pr; only a delivered item is accepted or rejected',
  )
  expect(AGENT_METHODS).not.toContain('factory.accept')
}, 20_000)

test("accept with the repo's tracker: the document as a comment, then done; tracker = false: neither; a halt refuses both verdicts", async () => {
  for (const tracker of [true, false]) {
    const { c, p, hand, end, reach, accept, judge, mapped } = await doc({ tracker })
    await mapped()
    await hand(DOC)
    await end(0)
    await judge(1)
    await reach('ENG-1', 'delivered')
    await c.call('factory.halt', { project: p.id, on: true })
    await expect(accept('accept')).rejects.toThrow('the line is halted')
    await expect(accept('reject', 'x')).rejects.toThrow('the line is halted')
    await c.call('factory.halt', { project: p.id, on: false })
    calls = []
    await accept('accept', 'good')
    if (!tracker) {
      await Bun.sleep(500) // the accept's own tracker write, not a tick's
      expect(calls).toEqual([])
      continue
    }
    await until(
      () => (calls.some((x) => x.variables?.input?.stateId === 'st-done') ? true : null),
      10_000,
      'the done move',
    )
    const i = calls.findIndex(isDocComment),
      done = calls.findIndex((x) => x.variables?.input?.stateId === 'st-done')
    expect(calls[i].variables.input.body).toBe(`duckdock factory: ENG-1's result, accepted (good)\n\n${DOC}`)
    expect(i).toBeLessThan(done)
    await cleanup()
  }
}, 40_000)

test("the document is stored redacted, and shown and sent redacted with today's secrets too", async () => {
  const { c, hand, end, judge, reach, accept, mapped, home } = await doc()
  await mapped()
  await c.call('secret.set', { name: 'OLD_TOKEN', value: 'old-s3cr3t-4417' })
  await hand(`${DOC}\n\nold: old-s3cr3t-4417, new: new-s3cr3t-9921`)
  const stored = (openDb(home).raw.query('SELECT text FROM factory_results').get() as { text: string }).text
  expect(stored).not.toContain('old-s3cr3t-4417') // stored redacted
  expect(stored).toContain('new-s3cr3t-9921') // not a secret yet
  await c.call('secret.set', { name: 'NEW_TOKEN', value: 'new-s3cr3t-9921' })
  await end(0)
  const i = await judge(1)
  expect(i.sends[0]).not.toContain('new-s3cr3t-9921')
  expect((await reach('ENG-1', 'delivered')).result).not.toContain('new-s3cr3t-9921')
  await accept('accept')
  await until(() => (calls.some(isDocComment) ? true : null), 10_000, 'the comment')
  const body: string = calls.find(isDocComment).variables.input.body
  expect(body).toContain('The session lookup runs twice')
  expect([body.includes('old-s3cr3t-4417'), body.includes('new-s3cr3t-9921')]).toEqual([false, false])
}, 30_000)

test('reviewers = 0 is for code: a document is still reviewed, and its item says one reviewer', async () => {
  const { hand, end, reach, judge } = await doc({ ...seats(0) })
  await hand(DOC)
  await end(0)
  const r = await reach('ENG-1', 'reviewing')
  expect([r.limits.reviewers, r.review?.seats]).toEqual([1, 1]) // one count (protocol.ts seatsFor): its tip and its line
  await judge(1)
  await reach('ENG-1', 'delivered')
}, 20_000)

test('a review fail parked past retries drops the document: queued again, it is not judged again unrevised', async () => {
  const { c, p, hand, end, judge, reach, a } = await doc({ retries: 0 })
  await hand(DOC)
  await end(0)
  await judge(1, false)
  expect(await reach('ENG-1', 'waiting-human')).toMatchObject({ reason: 'review failed: c1', result: null })
  await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'queued' })
  // judged as its chat stands: no document of this stint
  expect((await reach('ENG-1', 'waiting-human')).reason).toBe('defect: no result document')
  expect(a.revs[0]!.sends).toHaveLength(1)
}, 30_000)

test('the document is the one doc names: a row written after it (a crash between the two writes) is never shown nor judged', async () => {
  const { hand, end, judge, reach, home } = await doc()
  await hand('first')
  await hand(DOC) // replaces it
  const db = openDb(home)
  db.raw.run(
    "INSERT INTO factory_results (project, key, run, round, text, ts) SELECT project, key, run, round, 'orphan', ts FROM factory_results LIMIT 1",
  )
  await end(0)
  const i = await judge(1)
  expect(i.sends[0]).toContain(DOC)
  expect(i.sends[0]).not.toContain('orphan')
  expect((await reach('ENG-1', 'delivered')).result).toBe(DOC)
}, 20_000)

test('the comment is capped whole (header, note, document); a failed comment leaves the ticket where it is', async () => {
  for (const fails of [false, true]) {
    const { hand, end, judge, reach, accept, mapped, list } = await doc()
    await mapped()
    await hand('x'.repeat(29_990))
    await end(0)
    await judge(1)
    await reach('ENG-1', 'delivered')
    commentFails = fails
    calls = []
    await accept('accept', 'n'.repeat(100))
    if (!fails) {
      await until(
        () => (calls.some((x) => x.variables?.input?.stateId === 'st-done') ? true : null),
        10_000,
        'the done move',
      )
      const body: string = calls.find(isDocComment).variables.input.body
      expect(body.length).toBeLessThanOrEqual(30_000)
      expect(body).toEndWith('(cut here: the whole document is on the line)')
      await cleanup()
      continue
    }
    await until(
      async () => ((await list()).log.some((l) => l.reason?.startsWith('tracker:')) ? true : null),
      10_000,
      "the failure's note",
    )
    await aTick()
    expect(calls.some((x) => x.variables?.input?.stateId === 'st-done')).toBe(false)
  }
}, 40_000)

test("accept sends the comment through the repo's mapping alone: unmapped, or another team's key, nothing goes", async () => {
  for (const map of [null, { tracker: 'linear', team: 'OPS' }]) {
    const { hand, end, judge, reach, accept, mapped } = await doc()
    await mapped(map)
    await hand(DOC)
    await end(0)
    await judge(1)
    await reach('ENG-1', 'delivered')
    calls = []
    await accept('accept')
    await Bun.sleep(500) // the accept's own tracker write, not a tick's
    expect(calls).toEqual([])
    await cleanup()
  }
}, 40_000)

test("the acceptor's note is redacted in the comment too", async () => {
  const { c, hand, end, judge, reach, accept, mapped } = await doc()
  await mapped()
  await c.call('secret.set', { name: 'NOTE_TOKEN', value: 'note-s3cr3t-5150' })
  await hand(DOC)
  await end(0)
  await judge(1)
  await reach('ENG-1', 'delivered')
  await accept('accept', 'rotate note-s3cr3t-5150 after')
  await until(() => (calls.some(isDocComment) ? true : null), 10_000, 'the comment')
  const body: string = calls.find(isDocComment).variables.input.body
  expect(body).toContain('rotate ')
  expect(body).not.toContain('note-s3cr3t-5150')
}, 30_000)

test('reject drops the document and moves the item as one write: a failed move leaves it delivered, its document kept', async () => {
  const { hand, end, judge, reach, accept, item, home } = await doc()
  await hand(DOC)
  await end(0)
  await judge(1)
  await reach('ENG-1', 'delivered')
  const db = openDb(home)
  db.raw.run(
    "CREATE TRIGGER no_move BEFORE UPDATE OF state ON factory_items WHEN NEW.state IS NOT OLD.state BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  )
  await expect(accept('reject', 'x')).rejects.toThrow('disk full')
  expect(await item('ENG-1')).toMatchObject({ state: 'delivered', result: DOC })
  db.raw.run('DROP TRIGGER no_move')
  expect(await accept('accept')).toMatchObject({ state: 'accepted', result: DOC })
}, 30_000)
