import { afterEach, expect, test } from 'bun:test'
import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

import { readBack, takenBack } from '../client/attach.ts'
import type { Client } from '../client/types.ts'
import { MAX_QUEUED, type AdapterEvent, type AdapterFactory, type Session, type SessionEvent } from '../protocol.ts'
import { chat, cleanup, client, repo, start, temp, until, waitStatus } from './hostd-harness.ts'

type Emit = (e: AdapterEvent) => void
// A real adapter's shape: what it says about a message (turn_started, usage_limit, its text, a failure) comes
// before its send() settles. scripts: by the message's text; none: the turn runs on till end(). held: texts the agent
// takes only at the turn's end, as claude takes a steer after its running tool.
function rig() {
  const sends: string[] = []
  const scripts = new Map<string, (emit: Emit) => void>()
  const held = new Set<string>(),
    taking: (() => void)[] = []
  let emit: Emit = () => {}
  const factory: AdapterFactory = async (o) => {
    emit = o.emit
    return {
      agentSessionId: 'q1',
      async send(text) {
        sends.push(text)
        scripts.get(text)?.(o.emit)
        if (held.has(text)) await new Promise<void>((r) => taking.push(r))
      },
      async interrupt() {
        o.emit({ type: 'error', message: 'interrupted by user' })
        o.emit({ type: 'turn_complete' })
      },
      approve() {},
      async stop() {},
    }
  }
  const take = () => taking.splice(0).forEach((r) => r()),
    finish = () => emit({ type: 'turn_complete' })
  return { factory, sends, scripts, held, take, finish, end: () => (take(), finish()) }
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

afterEach(cleanup)
let home = ''
async function boot(factory: AdapterFactory) {
  home = await temp()
  return client((await start(home, factory)).path)
}
type C = Awaited<ReturnType<typeof client>>
const rowOf = async (c: C, id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
const events = (c: C, id: string) => c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
const users = async (c: C, id: string) => (await events(c, id)).flatMap((e) => (e.type === 'user' ? [e.text] : []))
const texts = async (c: C, id: string) => (await rowOf(c, id)).queue?.map((x) => x.text)

// A chat at work on its first message, the agent rig's; a send mid-turn waits in the queue (steer off).
async function working(agent = 'claude') {
  const a = rig()
  const c = await boot(a.factory)
  await c.call('settings.dock', { dock: { steer: false } })
  const s = await chat(c, await repo(), 'folder', { agent })
  await c.call('session.send', { session: s.id, text: 'T1' })
  await until(() => a.sends.length === 1, 5000, 'T1 sent')
  return { a, c, s }
}

test('a send while the queue delivers its head waits behind the queue (R2-2)', async () => {
  const { a, c, s } = await working('antigravity')
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.send', { session: s.id, text: 'B' })
  a.end()
  await c.call('session.send', { session: s.id, text: 'C' }) // the head on its way, or delivered: either way queued
  await until(() => a.sends.length === 2, 5000, 'A delivered')
  expect(a.sends).toEqual(['T1', 'A'])
  expect(await texts(c, s.id)).toEqual(['B', 'C'])
  for (const n of [3, 4]) (a.end(), await until(() => a.sends.length === n, 5000, `send ${n}`))
  a.end()
  await waitStatus(c, s.id, 'idle')
  expect(a.sends).toEqual(['T1', 'A', 'B', 'C'])
  expect(await users(c, s.id)).toEqual(['T1', 'A', 'B', 'C'])
})

test("the agent's events before its send settles land in the queued message's turn (R2-3)", async () => {
  const { a, c, s } = await working()
  let first = true
  a.scripts.set('A', (emit) => {
    emit({ type: 'assistant_text', text: 'on A' })
    if (first) emit({ type: 'usage_limit', message: 'Limit reached', resetAt: Date.now() + 60_000, retry: true })
    first = false
    emit({ type: 'turn_complete' })
  })
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.send', { session: s.id, text: 'B' })
  a.end()
  const limited = await until(
    async () => ((x) => (x.limit && x.status === 'idle' ? x : null))(await rowOf(c, s.id)),
    5000,
    'the limit',
  )
  const es = await events(c, s.id)
  const user = es.findLast((e) => e.type === 'user')!,
    said = es.findLast((e) => e.type === 'assistant_text')!,
    start = es.findLast((e) => e.type === 'turn_start')!
  expect(user.type === 'user' && user.text).toBe('A')
  expect(said.seq).toBeGreaterThan(start.seq)
  expect(start.seq).toBeGreaterThan(user.seq)
  expect(es.findLast((e) => e.type === 'turn_end')!.seq).toBeGreaterThan(said.seq)
  expect(limited.queue?.map((x) => x.text)).toEqual(['B']) // the limit holds it
  expect(a.sends).toEqual(['T1', 'A'])
  // The resume sends A again (its retrySeq), then the limit's end lets B go.
  await c.call('session.resumeLimit', { session: s.id, seq: limited.limit!.seq })
  await until(() => a.sends.length === 4, 5000, 'B after the limit')
  expect(a.sends).toEqual(['T1', 'A', 'A', 'B'])
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test('a turn that ends with a mid-turn steer lets the rest of the queue go (R2-4)', async () => {
  const { a, c, s } = await working()
  a.scripts.set('A', (emit) => emit({ type: 'turn_complete' }))
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.send', { session: s.id, text: 'B' })
  const [qa] = (await rowOf(c, s.id)).queue!
  await c.call('session.queue', { session: s.id, id: qa!.id, action: 'steer' })
  await until(() => a.sends.length === 3, 5000, 'B after the steered turn')
  expect(a.sends).toEqual(['T1', 'A', 'B'])
  a.end()
  await waitStatus(c, s.id, 'idle')
  expect(await users(c, s.id)).toEqual(['T1', 'A', 'B'])
})

test('Send now works while an earlier steer waits for the running tool; steer on steers each send', async () => {
  const { a, c, s } = await working()
  a.held.add('A')
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.send', { session: s.id, text: 'B' })
  const [qa, qb] = (await rowOf(c, s.id)).queue!
  await c.call('session.queue', { session: s.id, id: qa!.id, action: 'steer' })
  await c.call('session.queue', { session: s.id, id: qb!.id, action: 'steer' })
  await until(() => a.sends.length === 3, 5000, 'B steered')
  await c.call('settings.dock', { dock: { steer: true } })
  await c.call('session.send', { session: s.id, text: 'C' })
  await until(() => a.sends.length === 4, 5000, 'C steered')
  expect(await texts(c, s.id)).toBeUndefined()
  expect((await rowOf(c, s.id)).status).toBe('working') // the same turn
  a.end()
  await waitStatus(c, s.id, 'idle')
  expect(await users(c, s.id)).toEqual(['T1', 'A', 'B', 'C'])
})

test("a turn's end before the agent takes a steer drains nothing till it does (codex's turn/steer)", async () => {
  const { a, c, s } = await working()
  a.held.add('A')
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.send', { session: s.id, text: 'B' })
  const [qa] = (await rowOf(c, s.id)).queue!
  await c.call('session.queue', { session: s.id, id: qa!.id, action: 'steer' })
  await until(() => a.sends.length === 2, 5000, 'A sent')
  a.finish()
  await waitStatus(c, s.id, 'idle')
  await Bun.sleep(100)
  expect(a.sends).toEqual(['T1', 'A'])
  expect(await texts(c, s.id)).toEqual(['B'])
  a.take()
  await until(() => a.sends.length === 3, 5000, 'B after A was taken')
  a.end()
  await waitStatus(c, s.id, 'idle')
  expect(await users(c, s.id)).toEqual(['T1', 'A', 'B'])
})

test('steer on: a send behind a steer before its commit goes into the turn too, in order', async () => {
  const { a, c, s } = await working()
  await c.call('settings.dock', { dock: { steer: true } })
  await Promise.all(['A', 'B'].map((text) => c.call('session.send', { session: s.id, text })))
  await until(() => a.sends.length === 3, 5000, 'A and B steered')
  expect(a.sends).toEqual(['T1', 'A', 'B'])
  expect(await texts(c, s.id)).toBeUndefined()
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test("a stop before a steer's commit drops what rode it: a later steer's commit sends no row that waits", async () => {
  const { a, c, s } = await working()
  await c.call('settings.dock', { dock: { steer: true } })
  // A on its way, B behind it, a stop before A's commit
  await Promise.all([
    c.call('session.send', { session: s.id, text: 'A' }),
    c.call('session.send', { session: s.id, text: 'B' }),
    c.call('session.interrupt', { session: s.id }),
  ])
  await waitStatus(c, s.id, 'idle')
  expect(a.sends).toEqual(['T1'])
  for (const q of (await rowOf(c, s.id)).queue!)
    await c.call('session.queue', { session: s.id, id: q.id, action: 'delete' })
  // a new turn; E and C queued with steer off (C waits for the turn's end), then Send now on E with steer on
  await c.call('session.send', { session: s.id, text: 'T2' })
  await until(() => a.sends.length === 2, 5000, 'T2')
  await c.call('settings.dock', { dock: { steer: false } })
  await c.call('session.send', { session: s.id, text: 'E' })
  await c.call('session.send', { session: s.id, text: 'C' })
  await c.call('settings.dock', { dock: { steer: true } })
  const [qe] = (await rowOf(c, s.id)).queue!
  await c.call('session.queue', { session: s.id, id: qe!.id, action: 'steer' })
  await until(() => a.sends.length >= 3, 5000, 'E steered')
  await Bun.sleep(100)
  expect(a.sends).toEqual(['T1', 'T2', 'E'])
  expect(await texts(c, s.id)).toEqual(['C'])
  a.end()
  await until(() => a.sends.length === 4, 5000, 'C after the turn')
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test("steer on: the human's send mid-turn goes into the running turn, no queue row", async () => {
  const { a, c, s } = await working()
  await c.call('settings.dock', { dock: { steer: true } })
  await c.call('session.send', { session: s.id, text: 'A' })
  await until(() => a.sends.length === 2, 5000, 'A steered')
  expect((await rowOf(c, s.id)).status).toBe('working') // the same turn
  expect(await texts(c, s.id)).toBeUndefined()
  a.end()
  await waitStatus(c, s.id, 'idle')
  expect(await users(c, s.id)).toEqual(['T1', 'A'])
})

test('a delivery that fails before its commit keeps the row and pauses; a retry of its rid runs again (R2-5)', async () => {
  const { a, c, s } = await working()
  await c.call('session.send', { session: s.id, text: 'A', images: [{ mime: 'image/png', data: PNG }] })
  const dir = join(home, 'images', s.id)
  const [file] = readdirSync(dir)
  renameSync(join(dir, file!), join(dir, 'away'))
  a.end()
  const paused = await until(async () => ((x) => (x.queuePaused ? x : null))(await rowOf(c, s.id)), 5000, 'paused')
  expect(paused.queue?.map((x) => x.text)).toEqual(['A'])
  expect(await users(c, s.id)).toEqual(['T1'])
  expect((await events(c, s.id)).some((e) => e.type === 'notice' && e.text.includes('queued message waits'))).toBe(true)
  const steer = { session: s.id, id: paused.queue![0]!.id, action: 'steer', rid: 'r-steer' }
  await expect(c.call('session.queue', steer)).rejects.toThrow('no image')
  renameSync(join(dir, 'away'), join(dir, file!))
  await c.call('session.queue', steer)
  await until(() => a.sends.length === 2, 5000, 'A on the retry')
  expect(await users(c, s.id)).toEqual(['T1', 'A'])
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test('a queued message the agent fails after its handover pauses the rest of the queue (R3-1)', async () => {
  const { a, c, s } = await working()
  a.scripts.set('A', (emit) => {
    emit({ type: 'error', message: 'agent failed' })
    emit({ type: 'turn_complete' })
    throw new Error('agent failed')
  })
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.send', { session: s.id, text: 'B' })
  a.end()
  const paused = await until(async () => ((x) => (x.queuePaused ? x : null))(await rowOf(c, s.id)), 5000, 'paused')
  expect(paused.queue?.map((x) => x.text)).toEqual(['B'])
  expect(a.sends).toEqual(['T1', 'A'])
  expect(await users(c, s.id)).toEqual(['T1', 'A'])
})

test('a turn that ends on an error pauses the queue; one the agent got past does not (R4-1)', async () => {
  const { a, c, s } = await working()
  a.scripts.set('A', (emit) => {
    emit({ type: 'error', message: 'a tool failed' })
    emit({ type: 'assistant_text', text: 'went on' })
    emit({ type: 'turn_complete' })
  })
  a.scripts.set('B', (emit) => {
    emit({ type: 'error', message: 'agent failed' })
    emit({ type: 'turn_complete' })
  })
  for (const text of ['A', 'B', 'C']) await c.call('session.send', { session: s.id, text })
  a.end()
  const paused = await until(async () => ((x) => (x.queuePaused ? x : null))(await rowOf(c, s.id)), 5000, 'paused')
  expect(a.sends).toEqual(['T1', 'A', 'B'])
  expect(paused.queue?.map((x) => x.text)).toEqual(['C'])
})

// Catches: the next message sent after an edit without approval, when its error comes as the turn ends or text follows it.
for (const last of ['after the turn', 'before more text'])
  test(`an error that holds pauses the queue at once: ${last}`, async () => {
    const { a, c, s } = await working()
    const hold = { type: 'error', message: 'edited', hold: true } as const
    a.scripts.set('A', (emit) => {
      if (last === 'after the turn') (emit({ type: 'turn_complete' }), emit(hold))
      else (emit(hold), emit({ type: 'assistant_text', text: 'went on' }), emit({ type: 'turn_complete' }))
    })
    for (const text of ['A', 'B']) await c.call('session.send', { session: s.id, text })
    a.end()
    const paused = await until(async () => ((x) => (x.queuePaused ? x : null))(await rowOf(c, s.id)), 5000, 'paused')
    await waitStatus(c, s.id, 'idle')
    expect(a.sends).toEqual(['T1', 'A'])
    expect(paused.queue?.map((x) => x.text)).toEqual(['B'])
  })

test('Stop pauses the queue; the next message resumes it, behind the rest', async () => {
  const { a, c, s } = await working()
  await c.call('session.send', { session: s.id, text: 'A' })
  await c.call('session.interrupt', { session: s.id })
  await waitStatus(c, s.id, 'idle')
  const r = await rowOf(c, s.id)
  expect(r.queuePaused).toBe(true)
  expect(a.sends).toEqual(['T1'])
  await c.call('session.send', { session: s.id, text: 'B' })
  await until(() => a.sends.length === 2, 5000, 'A on the resume')
  expect(a.sends).toEqual(['T1', 'A'])
  expect(await texts(c, s.id)).toEqual(['B'])
  a.end()
  await until(() => a.sends.length === 3, 5000, 'B')
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test('antigravity takes a steer only between turns', async () => {
  const { a, c, s } = await working('antigravity')
  await c.call('session.send', { session: s.id, text: 'A' })
  const [qa] = (await rowOf(c, s.id)).queue!
  await expect(c.call('session.queue', { session: s.id, id: qa!.id, action: 'steer' })).rejects.toMatchObject({
    kind: 'busy',
  })
  await c.call('session.interrupt', { session: s.id })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.queue', { session: s.id, id: qa!.id, action: 'steer' })
  await until(() => a.sends.length === 2, 5000, 'A')
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test('Edit takes a queued message back with its image and file, read again from the host', async () => {
  const { a, c, s } = await working()
  const doc = Buffer.from('notes').toBase64()
  await c.call('session.send', {
    session: s.id,
    text: 'see [Image #1] and [File #2]',
    images: [{ mime: 'image/png', data: PNG, name: 'shot.png', n: 1 }],
    files: [{ name: 'notes.txt', data: doc, n: 2 }],
  })
  const [q] = (await rowOf(c, s.id)).queue!
  const r = await c.call<{ text: string }>('session.queue', { session: s.id, id: q!.id, action: 'edit' })
  const call = ((_h: string, m: string, p: unknown) => c.call(m, p)) as Client['call']
  const b = takenBack(r)
  expect(b.text([3, 4])).toBe('see [Image #3] and [File #4]')
  const got: unknown[] = []
  expect(await readBack(call, 'local', s.id, b.refs, (i, x) => (got[i] = x))).toBe(0)
  expect(got).toEqual([
    { mime: 'image/png', data: PNG, bytes: expect.any(Number), name: 'shot.png' },
    { name: 'notes.txt', data: doc, bytes: 5 },
  ])
  a.end()
  await waitStatus(c, s.id, 'idle')
})

test('a full queue refuses before it writes a file; delete, rewind and archive drop the rows and their files', async () => {
  const { a, c, s } = await working()
  for (let i = 0; i < MAX_QUEUED; i++) await c.call('session.send', { session: s.id, text: `m${i}` })
  await expect(
    c.call('session.send', { session: s.id, text: 'full', images: [{ mime: 'image/png', data: PNG }] }),
  ).rejects.toMatchObject({ kind: 'busy' })
  const dir = join(home, 'images', s.id)
  expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
  for (const q of (await rowOf(c, s.id)).queue!)
    await c.call('session.queue', { session: s.id, id: q.id, action: 'delete' })

  await c.call('session.send', { session: s.id, text: 'pic', images: [{ mime: 'image/png', data: PNG }] })
  expect(readdirSync(dir)).toHaveLength(1)
  await c.call('session.queue', { session: s.id, id: (await rowOf(c, s.id)).queue![0]!.id, action: 'delete' })
  expect(readdirSync(dir)).toEqual([])

  await c.call('session.send', { session: s.id, text: 'gone by rewind' })
  await c.call('session.interrupt', { session: s.id })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.rewind', { session: s.id, seq: (await events(c, s.id))[0]!.seq })
  expect((await rowOf(c, s.id)).queue).toBeUndefined()

  await c.call('session.send', { session: s.id, text: 'T2' })
  await until(() => a.sends.length === 2, 5000, 'T2')
  await c.call('session.send', { session: s.id, text: 'pic', images: [{ mime: 'image/png', data: PNG }] })
  await c.call('session.archive', { session: s.id })
  expect(readdirSync(dir)).toEqual([])
  await c.call('session.restore', { session: s.id })
  expect((await rowOf(c, s.id)).queue).toBeUndefined()
  expect(a.sends).toHaveLength(2)
})

test('delete and edit answer a retry of their rid as they did, across a restart; the queue opens paused (R2-1)', async () => {
  const home = await temp()
  const a = rig()
  const s1 = await start(home, a.factory)
  const c1 = await client(s1.path)
  await c1.call('settings.dock', { dock: { steer: false } })
  const s = await chat(c1, await repo(), 'folder')
  await c1.call('session.send', { session: s.id, text: 'T1' })
  await until(() => a.sends.length === 1, 5000, 'T1')
  for (const text of ['A', 'B', 'C']) await c1.call('session.send', { session: s.id, text })
  const [qa, qb] = (await rowOf(c1, s.id)).queue!
  const edit = { session: s.id, id: qa!.id, action: 'edit', rid: 'r-edit' },
    del = { session: s.id, id: qb!.id, action: 'delete', rid: 'r-del' }
  expect(await c1.call('session.queue', edit)).toEqual({ text: 'A' })
  expect(await c1.call('session.queue', del)).toEqual({})
  expect(await c1.call('session.queue', edit)).toEqual({ text: 'A' })
  c1.close()
  await s1.stop()

  const b = rig()
  const s2 = await start(home, b.factory)
  const c2 = await client(s2.path)
  expect(await c2.call('session.queue', edit)).toEqual({ text: 'A' })
  expect(await c2.call('session.queue', del)).toEqual({})
  const r = await rowOf(c2, s.id)
  expect(r.status).toBe('idle')
  expect(r.queuePaused).toBe(true)
  expect(r.queue?.map((x) => x.text)).toEqual(['C'])
  expect(b.sends).toEqual([])
  await c2.call('session.queue', { session: s.id, id: r.queue![0]!.id, action: 'steer' })
  await until(() => b.sends.length === 1, 5000, 'C')
  expect(b.sends[0]).toEndWith('C')
  b.end()
  await waitStatus(c2, s.id, 'idle')
  c2.close()
  await s2.stop()
})
