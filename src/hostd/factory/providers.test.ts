// A provider out (factory/outage.ts markOut, probeOuts, clearOut): a wait instead of a judgment, for one chat or the
// whole host; the reviewer goes to the other family; a probe or the human brings it back. Scripted agents, a fake gh.
import { afterEach, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { git } from '../../node/git.ts'
import {
  agentOf,
  reviewerOf,
  type AgentUsage,
  type FactoryItem,
  type FactoryRoom,
  type ListUsage,
  type ProviderOut,
  type Session,
  waitOf,
} from '../../protocol.ts'
import { accountProbe, resetAccounts } from '../agents/accounts.ts'
import { openDb } from '../db.ts'
import {
  act,
  agent,
  allBack,
  aTick,
  claudeAs,
  cleanup,
  client,
  commit,
  fakeGh,
  line,
  putOut,
  start,
  until,
  seats,
  worded,
} from '../hostd-harness.ts'
import { createFactoryStore } from './store/store.ts'

afterEach(cleanup)
fakeGh()

// The factory line's provider outages (factory/factory.ts outage, resume): a wait instead of a judgment, on scripted agents.
const outUntil = (i: FactoryItem) => waitOf(i, 'outage')?.until

describe("a chat's provider out", () => {
  const OVERLOADED = 'claude: API Error: 529 overloaded'
  const CARRY_ON = `duckdock factory: the provider was out (${OVERLOADED}). Carry on with the task.`
  // The wait over and the provider back (as a probe would bring it).
  const over = (home: string) => {
    const db = openDb(home)
    db.raw.run('UPDATE factory_items SET wait_until = 1')
    allBack(home)
  }

  const held = async (o: object = {}) => {
    const l = await line('held', o)
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
    return l
  }
  const waiting = <T extends FactoryItem>(item: (k: string) => Promise<T>) =>
    until(async () => ((x) => (outUntil(x) ? x : null))(await item('ENG-1')), 10_000, 'the wait')

  test('a wait that ran out while hostd was down is carried on at its start, never judged', async () => {
    const one = await held({ retries: 0 })
    one.a.emits[0]!({ type: 'error', message: OVERLOADED })
    one.a.emits[0]!({ type: 'turn_complete' })
    await waiting(one.item)
    one.c.close()
    await one.s.stop()
    over(one.home) // while down
    const a = agent('held')
    const c = await client((await start(one.home, a.factory)).path)
    await until(() => (a.sends.length ? true : null), 10_000, 'the carry-on')
    expect(a.sends).toEqual([CARRY_ON])
    expect((await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]).toMatchObject({
      step: 'build',
      waits: [],
      attempts: 0,
    })
  }, 30_000)

  test('a chat that fails at the provider (error status, no turn end) waits, then is told to carry on in the same chat', async () => {
    const { a, c, item, home } = await held({ retries: 0 })
    a.emits[0]!({ type: 'exit', message: OVERLOADED })
    const w = await waiting(item)
    expect([w.state, w.turns, w.costUsd, w.reason]).toEqual(['build', 0, 0, `provider: ${OVERLOADED}; waiting`])
    over(home)
    await until(() => (a.sends.length > 1 ? true : null), 10_000, 'the carry-on')
    expect(a.sends[1]).toBe(CARRY_ON)
    expect((await c.call<Session[]>('session.list')).map((s) => s.id)).toEqual([w.session!])
    expect((await item('ENG-1')).state).toBe('build')
  }, 20_000)

  test.each<[string, (resume: string | undefined) => Error, string]>([
    ['fails to start', () => new Error(OVERLOADED), `provider: agent start failed: ${OVERLOADED}; waiting`],
    [
      'fails to resume its session',
      (id) => Object.assign(new Error(`${id}: 503 overloaded`), { resume: true }),
      'a1: 503 overloaded',
    ],
  ])(
    'a carry-on whose agent %s at the provider waits again, not parked',
    async (_, fail, said) => {
      const one = await held({ retries: 0 })
      one.a.emits[0]!({ type: 'exit', message: OVERLOADED })
      await waiting(one.item)
      one.c.close()
      await one.s.stop()
      over(one.home)
      const c = await client(
        (
          await start(one.home, async (o) => {
            throw fail(o.resume)
          })
        ).path,
      )
      const item = async () => worded((await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!)
      const w = await until(
        async () => ((x) => (outUntil(x)! > Date.now() ? x : null))(await item()),
        10_000,
        'the second wait',
      )
      await aTick() // the rejected send's catch has run
      const now = await item()
      expect(now).toMatchObject({ state: 'build', waits: [{ kind: 'outage', until: outUntil(w) }] })
      expect(now.reason).toContain(said)
    },
    30_000,
  )

  for (const how of ['no turn end', 'its turn ended'] as const)
    test(`a reviewer chat that fails at the provider (${how}), the other family out too, waits, its turn not counted, then its round's prompt goes again to it`, async () => {
      const { c, p, a, item, home } = await line('commit', { ...seats(1) })
      await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
      const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, "the reviewer's prompt")
      const { turns, reviewer: id } = await item('ENG-1')
      putOut(home, p.id) // no fallback
      if (how === 'no turn end') i.emits[0]!({ type: 'exit', message: 'codex: 503 overloaded' })
      else {
        i.emits[0]!({ type: 'error', message: 'codex: 503 overloaded' })
        i.emits[0]!({ type: 'turn_complete', costUsd: 0.25 })
      }
      const w = await waiting(item)
      expect([w.state, w.reviewer, w.turns, w.reason]).toEqual([
        'review',
        id,
        turns,
        'provider: codex: 503 overloaded; waiting',
      ])
      await aTick()
      expect([a.revs.length, i.sends.length, (await item('ENG-1')).state]).toEqual([1, 1, 'review'])
      over(home)
      // a dead agent is started again; a live one gets it in place
      const again = () => (how === 'no turn end' ? a.revs[1]?.sends[0] : i.sends[1])
      expect(await until(() => again() ?? null, 10_000, 'the prompt again')).toBe(i.sends[0]!)
      expect(await item('ENG-1')).toMatchObject({ state: 'review', reviewer: id, waits: [] })
    }, 20_000)

  test('a provider error the agent went on past is no outage: the turn is judged', async () => {
    const { a, c, reach } = await held()
    a.emits[0]!({ type: 'error', message: OVERLOADED })
    a.emits[0]!({ type: 'assistant_text', text: 'retried, done' })
    const ws = (await c.call<Session[]>('session.list'))[0]!.workspace
    writeFileSync(join(ws.dir, 'f.txt'), 'x\n')
    await git(ws.dir, ['add', '.'])
    await commit(ws.dir, 'work')
    a.emits[0]!({ type: 'turn_complete' })
    expect(outUntil(await reach('ENG-1', 'pr'))).toBeUndefined()
  }, 20_000)

  // OUTAGE caught "billing quota configuration" by its "quota" and held the whole provider out; waiting never mends a
  // billing setup (the human, 2026-11-30). No recorded stream carries this text: it is the adapters' own exclusion.
  test("a chat that fails on the account's billing setup is judged, not held as the provider out", async () => {
    const { a, item } = await held({ retries: 0 })
    a.emits[0]!({ type: 'exit', message: 'antigravity: billing quota configuration is missing for this project' })
    const w = await until(
      async () => ((x) => (x.state !== 'build' ? x : null))(await item('ENG-1')),
      10_000,
      'a judgment',
    )
    expect([outUntil(w), w.reason?.startsWith('provider:')]).toEqual([undefined, false])
  }, 20_000)

  test('a chat whose prompt never went (hostd stopped between its making and the send) is prompted once its provider is back, a stop and a requeue between, not judged', async () => {
    const one = await line('hang', { retries: 0 })
    await one.c.call('factory.enqueue', { project: one.p.id, key: 'ENG-1' })
    const id = await until(async () => (await one.item('ENG-1'))?.session ?? null, 10_000, 'its chat')
    await until(() => (one.a.sends.length ? true : null), 10_000, 'its prompt')
    one.c.close()
    await one.s.stop()
    openDb(one.home).raw.query("DELETE FROM events WHERE session_id = ? AND type IN ('user', 'turn_start')").run(id) // as if never sent
    putOut(one.home, one.p.id)
    const a = agent('hang')
    const c = await client((await start(one.home, a.factory)).path)
    await aTick()
    await act(c, one.p.id, 'ENG-1', { do: 'stop' })
    allBack(one.home)
    await act(c, one.p.id, 'ENG-1', { do: 'requeue' }) // its message goes after the prompt
    await until(() => (a.sends.length ? true : null), 10_000, 'the prompt')
    expect(a.sends[0]).toEndWith(
      '---\nENG-1: do it\n\nhttps://tracker.test/ENG-1\n\nKind: code\n\nx\n\n## Acceptance criteria\n- ok',
    ) // the task after the instruction (P10)
    expect(worded((await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!)).toMatchObject({
      state: 'build',
      session: id,
      attempts: 0,
    })
  }, 30_000)
})

// A provider out for the whole host (factory/outage.ts markOut, probeOuts, clearOut): its items wait, new starts on
// it wait, the reviewer goes to the other family; a probe or the human brings it back, and the items carry on.
describe('a provider out for the host', () => {
  const status = accountProbe.claudeStatus
  afterEach(() => ((accountProbe.claudeStatus = status), resetAccounts()))
  const OVERLOADED = 'claude: API Error: 529 overloaded'
  const CARRY_ON = `duckdock factory: the provider was out (${OVERLOADED}). Carry on with the task.`
  // The probe's reading: the agents' usage, as the test sets it (next), once the test lets it go (hold).
  const probe = () => {
    const p = {
      next: { windows: [], error: 'down' } as Omit<AgentUsage, 'fetchedAt'>,
      hold: null as Promise<unknown> | null,
      n: 0,
    }
    const usage: ListUsage = async () => (p.n++, await p.hold, p.next)
    return Object.assign(p, { usage })
  }
  const waits = (home: string, key: string) => createFactoryStore(openDb(home).raw).providerWas(key)?.waits
  // Its until over: the next tick probes it.
  const due = (home: string) => openDb(home).raw.run('UPDATE factory_providers SET until = 1 WHERE until IS NOT NULL')
  const outOf = (l: Awaited<ReturnType<typeof line>>) =>
    until(async () => ((x) => (x.length ? x : null))((await l.list()).providers), 10_000, 'the provider out')

  test('an outage puts the provider out for the host: its items and new starts wait; a full window keeps it out till its reset, a good probe brings them back', async () => {
    const pr = probe()
    const l = await line('held', { wip: 3, retries: 1 }, undefined, undefined, pr.usage)
    await l.enqueue('ENG-1')
    await until(() => (l.a.emits.length ? true : null), 10_000, "ENG-1's prompt") // emits in order: ENG-1's first
    await l.enqueue('ENG-2')
    await until(() => (l.a.emits.length === 2 ? true : null), 10_000, "ENG-2's prompt")
    l.a.emits[0]!({ type: 'exit', message: OVERLOADED })
    const [p] = await outOf(l)
    expect(p).toMatchObject({ key: 'claude:unknown', agent: 'claude', account: 'unknown', reason: OVERLOADED })
    expect(p!.until).toBeGreaterThan(Date.now() + 4 * 60_000)
    // its own turn failed; the other's runs on, held
    await until(async () => (outUntil(await l.item('ENG-2')) === p!.until ? true : null), 10_000, 'the hold')
    expect(await l.item('ENG-1')).toMatchObject({
      waits: [{ kind: 'outage', until: p!.until }],
      reason: `provider: ${OVERLOADED}; waiting`,
    })
    expect((await l.item('ENG-2')).reason).toBeNull()
    // the other's turn ends well, with no commits: its retry would go to the provider out, so it waits unsent
    l.a.emits[1]!({ type: 'turn_complete' })
    await l.enqueue('ENG-3')
    // The turn's end clears its wait; its judgment (git reads) holds the retry and sets it again.
    await until(
      async () => ((x) => (x.turns === 1 && outUntil(x) === p!.until) || null)(await l.item('ENG-2')),
      10_000,
      "ENG-2's retry held",
    )
    await aTick()
    expect(await l.item('ENG-2')).toMatchObject({
      state: 'build',
      turns: 1,
      attempts: 0,
      waits: [{ until: p!.until }],
    })
    expect([(await l.item('ENG-3')).state, l.a.sends.length]).toEqual(['queued', 2])

    const reset = Date.now() + 40 * 60_000
    pr.next = {
      windows: [
        { label: '5h', usedPercent: 100, resetsAt: reset },
        { label: 'week:Opus', usedPercent: 100, resetsAt: reset + 86_400_000 }, // one model's: no sign
      ],
    }
    due(l.home)
    await until(async () => ((await l.list()).providers[0]?.until === reset ? true : null), 10_000, 'the failed probe')
    expect(waits(l.home, 'claude:unknown')).toBe(1)
    expect([outUntil(await l.item('ENG-1')), outUntil(await l.item('ENG-2'))]).toEqual([reset, reset])
    expect(l.a.sends.length).toBe(2)

    pr.next = {
      windows: [
        { label: '5h', usedPercent: 40, resetsAt: reset },
        { label: 'week:Opus', usedPercent: 100, resetsAt: reset },
      ],
      error: 'plan limits unavailable', // beside a reading: no sign
    }
    due(l.home)
    await until(() => (l.a.sends.length >= 5 ? true : null), 10_000, 'the carry-on, the retry and the queued start')
    expect((await l.list()).providers).toEqual([])
    expect(l.a.sends.slice(2).filter((x) => x === CARRY_ON)).toHaveLength(1) // ENG-1's alone: its own turn failed
    expect(l.a.sends.slice(2).filter((x) => x.startsWith('duckdock factory: not done yet'))).toHaveLength(1)
    expect((await l.item('ENG-3')).state).toBe('build')
  }, 40_000)

  test('a failed chat that shows again (a rename) is the same outage, not a new one', async () => {
    const pr = probe()
    pr.hold = new Promise(() => {}) // under way for good
    const l = await line('held', { retries: 0 }, undefined, undefined, pr.usage)
    await l.enqueue('ENG-1')
    await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
    l.a.emits[0]!({ type: 'exit', message: OVERLOADED })
    await outOf(l)
    due(l.home)
    await until(() => (pr.n ? true : null), 10_000, 'the probe')
    const [s] = await l.c.call<Session[]>('session.list')
    await l.c.call('session.rename', { session: s!.id, title: 'x' })
    await aTick()
    expect((await l.list()).providers[0]?.until).toBe(1) // as the probe took it: its answer still counts
    expect(waits(l.home, 'claude:unknown')).toBe(1)
  }, 20_000)

  test("the human's resume brings it back at once; a probe under way meanwhile changes nothing", async () => {
    const pr = probe()
    let go = () => {}
    pr.hold = new Promise<void>((f) => (go = f))
    const l = await line('held', { retries: 0 }, undefined, undefined, pr.usage)
    await l.enqueue('ENG-1')
    await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
    l.a.emits[0]!({ type: 'exit', message: OVERLOADED })
    const [p] = await outOf(l)
    due(l.home)
    await until(() => (pr.n ? true : null), 10_000, 'the probe')
    await expect(l.c.call('factory.providerResume', { key: 'codex:nobody' })).rejects.toThrow(
      'no provider codex:nobody out',
    )
    await l.c.call('factory.providerResume', { key: p!.key })
    expect((await l.list()).providers).toEqual([])
    go() // the probe fails, too late
    await until(() => (l.a.sends.length > 1 ? true : null), 10_000, 'the carry-on')
    expect(l.a.sends[1]).toBe(CARRY_ON)
    await aTick()
    expect((await l.list()).providers).toEqual([])
    expect(await l.item('ENG-1')).toMatchObject({ state: 'build', waits: [], reason: null })
    // out again within the hour: the backoff goes on from its waits
    l.a.emits[1]!({ type: 'exit', message: OVERLOADED })
    const [q] = await outOf(l)
    expect(waits(l.home, 'claude:unknown')).toBe(2)
    expect(q!.until).toBeGreaterThan(Date.now() + 9 * 60_000)
  }, 20_000)

  test('a usage limit days off: a probe that reads room sends its builder on; one that shows no reason keeps it out', async () => {
    const pr = probe()
    pr.next = { windows: [], account: { kind: 'subscription' } }
    const l = await line('held', { wip: 1, retries: 0 }, undefined, undefined, pr.usage)
    await l.enqueue('ENG-1')
    await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
    l.a.emits[0]!({
      type: 'usage_limit',
      message: 'usage limit reached',
      resetAt: Date.now() + 3 * 86_400_000,
      retry: true,
    })
    l.a.emits[0]!({ type: 'turn_complete' })
    await outOf(l)
    due(l.home)
    await until(async () => ((await outOf(l))[0]!.until > 1 ? true : null), 10_000, 'the probe with no sign')
    expect(l.a.sends.length).toBe(1)
    pr.next = { windows: [{ label: 'week', usedPercent: 40, resetsAt: null }] }
    due(l.home)
    await until(() => (l.a.sends.length > 1 ? true : null), 10_000, 'the carry-on')
    expect(l.a.sends[1]).toBe(l.a.sends[0]!) // the brief that the limit refused
    expect((await l.list()).providers).toEqual([])
    await until(
      async () => (await l.c.call<Session[]>('session.list'))[0]!.limit === undefined || null,
      10_000,
      'no limit',
    )
    await until(async () => (await l.item('ENG-1')).waits.length === 0 || null, 10_000, 'no wait')
  }, 20_000)

  test('a queued item on an out provider holds no wip place: a newer one on a free provider starts', async () => {
    const l = await line('held', { wip: 1, retries: 0 }, undefined, undefined, probe().usage)
    putOut(l.home, l.p.id)
    await l.enqueue('ENG-1')
    await l.enqueue('ENG-2', undefined, undefined, { agent: 'codex' })
    await until(() => (l.a.sends.length ? true : null), 10_000, "the free one's prompt")
    await aTick()
    expect([(await l.item('ENG-1')).state, (await l.item('ENG-2')).state, l.a.sends.length]).toEqual([
      'queued',
      'build',
      1,
    ])
  }, 20_000)

  test("a provider out before its account was known stands for the agent's accounts; once known, the key is the account's", async () => {
    claudeAs('me@x.io')
    const l = await line('held', { retries: 0 }, undefined, undefined, probe().usage)
    putOut(l.home, l.p.id) // as if out before its account was known
    await l.enqueue('ENG-1')
    await aTick()
    expect([(await l.item('ENG-1')).state, l.a.sends.length]).toEqual(['queued', 0])
    await l.c.call('factory.providerResume', { key: 'claude:unknown' })
    await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
    l.a.emits[0]!({ type: 'exit', message: OVERLOADED })
    const [p] = await outOf(l)
    expect(p).toMatchObject({ key: 'claude:me@x.io', account: 'me@x.io', label: 'me@x.io' })
    expect(outUntil(await l.item('ENG-1'))).toBe(p!.until)
  }, 20_000)

  test('a new builder takes the next model of its list past an out provider, as the room tells a hub', async () => {
    const l = await line('held', { tasks: { code: [{ agent: 'codex' }, { agent: 'claude', model: 'next' }] } })
    putOut(l.home, l.p.id, { key: 'codex:unknown', agent: 'codex' })
    expect((await l.c.call<FactoryRoom>('factory.room')).projects[0]!.builder.agent).toBe('claude')
    await l.enqueue('ENG-9')
    await l.reach('ENG-9', 'build')
    await until(() => (l.a.sends.length ? true : null), 10_000, 'its prompt')
    expect(agentOf(await l.item('ENG-9'))).toBe('claude')
  }, 20_000)

  for (const providerFailure of ['outage', 'usage limit'] as const)
    test(`a reviewer with a ${providerFailure} hands its round to a free provider in a new chat`, async () => {
      const l = await line(
        'commit',
        { ...seats(1), tasks: { review: [{ agent: 'codex', model: 'gpt-5' }, { agent: 'claude' }] } },
        undefined,
        undefined,
        probe().usage,
      )
      await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
      const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0] : null), 10_000, "the reviewer's prompt")
      const first = await l.item('ENG-1'),
        was = first.reviewer
      expect([agentOf(first), reviewerOf(first)?.agent, reviewerOf(first)?.fallback]).toEqual([
        'claude',
        'codex',
        undefined,
      ])
      if (providerFailure === 'usage limit') {
        i.emits[0]!({
          type: 'usage_limit',
          message: 'codex: usage limit reached',
          resetAt: Date.now() + 3 * 86_400_000,
        })
        i.emits[0]!({ type: 'turn_complete' })
      } else i.emits[0]!({ type: 'exit', message: 'codex: 503 overloaded' })
      const j = await until(() => (l.a.revs[1]?.sends.length ? l.a.revs[1] : null), 10_000, 'the fallback')
      expect(j.sends[0]).toBe(i.sends[0]!)
      const now = await l.item('ENG-1')
      expect([now.state, now.reviewer === was]).toEqual(['review', false])
      expect([reviewerOf(now)?.agent, reviewerOf(now)?.fallback]).toEqual(['claude', 'codex']) // the item says who reviews it, and who was out
      const chats = await l.c.call<Session[]>('session.list')
      expect(chats.find((s) => s.id === was)?.model).toBe('gpt-5')
      expect(chats.find((s) => s.id === was)?.limit).toBeUndefined()
      expect(chats.find((s) => s.id === now.reviewer)).toMatchObject({ agent: 'claude' })
      expect(chats.find((s) => s.id === now.reviewer)?.model).not.toBe('gpt-5')
      const { providers } = await l.list()
      expect(providers.map((x: ProviderOut) => x.key)).toEqual(['codex:unknown'])
      expect(providers[0]!.until).toBeLessThanOrEqual(Date.now() + 3_600_000) // a reset days off: probed within the hour
    }, 20_000)
})
