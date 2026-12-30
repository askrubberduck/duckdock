import { afterEach, expect, test } from 'bun:test'

import type { Session, SessionEvent } from '../../protocol.ts'
import { chat, cleanup, client, manual, repo, start, temp, until, waitStatus } from '../hostd-harness.ts'

afterEach(cleanup)

// A client reads the events of the chat it opens only: every other chat's unread, activity and waiting approval or
// question reach it on the chat's row, which goes to every connection.
test("a connection that never read a chat's events gets its replySeq, activeAt and open approval and question on its rows", async () => {
  const server = await start(await temp())
  const a = await client(server.path),
    b = await client(server.path) // never calls session.events
  const s = await chat(a, await repo(), 'folder', { permission: 'ask' })
  const row = () => b.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
  const log = () => a.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const last = (evs: SessionEvent[], types: string[]) => evs.findLast((e) => types.includes(e.type))!

  await a.call('session.send', { session: s.id, text: 'hi' })
  await waitStatus(a, s.id, 'needs-approval')
  await until(() => row()?.approval)
  let evs = await log()
  const ask = last(evs, ['approval_request'])
  expect(row()).toMatchObject({
    status: 'needs-approval',
    replySeq: ask.seq,
    activeAt: last(evs, ['user']).ts,
    said: 'echo: hi',
    approval: { id: ask.type === 'approval_request' && ask.id, tool: 'write', input: { file: 'fake.txt', text: 'hi' } },
  })
  expect(row().question).toBeUndefined()

  await a.call('session.approve', { session: s.id, id: row().approval!.id, decision: 'allow' })
  await waitStatus(a, s.id, 'idle')
  await until(() => row()?.status === 'idle')
  evs = await log()
  const end = last(evs, ['turn_end'])
  expect(row()).toMatchObject({ replySeq: end.seq, activeAt: end.ts })
  expect(row().approval).toBeUndefined()

  await a.call('session.send', { session: s.id, text: '?pick' })
  await until(() => row()?.question)
  expect(row().question!.questions[0]!.text).toBe('Which color?')
  expect(row().replySeq).toBe(row().question!.seq)
  await a.call('session.answer', { session: s.id, id: row().question!.id, answers: null })
  await until(() => row()?.status === 'idle')
  expect(row().question).toBeUndefined()
  expect(row().said).toBe('declined')

  expect(b.events(s.id)).toEqual([]) // its rows only
})

test("a sub-agent's text (parent) is not the chat's reply: said and replySeq stay the chat's own", async () => {
  const m = manual(),
    c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder')
  const row = () => c.notes.findLast((n) => n.method === 'session' && n.params.id === s.id)?.params as Session
  await c.call('session.send', { session: s.id, text: 'go' })
  m.emit({ type: 'assistant_text', text: 'main says' })
  m.emit({ type: 'tool_call', id: 'call_s', name: 'Agent', input: {} })
  m.emit({ type: 'assistant_text', text: 'sub says', parent: 'call_s' })
  const own = (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).findLast(
    (e) => e.type === 'assistant_text' && !e.parent,
  )!
  await until(() => row()?.said === 'main says' && row()?.replySeq === own.seq)
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  expect(row().said).toBe('main says')
})
