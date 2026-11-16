import { afterEach, expect, test } from 'bun:test'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake, fakeSends } from '../adapters/fake.ts'
import { type AdapterEvent, type AdapterStart, isKind, type Session, type SessionEvent } from '../protocol.ts'
import { openDb } from './db.ts'
import { chat, cleanup, client, M1, manual, servers, start, temp, types, until, waitStatus } from './hostd-harness.ts'
import { startServer } from './server.ts'

afterEach(cleanup)

// A claude chat (plan mode on) whose turn asks, then hostd stopped and started again on the same home.
async function askedAtRestart(...asks: AdapterEvent[]) {
  const home = await temp(),
    m = manual()
  const first = await start(home, m.factory),
    c0 = await client(first.path)
  const s = await chat(c0, await temp(), 'folder')
  await c0.call('session.send', { session: s.id, text: 'go' })
  for (const e of asks) m.emit(e)
  await waitStatus(c0, s.id, 'needs-approval')
  c0.close()
  await first.stop()
  const c = await client((await start(home, m.factory)).path)
  const row = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
  const events = () => c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const was = (await events()).length
  const sent = (n: number) => until(() => (m.seen.sends.length === n ? m.seen.sends.at(-1)! : null), 5000, 'a send')
  return { m, s, c, row, events, was, sent }
}
const PLAN = { type: 'approval_request', id: 'p1', tool: 'ExitPlanMode', input: { plan: '1. do it' } } as const

test('a plan waiting at a restart waits on; approved, plan mode ends and the resumed agent implements it', async () => {
  const { m, s, c, row, events, was, sent } = await askedAtRestart(PLAN)
  const r = await row()
  expect([r.status, r.approval?.tool, r.plan]).toEqual(['needs-approval', 'ExitPlanMode', true])
  expect(types(await events())).not.toContain('error')
  await c.call('session.approve', { session: s.id, id: 'p1', decision: 'allow', message: 'tests first' })
  expect(await sent(2)).toBe('Implement this plan:\n\n1. do it\n\ntests first')
  expect(m.seen.starts.at(-1)!.resume).toBe(M1)
  const now = (await events()).slice(was)
  expect(types(now)).toEqual(['approval_resolved', 'user']) // the cut turn goes on: one end for it
  expect(now[0]).toMatchObject({ decision: 'allow' })
  expect([(await row()).status, (await row()).plan, (await row()).approval]).toEqual(['working', undefined, undefined])
})

test('a plan denied after a restart: the message goes to the resumed agent, plan mode stays; a hand-off sends nothing', async () => {
  const a = await askedAtRestart(PLAN)
  await a.c.call('session.approve', { session: a.s.id, id: 'p1', decision: 'deny', message: 'smaller steps' })
  expect(await a.sent(2)).toBe('smaller steps')
  expect([(await a.row()).status, (await a.row()).plan]).toEqual(['working', true])

  const b = await askedAtRestart(PLAN)
  await b.c.call('session.approve', { session: b.s.id, id: 'p1', decision: 'deny', message: 'handed off', stop: true })
  await waitStatus(b.c, b.s.id, 'idle')
  expect(b.m.seen.sends).toEqual(['go'])
  expect(types((await b.events()).slice(b.was))).toEqual(['approval_resolved', 'turn_end'])
})

test('a question waiting at a restart: its answers go to the resumed agent as text; a send declines it', async () => {
  const q: AdapterEvent = {
    type: 'question',
    id: 'q1',
    questions: [
      { text: 'Which DB?', options: [{ label: 'sqlite' }, { label: 'pg' }] },
      { text: 'Port?', options: [], custom: true },
    ],
  }
  const a = await askedAtRestart(q)
  expect((await a.row()).question?.id).toBe('q1')
  await a.c.call('session.answer', { session: a.s.id, id: 'q1', answers: [['sqlite'], ['5432']] })
  expect(await a.sent(2)).toBe('Which DB?\nsqlite\nPort?\n5432')
  expect(types((await a.events()).slice(a.was))).toEqual(['answered', 'user'])

  const b = await askedAtRestart(q)
  await b.c.call('session.send', { session: b.s.id, text: 'never mind' })
  expect(await b.sent(2)).toBe('never mind')
  expect((await b.events()).slice(b.was)).toMatchObject([
    { type: 'answered', id: 'q1', answers: null },
    { type: 'turn_end' },
    { type: 'user', text: 'never mind' },
    { type: 'turn_start' },
  ])
})

test('a secret answer stays redacted after a hostd restart', async () => {
  const home = await temp(),
    m = manual()
  const first = await start(home, m.factory),
    c0 = await client(first.path)
  const s = await chat(c0, await temp(), 'folder')
  await c0.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'question', id: 'q1', questions: [{ text: 'pin?', options: [], custom: true, secret: true }] })
  await waitStatus(c0, s.id, 'needs-approval')
  await c0.call('session.answer', { session: s.id, id: 'q1', answers: [['4821-7753']] })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c0, s.id, 'idle')
  c0.close()
  await first.stop()
  const c = await client((await start(home, m.factory)).path)
  await c.call('session.send', { session: s.id, text: 'again' })
  m.emit({ type: 'assistant_text', text: 'your pin was 4821-7753' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  const stored = openDb(home)
    .raw.query<{ payload: string }, []>("SELECT payload FROM events WHERE type = 'assistant_text'")
    .all()
  expect(stored).toHaveLength(1)
  expect(stored[0]!.payload).toContain('your pin was')
  expect(stored[0]!.payload).not.toContain('4821-7753')
})

test('two hostds started at once: one listens, the other exits before it touches tmp or scripts', async () => {
  const home = await temp()
  const both = await Promise.all([startServer(home, () => fake), startServer(home, () => fake)])
  const up = both.filter((x) => x !== null)
  servers.push(...up)
  expect(up.length).toBe(1)
  // What a third one would clean up or reap if it went on: a snapshot index, a script's process group.
  writeFileSync(join(home, 'tmp', 'index-left'), 'x')
  const db = openDb(home)
  db.addScriptProc(999_999, 'x')
  expect(await startServer(home, () => fake)).toBeNull()
  expect(existsSync(join(home, 'tmp', 'index-left'))).toBe(true)
  expect(db.scriptProcs()).toEqual([{ pgid: 999_999, started: 'x' }])
  // One started while the first stops: it exits too, the lock held until that stop is done (its scripts may still run).
  const stopping = up[0]!.stop() // idempotent: cleanup stops it again
  expect(await startServer(home, () => fake)).toBeNull()
  expect(db.scriptProcs()).toEqual([{ pgid: 999_999, started: 'x' }])
  db.close()
  await stopping
  const next = await startServer(home, () => fake) // the lock went with it
  expect(next).not.toBeNull()
  servers.push(next!)
})

test("a send killed after the agent's receipt is sent again once at start, and a retry with its rid adds no third", async () => {
  const home = await temp()
  let taking: Promise<void> | undefined = new Promise(() => {}) // the agent has the text; hostd never hears it took it
  const factory = async (o: AdapterStart) => {
    const a = await fake(o)
    return { ...a, send: (...x: Parameters<typeof a.send>) => (void a.send(...x), taking) }
  }
  let c = await client((await start(home, factory)).path)
  const from = await chat(c, await temp(), 'folder'),
    to = await chat(c, await temp(), 'folder')
  c.close()
  for (const s of servers.splice(0)) await s.stop()
  const db = openDb(home) // session.start's task, waiting in to
  db.appendEvent(to.id, {
    type: 'message',
    id: 'm1',
    from: from.id,
    fromTitle: from.title,
    workspace: 'w',
    text: 'task',
  })
  db.close()
  c = await client((await start(home, factory)).path)
  fakeSends.length = 0
  const deliver = { session: to.id, id: 'm1', deliver: true, rid: 'r-deliver' }
  void c.call('session.deliver', deliver).catch(() => {})
  const sent = () => fakeSends.filter((x) => x.text.includes('task')).length
  await until(() => sent() === 1 || null, 5000, 'the first send')
  c.close()
  for (const s of servers.splice(0)) await s.stop() // the kill: the receipt not written
  taking = undefined
  c = await client((await start(home, factory)).path)
  await until(() => sent() === 2 || null, 5000, 'the send again at start')
  expect(isKind(await c.call('session.deliver', deliver).catch((e: unknown) => e), 'unknown')).toBe(true)
  await Bun.sleep(100)
  expect(sent()).toBe(2)
})
