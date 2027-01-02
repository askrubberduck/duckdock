import { afterAll, beforeAll, afterEach, expect, mock, test } from 'bun:test'
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { fake } from '../../adapters/fake.ts'
import { chatMark } from '../../client/store.ts'
import { git } from '../../node/git.ts'
import { limits } from '../../node/limits.ts'
import type {
  AdapterEvent,
  AdapterFactory,
  AdapterStart,
  Result,
  Session,
  SessionEvent,
  WarmStart,
  Workspace,
} from '../../protocol.ts'
import { createBlobs, MAX_LIVE } from '../blob.ts'
import {
  chat,
  claudeTranscript,
  cleanup,
  client,
  M1,
  manual,
  repo,
  said,
  servers,
  start,
  temp,
  until,
  waitStatus,
  withClaudeDir,
  commit,
} from '../hostd-harness.ts'
import { diffLimits } from './diff.ts'
import { idleLimits } from './turns.ts'

afterEach(cleanup)
const { delayMs } = diffLimits
beforeAll(() => void (diffLimits.delayMs = 50))
afterAll(() => void (diffLimits.delayMs = delayMs))

const turnsOf = (es: SessionEvent[]) =>
  es.flatMap((e) =>
    e.type === 'turn_start' || e.type === 'turn_end'
      ? [`${e.type}:${e.turn}`]
      : e.type === 'assistant_text'
        ? [e.text]
        : [],
  )

test("turns the agent starts itself: hostd opens one, numbers it, ends it once; one begun while a turn's end is recorded waits for it; Session.suggestion outlives it and a restart", async () => {
  const m = manual()
  const home = await temp(),
    server = await start(home, m.factory)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'assistant_text', text: 'a' })
  m.emit({ type: 'turn_complete' })
  m.emit({ type: 'turn_started' }) // a send queued mid-turn, run unprompted
  m.emit({ type: 'assistant_text', text: 'b' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  m.emit({ type: 'suggestion', text: 'run the tests' })
  m.emit({ type: 'turn_started' }) // a task notification's turn, the chat idle
  expect((await c.call<Session[]>('session.list'))[0]!.status).toBe('working')
  m.emit({ type: 'turn_started' }) // one is open: nothing
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  expect(turnsOf(await c.call('session.events', { session: s.id, since: 0 })).join(' ')).toBe(
    'turn_start:1 a turn_end:1 turn_start:2 b turn_end:2 turn_start:3 turn_end:3',
  )
  const guess = async () => (await c.call<Session[]>('session.list'))[0]!.suggestion
  expect(await guess()).toBe('run the tests')
  c.close()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  c = await client((await start(home, m.factory)).path)
  expect(await guess()).toBe('run the tests')
  await c.call('session.send', { session: s.id, text: 'next' })
  expect(await guess()).toBeUndefined()
})

test('approving one of several pending approvals leaves the chat waiting for the others', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  await c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'approval_request', id: 'a1', tool: 'Bash', input: {} })
  m.emit({ type: 'approval_request', id: 'a2', tool: 'Bash', input: {} })
  await c.call('session.approve', { session: s.id, id: 'a1', decision: 'allow' })
  expect((await c.call<Session[]>('session.list'))[0]!.status).toBe('needs-approval')
  await c.call('session.approve', { session: s.id, id: 'a2', decision: 'deny' })
  expect((await c.call<Session[]>('session.list'))[0]!.status).toBe('working')
  expect(m.seen.approved).toEqual([
    ['a1', 'allow'],
    ['a2', 'deny'],
  ])
})

test('DD-247: an agent that exits on an open ask leaves no ask on the chat', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  const last = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
  await c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'approval_request', id: 'a1', tool: 'Bash', input: {} })
  await waitStatus(c, s.id, 'needs-approval')
  m.emit({ type: 'exit', message: 'gone' })
  await until(() => last()?.status === 'error' && !last().approval, 3000, 'a Session without the ask')
})

test('a failed turn end is logged, not kept: the next send still goes', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'one' })
  m.emit({ type: 'turn_complete', costUsd: 1n as unknown as number }) // the turn_end can't be stored
  await waitStatus(c, s.id, 'error') // not working forever
  await c.call('session.send', { session: s.id, text: 'two' })
  expect(m.seen.sends).toEqual(['one', 'two'])
})

test("a chat whose agent session can't be resumed forgets it: an error says so, the next send starts afresh", async () => {
  const home = await temp()
  const starts: AdapterStart[] = []
  let mode: 'throw' | 'exit' | 'ok' = 'ok'
  const f: AdapterFactory = async (o) => {
    starts.push(o)
    if (o.resume && mode === 'throw') throw Object.assign(new Error('no rollout found'), { resume: true })
    if (o.resume && mode === 'exit') {
      // Resumed lazily (claude): the process exits before saying anything.
      setTimeout(() => o.emit({ type: 'exit', message: 'No conversation found', resume: true }), 10)
      return { agentSessionId: o.resume, send() {}, interrupt: async () => {}, approve() {}, stop: async () => {} }
    }
    return fake(o)
  }
  for (const m of ['throw', 'exit'] as const) {
    let server = await start(home, f)
    let c = await client(server.path)
    const s = (await c.call<Session[]>('session.list'))[0] ?? (await chat(c, await temp(), 'folder'))
    await c.call('session.send', { session: s.id, text: 'one' })
    await waitStatus(c, s.id, 'idle')
    const id = (await c.call<Session[]>('session.list'))[0]!.agentSessionId!
    c.close()
    await server.stop()
    servers.splice(servers.indexOf(server), 1)
    mode = m
    server = await start(home, f)
    c = await client(server.path)
    const sent = c.call('session.send', { session: s.id, text: 'two' })
    if (m === 'throw') await expect(sent).rejects.toThrow('no rollout found')
    else await sent
    const after = await waitStatus(c, s.id, 'error')
    expect(after.agentSessionId).toBeNull()
    const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
    expect(es.findLast((e) => e.type === 'error')).toMatchObject({
      message: expect.stringContaining(`cannot resume agent session ${id}`),
    })
    mode = 'ok'
    await c.call('session.send', { session: s.id, text: 'three' })
    await waitStatus(c, s.id, 'idle')
    expect(starts.at(-1)!.resume).toBeUndefined()
    c.close()
    await server.stop()
    servers.splice(servers.indexOf(server), 1)
  }
})

// agy's sessions cannot be read (its importer has no session): its own resume failure says the session is gone.
test('an agent whose sessions cannot be read forgets the one its resume refused; the next send starts afresh', async () => {
  const home = await temp()
  const starts: AdapterStart[] = []
  let refuse = false
  const f: AdapterFactory = async (o) => {
    starts.push(o)
    if (o.resume && refuse) throw Object.assign(new Error('Failed to read session'), { resume: true })
    return fake(o)
  }
  let server = await start(home, f)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder', { agent: 'antigravity' })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const id = (await c.call<Session[]>('session.list'))[0]!.agentSessionId!
  c.close()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  refuse = true
  server = await start(home, f)
  c = await client(server.path)
  await expect(c.call('session.send', { session: s.id, text: 'two' })).rejects.toThrow('Failed to read session')
  expect((await waitStatus(c, s.id, 'error')).agentSessionId).toBeNull()
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.findLast((e) => e.type === 'error')).toMatchObject({
    message: expect.stringContaining(`cannot resume agent session ${id}`),
  })
  refuse = false
  await c.call('session.send', { session: s.id, text: 'three' })
  await waitStatus(c, s.id, 'idle')
  expect(starts.at(-1)!.resume).toBeUndefined()
})

test("a resumed agent starts with the chat's stored cost, so a running total does not count earlier turns again", async () => {
  const home = await temp()
  const m = manual()
  let server = await start(home, m.factory)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'one' })
  m.emit({ type: 'turn_complete', costUsd: 0.25 })
  await waitStatus(c, s.id, 'idle')
  expect(m.seen.starts[0]!.costUsd).toBeUndefined()
  c.close()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  server = await start(home, m.factory)
  c = await client(server.path)
  await c.call('session.send', { session: s.id, text: 'two' })
  expect(m.seen.starts[1]).toMatchObject({ resume: M1, costUsd: 0.25 })
})

test('session.events: limit takes the newest, before pages back without subscribing; bad values refused', async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'hi' })
  await waitStatus(c, s.id, 'idle')
  const seqs = async (p: object) =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0, ...p })).map((e) => e.seq)
  expect(await seqs({})).toEqual([1, 2, 3, 4, 5, 6])
  expect(await seqs({ limit: 2 })).toEqual([5, 6])
  expect(await seqs({ limit: 2, before: 5 })).toEqual([3, 4])
  expect(await seqs({ since: 1, before: 4 })).toEqual([2, 3])
  await expect(seqs({ limit: 0 })).rejects.toThrow('limit must be a positive integer')
  await expect(seqs({ before: 'x' })).rejects.toThrow('before must be a positive integer')
  const other = await client(server.path)
  await other.call('session.events', { session: s.id, since: 0, before: 3 })
  await c.call('session.send', { session: s.id, text: 'again' })
  await waitStatus(c, s.id, 'idle')
  expect(other.events(s.id)).toEqual([]) // paging back is no subscription
  expect(c.events(s.id).length).toBeGreaterThan(0)
})

test('an answer over the send cap is an error, not a cut connection; an endless request line is cut', async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'x'.repeat(6000) })
  await waitStatus(c, s.id, 'idle')
  const saved = { ...limits }
  try {
    limits.outBytes = 4096
    await expect(c.call('workspace.read', { id: s.workspace.id, path: 'fake.txt' })).rejects.toThrow(/answer too large/) // the fake's 6000 x
    // History comes as much as fits a quarter of the cap, its newest first: never too large, on the same connection.
    const evs = await c.call('session.events', { session: s.id, since: 0 })
    expect(evs.length).toBeGreaterThan(0)
    expect(evs.at(-1)!.type).toBe('turn_end')
    expect(JSON.stringify(evs).length).toBeLessThan(1024)
    limits.inBytes = 1000
    let closed = false
    let got = ''
    const raw = await Bun.connect({
      unix: server.path,
      socket: { data: (_, d) => void (got += d.toString()), close: () => void (closed = true) },
    })
    raw.write('x'.repeat(600))
    raw.write('x'.repeat(600))
    await until(() => closed)
    expect(JSON.parse(got)).toMatchObject({ id: 0, error: { message: 'request over 0 MB' } })
  } finally {
    Object.assign(limits, saved)
  }
})

test('an event too large even with its strings cut goes out bounded, its payload omitted, live and in history; none is dropped', async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.events', { session: s.id, since: 0 })
  const saved = { ...limits }
  try {
    limits.outBytes = 256 << 10
    await c.call('session.send', { session: s.id, text: '!wide' })
    await waitStatus(c, s.id, 'idle')
    const live = c.events(s.id),
      seqs = live.map((e) => e.seq)
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i))
    const wide = live.find((e) => e.type === 'tool_call' && e.id.endsWith('w'))!
    expect(wide).toMatchObject({ name: 'Bash', input: null, omitted: 'input (0.4 MB)' })
    expect(await c.call('session.events', { session: s.id, since: 0, before: wide.seq + 1, limit: 1 })).toEqual([wide])
  } finally {
    Object.assign(limits, saved)
  }
})

test('an approval whose scope is too large to show whole is denied with a reason, never shown cut', async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder', { permission: 'ask' })
  await c.call('session.events', { session: s.id, since: 0 })
  const saved = { ...limits }
  try {
    limits.outBytes = 256 << 10 // events up to 64 KB
    await c.call('session.send', { session: s.id, text: '!scope 100000' })
    await waitStatus(c, s.id, 'idle')
    const evs: SessionEvent[] = await c.call('session.events', { session: s.id, since: 0 })
    expect(evs.some((e) => e.type === 'approval_request')).toBe(false)
    expect(
      evs.some(
        (e) =>
          e.type === 'error'
          && /write asked for approval with a scope too large to show \(0\.1 MB\): denied/.test(e.message),
      ),
    ).toBe(true)
    expect(evs.some((e) => e.type === 'tool_result' && e.output === 'denied')).toBe(true)
  } finally {
    Object.assign(limits, saved)
  }
})

// An adapter whose every send runs turn(cwd, emit) as its turn.
const scripted =
  (
    turn: (cwd: string, emit: (e: AdapterEvent) => void, beforeTool: () => Promise<void>) => Promise<void> | void,
  ): AdapterFactory =>
  async ({ cwd, emit, beforeTool }) =>
    ({
      agentSessionId: 'scripted',
      send: () =>
        void Promise.resolve(turn(cwd, emit, beforeTool)).then(() => emit({ type: 'turn_complete', costUsd: 0.01 })),
      interrupt: async () => {},
      approve() {},
      stop: async () => {},
    }) as any

test('history that redaction makes larger still comes in a reply under the budget, newest first', async () => {
  const text = 'abcdefgh '.repeat(1200)
  const server = await start(
    await temp(),
    scripted((_, emit) => {
      for (let i = 0; i < 300; i++) emit({ type: 'assistant_text', text })
    }),
  )
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'go' })
  await waitStatus(c, s.id, 'idle')
  await c.call('secret.set', { name: 'A_RATHER_LONG_SECRET_NAME_FOR_THIS_TEST_X', value: 'abcdefgh' }) // 8 characters become 51
  const evs: SessionEvent[] = await c.call('session.events', { session: s.id, since: 0, limit: 300 })
  expect(Buffer.byteLength(JSON.stringify(evs))).toBeLessThanOrEqual(limits.outBytes / 4)
  expect(evs.at(-1)!.type).toBe('turn_end')
  expect(evs.map((e) => e.seq)).toEqual(evs.map((_, i) => evs[0]!.seq + i))
  expect((evs.findLast((e) => e.type === 'assistant_text') as { text: string }).text).toStartWith(
    '${secret:A_RATHER_LONG',
  )
})

test('an event too large keeps its type and ties, its heavy payload omitted: a turn still ends, a result still pairs with its call', async () => {
  const src = await repo()
  const patch = [
    { oldStart: 1, newStart: 1, lines: Array.from({ length: 2000 }, (_, i) => `+line ${i} ${'p'.repeat(40)}`) },
  ]
  const server = await start(
    await temp(),
    scripted(async (cwd, emit, beforeTool) => {
      await beforeTool() // the turn's start checkpoint
      for (let i = 0; i < 800; i++) writeFileSync(join(cwd, `${'d'.repeat(60)}-${i}.txt`), 'x\n') // a diffstat of 800 files
      emit({ type: 'tool_call', id: 't1', name: 'Edit', input: { file_path: 'a.txt' } })
      emit({ type: 'tool_result', id: 't1', output: 'ok', isError: false, diff: [{ path: 'a.txt', hunks: patch }] })
    }),
  )
  const c = await client(server.path)
  const s = await chat(c, src, 'worktree')
  const saved = { ...limits }
  try {
    limits.outBytes = 256 << 10 // events up to 64 KB
    await c.call('session.send', { session: s.id, text: 'go' })
    await waitStatus(c, s.id, 'idle')
    const evs: SessionEvent[] = []
    do
      evs.unshift(
        ...(await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0, before: evs[0]?.seq ?? 1e9 })),
      )
    while (evs[0]!.seq > 1)
    expect(evs.find((e) => e.type === 'tool_result')).toMatchObject({
      id: 't1',
      isError: false,
      omitted: expect.stringMatching(/^diff \(/),
    })
    const end = evs.find((e) => e.type === 'turn_end')!
    expect(end).toMatchObject({ turn: 1, costUsd: 0.01, omitted: expect.stringMatching(/^diffstat \(/) })
    expect('diffstat' in end).toBe(false)
    expect(evs.some((e) => e.type === 'error')).toBe(false)
  } finally {
    Object.assign(limits, saved)
  }
})

test("session.dump writes an event's omitted payload in full, redacted, to a file on the host", async () => {
  const SECRET = 'sk-dump-0123456789abcdef'
  const lines = Array.from({ length: 60_000 }, (_, i) => `+line ${i} ${'p'.repeat(90)}`)
  lines[30_000] = `+token ${SECRET}`
  const home = await temp()
  const server = await start(
    home,
    scripted((_, emit) => {
      emit({ type: 'tool_call', id: 't1', name: 'Edit', input: { file_path: 'a.txt' } })
      emit({
        type: 'tool_result',
        id: 't1',
        output: 'ok',
        isError: false,
        diff: [{ path: 'a.txt', hunks: [{ oldStart: 1, newStart: 1, lines }] }],
      }) // ~6 MB
    }),
  )
  const c = await client(server.path)
  await c.call('secret.set', { name: 'DUMP_KEY', value: SECRET })
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'go' })
  await waitStatus(c, s.id, 'idle')
  const evs: SessionEvent[] = [] // a page each: the stored event is over the reply's budget
  do
    evs.unshift(
      ...(await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0, before: evs[0]?.seq ?? 1e9 })),
    )
  while (evs[0]!.seq > 1)
  const r = evs.find((e) => e.type === 'tool_result')!
  expect(r).toMatchObject({ id: 't1', omitted: expect.stringMatching(/^diff \([56]\.\d MB\)$/) })
  const { path } = await c.call<{ path: string }>('session.dump', { session: s.id, seq: r.seq })
  expect(path.startsWith(join(home, 'tmp'))).toBe(true)
  const text = readFileSync(path, 'utf8')
  expect(text).toContain('line 59999 ')
  expect(text).toContain('+token ${secret:DUMP_KEY}')
  expect(text).not.toContain(SECRET)
  await expect(c.call('session.dump', { session: s.id, seq: 1e6 })).rejects.toThrow(/no event/)
})

test("methods are the handlers' own, not Object's", async () => {
  const c = await client((await start(await temp())).path)
  for (const m of ['constructor', '__proto__', 'toString', 'hasOwnProperty'])
    await expect(c.call(m)).rejects.toThrow(`unknown method ${m}`)
})

test('an idle agent is stopped after a while and resumed on the next send; one with a task running is kept', async () => {
  const saved = { ...idleLimits }
  Object.assign(idleLimits, { idleMs: 100, sweepMs: 20 })
  try {
    const starts: AdapterStart[] = []
    let stops = 0
    const f: AdapterFactory = async (o) => {
      starts.push(o)
      const a = await fake(o)
      return { ...a, stop: async () => (stops++, a.stop()) }
    }
    const c = await client((await start(await temp(), f)).path)
    const dir = await temp()
    const s = await chat(c, dir, 'folder')
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'idle')
    await until(() => stops === 1)
    await c.call('session.send', { session: s.id, text: `!bg ${join(dir, 'bg.out')}` })
    await waitStatus(c, s.id, 'idle')
    expect(starts.at(-1)!.resume).toBe((await c.call<Session[]>('session.list'))[0]!.agentSessionId!)
    await Bun.sleep(200) // past the idle stop (idleMs 100 and a sweep of 20 ms)
    expect(stops).toBe(1) // its background task still runs
  } finally {
    Object.assign(idleLimits, saved)
  }
})

test('the idle stop keeps an agent whose background work makes no task events, and sweeps it once that ends', async () => {
  const saved = { ...idleLimits }
  Object.assign(idleLimits, { idleMs: 100, sweepMs: 20 })
  try {
    let stops = 0
    const f: AdapterFactory = async (o) => {
      const a = await fake(o)
      return { ...a, stop: async () => (stops++, a.stop()) }
    }
    const c = await client((await start(await temp(), f)).path)
    const s = await chat(c, await temp(), 'folder')
    // Session.bg: the agent's own count goes out, so the client marks the chat bg with no task event
    const last = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
    await c.call('session.send', { session: s.id, text: '!live 1' })
    expect((await waitStatus(c, s.id, 'idle')).bg).toBe(1)
    await until(() => last()?.status === 'idle')
    expect(chatMark('local', last())).toBe('bg')
    await Bun.sleep(200) // past the idle stop
    expect(stops).toBe(0)
    await c.call('session.send', { session: s.id, text: '!live 0' })
    await waitStatus(c, s.id, 'idle')
    await until(() => stops === 1)
    expect(last().bg).toBeUndefined()
    expect(
      (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).some(
        (e) => e.type === 'agent_stopped',
      ),
    ).toBe(false) // nothing ended with it
  } finally {
    Object.assign(idleLimits, saved)
  }
})

test('keep warm: a waiting chat with it on renews its cache before it lapses, one with it off does not, a miss stops it', async () => {
  const saved = { ...idleLimits }
  Object.assign(idleLimits, { sweepMs: 20, warmLeadMs: 5 * 60_000 - 100 }) // a request ~100 ms after the last
  try {
    const warms: WarmStart[] = []
    let miss = false
    const f: AdapterFactory = Object.assign(async (o: AdapterStart) => fake(o), {
      warm: async (o: WarmStart) => (
        warms.push(o),
        {
          session: `warm-${warms.length}`,
          usage: [{ model: 'm', tokens: { in: 1, out: 1, cacheRead: miss ? 0 : 900, cacheWrite: miss ? 900 : 5 } }],
        }
      ),
    })
    const c = await client((await start(await temp(), f)).path)
    await c.call('settings.setHost', { patch: { agents: { claude: { keepWarm: true } } } })
    const on = await chat(c, await temp(), 'folder')
    const off = await chat(c, await temp(), 'folder')
    expect([on.keepWarm, off.keepWarm]).toEqual([true, true]) // the agent's setting, for each new chat
    expect((await c.call<Session>('session.configure', { session: off.id, keepWarm: false })).keepWarm).toBeUndefined()
    for (const s of [on, off]) {
      await c.call('session.send', { session: s.id, text: 'hi' })
      await waitStatus(c, s.id, 'idle')
    }
    await until(() => warms.length >= 2)
    const sid = (await c.call<Session[]>('session.list')).find((s) => s.id === on.id)!.agentSessionId
    expect(warms.every((w) => w.resume === sid)).toBe(true) // the off chat got none
    miss = true
    const n = warms.length
    await until(() => warms.length > n)
    await Bun.sleep(300) // past several sweeps and request times (20 ms, ~100 ms)
    expect(warms.length).toBe(n + 1)
  } finally {
    Object.assign(idleLimits, saved)
  }
})

// The chat shows the MCP servers its agent could not start or must sign in to, and only those, while the agent runs.
test("Session.mcp: the agent's troubled MCP servers, restarted by session.mcpRestart, gone with the agent", async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  const last = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
  await c.call('session.send', { session: s.id, text: '!mcp duckdock:ok notion:failed linear:auth gh:starting' })
  await until(() => last()?.mcp?.length === 2)
  expect(last().mcp).toEqual([
    { name: 'notion', state: 'failed', error: 'notion down' },
    { name: 'linear', state: 'auth' },
  ])
  await c.call('session.mcpRestart', { session: s.id, server: 'notion' })
  await until(() => last()?.mcp === undefined) // the agent's report replaces the list whole
  await c.call('session.send', { session: s.id, text: '!mcp linear:auth' })
  await until(() => last()?.mcp?.length === 1)
  await c.call('session.send', { session: s.id, text: '!exit' })
  await waitStatus(c, s.id, 'error')
  await until(() => last()?.mcp === undefined)
})

// A running turn shows the files it changed so far, and its diff opens before it ends.
test("Session.turnStat: the running turn's files after an edit or a shell call, its diff live, gone at the turn's end", async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await repo(), 'worktree')
  const last = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
  await c.call('session.send', { session: s.id, text: '!edit live line' })
  await until(() => last()?.turnStat?.stat.length === 1)
  expect(last().turnStat).toEqual({ turn: 1, stat: [{ path: 'fake.txt', added: 1, removed: 0 }] })
  expect((await c.call('workspace.diff', { id: s.workspace.id, sessionId: s.id, turn: 1 })).patch).toContain(
    '+live line',
  )
  await c.call('session.answer', { session: s.id, id: last().question!.id, answers: [['yes']] })
  await waitStatus(c, s.id, 'idle')
  expect(last().turnStat).toBeUndefined()
  expect((await c.call('workspace.diff', { id: s.workspace.id, sessionId: s.id, turn: 1 })).stat).toEqual([
    { path: 'fake.txt', added: 1, removed: 0 },
  ])
  // the next turn shows its own files, never the last one's
  const from = c.notes.length
  await c.call('session.send', { session: s.id, text: '!edit next line' })
  await until(() => last()?.turnStat?.turn === 2)
  expect(last().turnStat!.stat).toEqual([{ path: 'fake.txt', added: 1, removed: 0 }]) // against turn 2's start
  expect(c.notes.slice(from).some((n) => n.method === 'session' && n.params.turnStat?.turn === 1)).toBe(false)
  await c.call('session.answer', { session: s.id, id: last().question!.id, answers: [['yes']] })
  await waitStatus(c, s.id, 'idle')

  // a shell's writes show too: the git diff sees them, whatever wrote them
  await c.call('session.send', { session: s.id, text: '!sh shell line' })
  await until(() => last()?.turnStat?.turn === 3)
  expect(last().status).toBe('needs-approval')
  expect(last().turnStat!.stat).toEqual([{ path: 'fake.txt', added: 1, removed: 0 }])
})

// A turn's commits on the base branch are its own, not what a rebase brought in.
test('a turn that commits on the base branch keeps its files, running and ended', async () => {
  const c = await client((await start(await temp())).path)
  const dir = await repo()
  const m = await chat(c, dir, 'folder')
  await c.call('session.send', { session: m.id, text: '!edit on main' })
  const lastM = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === m.id)?.params as Session
  await until(() => lastM()?.turnStat?.stat.length === 1)
  await git(dir, ['add', '.'])
  await commit(dir, 'own')
  const own = [{ path: 'fake.txt', added: 1, removed: 0 }]
  const files = async () => (await c.call('workspace.diff', { id: m.workspace.id, sessionId: m.id, turn: 1 })).stat
  expect(await files()).toEqual(own)
  const events = () => c.call<SessionEvent[]>('session.events', { session: m.id, since: 0 })
  const q = (await events()).findLast((e) => e.type === 'question')!
  await c.call('session.answer', { session: m.id, id: q.id, answers: [['yes']] })
  await waitStatus(c, m.id, 'idle')
  expect(await files()).toEqual(own)
})

// Catches: a commit that loses its turn after an amend or a rebase, the human's own commit put into a turn, or a turn
// listed again for a fork.
test('workspace.log: a commit keeps the turn it was written in, rewritten too; the rest have none', async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await repo(), 'worktree')
  const dir = s.workspace.dir
  await git(dir, ['commit', '--allow-empty', '-m', 'mine', '--date', '2020-01-01T00:00:00Z'])
  const last = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
  await c.call('session.send', { session: s.id, text: '!edit live line' })
  await until(() => last()?.turnStat?.stat.length === 1)
  await git(dir, ['add', '.'])
  await commit(dir, 'turn work')
  const by = { session: s.id, turn: 1 }
  const log = () => c.call<Result<'workspace.log'>>('workspace.log', { id: s.workspace.id })
  expect((await log()).turns).toMatchObject([{ ...by, text: '!edit live line', added: 1, running: true }])
  await c.call('session.answer', { session: s.id, id: last().question!.id, answers: [['yes']] })
  await waitStatus(c, s.id, 'idle')
  await git(dir, ['commit', '--amend', '-m', 'turn work, amended'])
  const { commits, turns } = await log()
  expect(commits.map((x) => [x.subject, x.turn])).toEqual([
    ['turn work, amended', by],
    ['mine', undefined],
  ])
  expect(turns).toMatchObject([{ ...by, added: 1 }])
  expect(turns[0]!.running).toBeUndefined()
  // a fork's copies of the source's turns are not turns of its own
  const f = await c.call<Session>('session.fork', { session: s.id, seq: last().lastSeq })
  expect(f.workspace.id).toBe(s.workspace.id)
  expect((await log()).turns).toEqual(turns)
})

test('an agent stopped with background work says why in the chat', async () => {
  const c = await client((await start(await temp())).path)
  const dir = await repo()
  const s = await chat(c, dir, 'worktree')
  const stopped = async () =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 }))
      .filter((e) => e.type === 'agent_stopped')
      .map(({ reason, tasks }: any) => ({ reason, tasks }))
  await c.call('session.send', { session: s.id, text: `!bg ${join(dir, 'bg.out')}` })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.send', { session: s.id, text: '!exit' })
  await waitStatus(c, s.id, 'error')
  expect(await stopped()).toEqual([{ reason: 'exited', tasks: 1 }])
  await c.call('session.send', { session: s.id, text: '!live 2' })
  await waitStatus(c, s.id, 'idle')
  await expect(c.call('workspace.archive', { id: s.workspace.id })).rejects.toThrow(
    'workspace busy: 2 background task(s) running',
  )
  await c.call('workspace.archive', { id: s.workspace.id, force: true })
  expect(await stopped()).toEqual([
    { reason: 'exited', tasks: 1 },
    { reason: 'archived', tasks: 2 },
  ])
  c.close()
})

test('a stop that hangs on an agent ends after the deadline', async () => {
  const saved = { ...limits }
  limits.stopMs = 200
  try {
    const f: AdapterFactory = async (o) => ({ ...(await fake(o)), stop: () => new Promise<void>(() => {}) })
    const server = await start(await temp(), f)
    const c = await client(server.path)
    const s = await chat(c, await temp(), 'folder')
    await c.call('session.send', { session: s.id, text: 'hi' })
    await waitStatus(c, s.id, 'idle')
    const t = Date.now()
    await server.stop()
    expect(Date.now() - t).toBeLessThan(2000)
  } finally {
    Object.assign(limits, saved)
  }
})

test("an agent's child left running by a dead hostd is killed by the next start", async () => {
  const home = await temp()
  let child = 0
  const f: AdapterFactory = async (o) => {
    const p = Bun.spawn(['sleep', '30'], { detached: true })
    child = p.pid
    o.spawned!(p.pid) // never released: the hostd "dies" with it running
    return { ...(await fake(o)), stop: async () => {} }
  }
  let server = await start(home, f)
  const c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'hi' })
  await waitStatus(c, s.id, 'idle')
  c.close()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  expect(() => process.kill(child, 0)).not.toThrow()
  server = await start(home, f)
  await until(() => {
    try {
      process.kill(-child, 0)
      return false
    } catch {
      return true
    }
  })
})

test('blobs a dead move left behind expire after an hour, on the next create', async () => {
  const tmp = await temp()
  const b = createBlobs(tmp)
  const tokens = Array.from({ length: MAX_LIVE }, () => b.create())
  expect(() => b.create()).toThrow(new RegExp(`${MAX_LIVE} blobs pending`))
  const old = new Date(Date.now() - 2 * 3600_000)
  for (const t of tokens.slice(0, 2)) utimesSync(b.path(t), old, old)
  b.create()
  expect(existsSync(join(tmp, `blob-${tokens[0]}`))).toBe(false)
  expect(existsSync(b.path(tokens[2]!))).toBe(true)
})

test('a running background task or shell run makes a workspace busy; interrupt and force stop them', async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await repo(), 'worktree')
  const w = s.workspace
  await c.call('session.send', { session: s.id, text: `!bg ${join(w.dir, 'bg.out')}` })
  await waitStatus(c, s.id, 'idle')
  await expect(c.call('workspace.remove', { id: w.id })).rejects.toThrow(
    'workspace busy: 1 background task(s) running; pass force',
  )
  await expect(c.call('workspace.archive', { id: w.id })).rejects.toThrow('1 background task(s) running')
  // pull and abort: refused as busy, then with force past that check (the task runs on).
  await expect(c.call('workspace.git', { id: w.id, op: 'pull' })).rejects.toThrow('1 background task(s) running')
  await expect(c.call('workspace.git', { id: w.id, op: 'abort', force: true })).rejects.toThrow(
    'no merge or rebase under way',
  )
  // interrupt ends the chat's background tasks too (the human, 2026-12-09)
  await c.call('session.interrupt', { session: s.id })
  await until(async () => (await c.call<Session[]>('session.list'))[0]!.tasks?.[0]?.status === 'stopped')
  await c.call('session.shell', { session: s.id, command: 'sleep 30' })
  await expect(c.call('workspace.archive', { id: w.id })).rejects.toThrow(
    'workspace busy: 1 shell run(s) going; pass force',
  )
  await c.call('workspace.archive', { id: w.id, force: true })
  expect((await c.call<Workspace[]>('workspace.list', { project: w.projectId }))[0]!.archivedAt).toBeNumber()
  await until(
    async () =>
      (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).some((e) => e.type === 'shell_end'),
    3000,
    "the forced stop's shell_end",
  )
  await c.call('workspace.remove', { id: w.id }) // archived: nothing runs
  // Only a task: remove with force goes and stops it.
  const s2 = await chat(c, await repo(), 'worktree')
  await c.call('session.send', { session: s2.id, text: `!bg ${join(s2.workspace.dir, 'bg.out')}` })
  await waitStatus(c, s2.id, 'idle')
  await expect(c.call('workspace.remove', { id: s2.workspace.id })).rejects.toThrow('1 background task(s) running')
  await c.call('workspace.remove', { id: s2.workspace.id, force: true })
  expect(existsSync(s2.workspace.dir)).toBe(false)
}, 30_000)

test('a resumed agent that fails while its transcript is still there keeps its session id', async () => {
  const home = await temp()
  const userHome = await temp()
  const m = manual()
  let server = await start(home, m.factory)
  let c = await client(server.path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'one' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  c.close()
  await server.stop()
  servers.splice(servers.indexOf(server), 1)
  claudeTranscript(userHome, M1, '/x', [said('one')])
  await withClaudeDir(userHome, async () => {
    server = await start(home, m.factory)
    c = await client(server.path)
    await c.call('session.send', { session: s.id, text: 'two' })
    m.emit({ type: 'exit', message: 'claude: hook failed', resume: true }) // a broken hook, not a lost session
    const after = await waitStatus(c, s.id, 'error')
    expect(after.agentSessionId).toBe(M1)
    const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
    expect(es.findLast((e) => e.type === 'error')).toMatchObject({ message: 'claude: hook failed' })
  })
})

test("a turn begun behind the last one's end takes its own start checkpoint", async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const src = await repo()
  const s = await chat(c, src, 'worktree')
  await c.call('session.send', { session: s.id, text: 'one' })
  m.emit({ type: 'turn_complete' })
  m.emit({ type: 'turn_started' }) // queued behind turn 1's end
  await m.seen.starts[0]!.beforeTool() // its first tool
  expect(await git(src, ['for-each-ref', '--format=%(refname)', `refs/duckdock-checkpoints/${s.id}-2-start`])).toBe(
    `refs/duckdock-checkpoints/${s.id}-2-start\n`,
  )
})

test('a folder workspace with a working chat is busy too; a send over 1 MB is refused', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder')
  await expect(c.call('session.send', { session: s.id, text: 'x'.repeat((1 << 20) + 1) })).rejects.toThrow(
    'message too long',
  )
  await c.call('session.send', { session: s.id, text: 'hi' })
  await expect(c.call('workspace.remove', { id: s.workspace.id })).rejects.toThrow('workspace busy: 1 chat(s) working')
  await c.call('workspace.remove', { id: s.workspace.id, force: true })
})

test("the chat keeps its agent's session id: one changed mid-run (a /clear) is stored at its next event; a rewind's new agent stores its own, even the same", async () => {
  const ids = ['s1', 's2'] // the agent after the rewind says s2 again: it is stored all the same
  let id: string | null = null
  let emit: (e: AdapterEvent) => void = () => {}
  const f: AdapterFactory = async (o) => {
    emit = o.emit
    id = ids.shift() ?? null
    return {
      get agentSessionId() {
        return id
      },
      send() {},
      interrupt: async () => {},
      approve() {},
      stop: async () => {},
    }
  }
  const c = await client((await start(await temp(), f)).path)
  const s = await chat(c, await temp(), 'folder')
  const idOf = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.agentSessionId
  await c.call('session.send', { session: s.id, text: 'one' })
  await until(async () => (await idOf()) === 's1')
  emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  id = 's2'
  emit({ type: 'pending', id: 'p', name: 'x' })
  await until(async () => (await idOf()) === 's2')
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  await c.call('session.rewind', { session: s.id, seq: es.find((e) => e.type === 'user')!.seq })
  expect(await idOf()).toBeNull()
  await c.call('session.send', { session: s.id, text: 'two' })
  await until(async () => (await idOf()) === 's2')
})

// resumeFailed asks the agent whether the session is gone, then forgets it: an adapter started meanwhile keeps its own.
test("a resume failure answered after a rewind and a new agent's start leaves that agent's id", async () => {
  const real = await import('../../adapters/import.ts')
  let gone = () => {}
  const asked = new Promise<null>((r) => (gone = () => r(null)))
  void mock.module('../../adapters/import.ts', () => ({ ...real, agentSession: () => asked }))
  try {
    const home = await temp()
    let refuse = false
    const f: AdapterFactory = async (o) => {
      if (o.resume && refuse) throw Object.assign(new Error('no conversation found'), { resume: true })
      return fake(o)
    }
    let server = await start(home, f)
    let c = await client(server.path)
    const s = await chat(c, await temp(), 'folder')
    await c.call('session.send', { session: s.id, text: 'one' })
    await waitStatus(c, s.id, 'idle')
    c.close()
    await server.stop()
    servers.splice(servers.indexOf(server), 1)
    refuse = true
    server = await start(home, f)
    c = await client(server.path)
    const quiet = c.call('session.commands', { session: s.id }) // starts the agent: its resume fails, the ask waits
    const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
    await c.call('session.rewind', { session: s.id, seq: es.find((e) => e.type === 'user')!.seq })
    refuse = false
    await c.call('session.send', { session: s.id, text: 'two' })
    await waitStatus(c, s.id, 'idle')
    const id = (await c.call<Session[]>('session.list'))[0]!.agentSessionId
    expect(id).toStartWith('fake-')
    gone()
    await quiet
    expect((await c.call<Session[]>('session.list'))[0]!.agentSessionId).toBe(id)
  } finally {
    void mock.module('../../adapters/import.ts', () => real)
  }
})
