// A provider out for the whole host (factory.ts markOut, probeOuts, clearOut): its items wait, new starts on it wait,
// the reviewer goes to the other family; a probe or the human brings it back, and the items carry on.
import { afterEach, expect, test } from 'bun:test'

import type { AgentUsage, ListUsage, ProviderOut, Session } from '../protocol.ts'
import { accountProbe, resetAccounts } from './accounts.ts'
import { openDb } from './db.ts'
import { createFactoryStore } from './factory-store.ts'
import { aTick, cleanup, fakeGh, line, putOut, until, seats } from './hostd-harness.ts'

const status = accountProbe.claudeStatus
afterEach(() => ((accountProbe.claudeStatus = status), resetAccounts()))
afterEach(cleanup)

fakeGh()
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
  await until(async () => ((await l.item('ENG-2')).waitUntil === p!.until ? true : null), 10_000, 'the hold')
  expect(await l.item('ENG-1')).toMatchObject({ waitUntil: p!.until, reason: `provider: ${OVERLOADED}; waiting` })
  expect((await l.item('ENG-2')).reason).toBeNull()
  // the other's turn ends well, with no commits: its retry would go to the provider out, so it waits unsent
  l.a.emits[1]!({ type: 'turn_complete' })
  await l.enqueue('ENG-3')
  // The turn's end clears its wait; its judgment (git reads) holds the retry and sets it again.
  await until(
    async () => ((x) => (x.turns === 1 && x.waitUntil === p!.until) || null)(await l.item('ENG-2')),
    10_000,
    "ENG-2's retry held",
  )
  await aTick()
  expect(await l.item('ENG-2')).toMatchObject({ state: 'working', turns: 1, attempts: 0, waitUntil: p!.until })
  expect([(await l.item('ENG-3')).state, l.a.sends.length]).toEqual(['queued', 2])

  const reset = Date.now() + 2 * 3_600_000
  pr.next = {
    windows: [
      { label: '5h', usedPercent: 100, resetsAt: reset },
      { label: 'week:Opus', usedPercent: 100, resetsAt: reset + 86_400_000 }, // one model's: no sign
    ],
  }
  due(l.home)
  await until(async () => ((await l.list()).providers[0]?.until === reset ? true : null), 10_000, 'the failed probe')
  expect(waits(l.home, 'claude:unknown')).toBe(2)
  expect([(await l.item('ENG-1')).waitUntil, (await l.item('ENG-2')).waitUntil]).toEqual([reset, reset])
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
  expect((await l.item('ENG-3')).state).toBe('working')
}, 40_000)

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
  expect(await l.item('ENG-1')).toMatchObject({ state: 'working', waitUntil: null, reason: null })
  // out again within the hour: the backoff goes on from its waits
  l.a.emits[1]!({ type: 'exit', message: OVERLOADED })
  const [q] = await outOf(l)
  expect(waits(l.home, 'claude:unknown')).toBe(2)
  expect(q!.until).toBeGreaterThan(Date.now() + 9 * 60_000)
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
    'working',
    1,
  ])
}, 20_000)

test("a provider out before its account was known stands for the agent's accounts; once known, the key is the account's", async () => {
  accountProbe.claudeStatus = async () => ({ loggedIn: true, authMethod: 'claude.ai', email: 'me@x.io' })
  resetAccounts()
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
  expect((await l.item('ENG-1')).waitUntil).toBe(p!.until)
}, 20_000)

for (const providerFailure of ['outage', 'usage limit'] as const)
  test(`a reviewer with a ${providerFailure} hands its round to a free provider in a new chat`, async () => {
    const l = await line(
      'commit',
      { ...seats(1), reviewers: { pool: [{ agent: 'codex', model: 'gpt-5' }, { agent: 'claude' }] } },
      undefined,
      undefined,
      probe().usage,
    )
    await l.c.call('factory.enqueue', { project: l.p.id, key: 'ENG-1' })
    const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0] : null), 10_000, "the reviewer's prompt")
    const first = await l.item('ENG-1'),
      was = first.reviewer
    expect([first.agent, first.reviewerAgent, first.fallback]).toEqual(['claude', 'codex', null])
    if (providerFailure === 'usage limit') {
      i.emits[0]!({ type: 'usage_limit', message: 'codex: usage limit reached', resetAt: Date.now() + 60_000 })
      i.emits[0]!({ type: 'turn_complete' })
    } else i.emits[0]!({ type: 'exit', message: 'codex: 503 overloaded' })
    const j = await until(() => (l.a.revs[1]?.sends.length ? l.a.revs[1] : null), 10_000, 'the fallback')
    expect(j.sends[0]).toBe(i.sends[0]!)
    const now = await l.item('ENG-1')
    expect([now.state, now.reviewer === was]).toEqual(['reviewing', false])
    expect([now.reviewerAgent, now.fallback]).toEqual(['claude', 'codex']) // the item says who reviews it, and who was out
    const chats = await l.c.call<Session[]>('session.list')
    expect(chats.find((s) => s.id === was)?.model).toBe('gpt-5')
    expect(chats.find((s) => s.id === was)?.limit).toBeUndefined()
    expect(chats.find((s) => s.id === now.reviewer)).toMatchObject({ agent: 'claude' })
    expect(chats.find((s) => s.id === now.reviewer)?.model).not.toBe('gpt-5')
    expect((await l.list()).providers.map((x: ProviderOut) => x.key)).toEqual(['codex:unknown'])
  }, 20_000)
