import { afterEach, expect, test } from 'bun:test'

import { fakeForks, fakeSends } from '../adapters/fake.ts'
import type { Session, SessionEvent } from '../protocol.ts'
import { FORKED_EARLIER } from './handoff.ts'
import { chat, cleanup, client, manual, repo, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

type User = Extract<SessionEvent, { type: 'user' }>

test("a fork's first send, its agent the source's, goes on in a fork of that agent's session at a turn's end; a cut mid-turn, another agent or a failed fork take the transcript", async () => {
  const server = await start(await temp())
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const listed = async (id: string) => (await c.call<Session[]>('session.list')).find((x) => x.id === id)!
  const src = await listed(s.id)
  const evs = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(evs.findLast((e) => e.type === 'turn_end')).toMatchObject({
    native: { resume: src.agentSessionId!, at: 't1' },
  })
  const first = async (seq: number, agent?: string) => {
    let f = await c.call<Session>('session.fork', { session: s.id, seq })
    if (agent) f = await c.call<Session>('session.configure', { session: f.id, agent })
    await c.call('session.events', { session: f.id, since: 0 })
    await c.call('session.send', { session: f.id, text: 'two' })
    await waitStatus(c, f.id, 'idle')
    const fe = await c.call<SessionEvent[]>('session.events', { session: f.id, since: 0 })
    return { f: await listed(f.id), u: fe.findLast((e): e is User => e.type === 'user')! }
  }
  fakeForks.calls.length = 0

  const same = await first(src.lastSeq)
  expect(fakeForks.calls).toEqual([{ resume: src.agentSessionId!, at: 't1', cwd: same.f.workspace.dir }])
  expect(same.u.context).toBeUndefined() // the source's last turn: no note
  expect(same.u.native).toBe('claude')
  expect(same.f.agentSessionId).toStartWith('fake-fork-t1-')
  expect(fakeSends.at(-1)!.text).toBe('two') // the human's text alone

  const mid = await first(evs.find((e) => e.type === 'tool_call')!.seq) // the turn's end is after the cut
  expect(mid.u.context).toStartWith('You continue a chat that claude')
  expect(mid.u.native).toBeUndefined()

  const other = await first(src.lastSeq, 'codex')
  expect(other.u.context).toStartWith('You continue a chat that claude')
  expect(other.u.native).toBeUndefined()
  expect(fakeForks.calls).toHaveLength(1)

  fakeForks.fail = true
  try {
    const failed = await first(src.lastSeq)
    expect(fakeForks.calls).toHaveLength(2)
    expect(failed.u.context).toStartWith('You continue a chat that claude')
    expect(failed.u.native).toBeUndefined()
    expect(failed.f.agentSessionId).not.toStartWith('fake-fork-')
  } finally {
    fakeForks.fail = false
  }

  // a cut before the source's last turn end: native, with the note that files moved on since
  await c.call('session.send', { session: s.id, text: 'three' })
  await waitStatus(c, s.id, 'idle')
  const earlier = await first(src.lastSeq)
  expect(earlier.u.native).toBe('claude')
  expect(earlier.u.context).toBe(FORKED_EARLIER)
  expect(earlier.u.context).toContain('files were NOT reverted')
  expect(fakeSends.at(-1)!.text).toBe(`${FORKED_EARLIER}\n\ntwo`)
  c.close()
})

test('a native fork is decided once: a slash command first forks, the next message, after a restart too, does not', async () => {
  const home = await temp()
  let server = await start(home)
  let c = await client(server.path)
  const s = await chat(c, await repo(), 'worktree')
  await c.call('session.events', { session: s.id, since: 0 })
  await c.call('session.send', { session: s.id, text: 'one' })
  await waitStatus(c, s.id, 'idle')
  const at = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.lastSeq
  const f = await c.call<Session>('session.fork', { session: s.id, seq: at })
  await c.call('session.events', { session: f.id, since: 0 })
  fakeForks.calls.length = 0
  await c.call('session.send', { session: f.id, text: '/fake' })
  await waitStatus(c, f.id, 'idle')
  const forked = (await c.call<Session[]>('session.list')).find((x) => x.id === f.id)!.agentSessionId
  expect(forked).toStartWith('fake-fork-t1-')
  expect(fakeForks.calls).toHaveLength(1)

  c.close()
  await server.stop()
  server = await start(home)
  c = await client(server.path)
  await c.call('session.events', { session: f.id, since: 0 })
  await c.call('session.send', { session: f.id, text: 'then this' })
  await waitStatus(c, f.id, 'idle')
  const users = (await c.call<SessionEvent[]>('session.events', { session: f.id, since: 0 })).filter(
    (e): e is User => e.type === 'user',
  )
  expect(users.slice(-2).map((u) => [u.text, u.native, u.context])).toEqual([
    ['/fake', 'claude', undefined],
    ['then this', undefined, undefined],
  ])
  expect(fakeForks.calls).toHaveLength(1) // no second fork
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === f.id)!.agentSessionId).toBe(forked!) // it resumes
  c.close()
})

test("a fork's permission set after session.commands started its agent: that agent stops, the next start takes the new one", async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder', { permission: 'bypass' })
  await c.call('session.send', { session: s.id, text: 'go' })
  await until(() => m.seen.starts.length > 0, 5000, 'the agent')
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  const last = (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.lastSeq
  const f = await c.call<Session>('session.fork', { session: s.id, seq: last })
  await c.call('session.commands', { session: f.id })
  expect(m.seen.starts.at(-1)).toMatchObject({ permission: 'bypass' })
  const n = m.seen.starts.length
  await c.call('session.configure', { session: f.id, agent: 'claude', permission: 'ask' })
  await c.call('session.send', { session: f.id, text: 'go on' })
  await until(() => m.seen.starts.length > n, 5000, 'a new start')
  expect(m.seen.starts.at(-1)).toMatchObject({ permission: 'ask' })
  c.close()
})
