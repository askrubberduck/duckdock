// The factory talks through the board (stage 3): its message to a line chat is a factory post tagging the chat and the
// item's ticket, delivered at once; a line chat's factory_* call is its post; a builder reads the board, a role does not.
import { afterEach, expect, test } from 'bun:test'

import type { Post } from '../protocol.ts'
import { cleanup, line, until } from './hostd-harness.ts'

afterEach(cleanup)

const ARCHITECT = { architect: { agent: 'claude', brief: 'You own the module boundaries.' } }

test("the builder's task is a factory post tagging its chat and ticket, woke it; its factory_ask is its own post", async () => {
  const l = await line('held')
  await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles: ARCHITECT } })
  await l.enqueue('ENG-1', 'x', { title: 'split the router' })
  await l.reach('ENG-1', 'working')
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  const builder = (await l.item('ENG-1')).session!
  const posts = () => l.c.call<Post[]>('board.list', { project: l.p.id })
  const task = await until(async () => (await posts()).find((p) => p.author.kind === 'factory') ?? null, 10_000, 'task')
  expect(task.tags).toEqual([
    { kind: 'chat', ref: builder },
    { kind: 'ticket', ref: 'ENG-1' },
  ])
  expect(task.woke).toEqual([builder])
  expect(task.text).toBe(l.a.sends[0]!) // the text the builder got, as the factory wrote it
  expect(task.note).toBe('task')
  // the builder reads the board and posts; its factory_ask is on the board as its post
  expect(await l.c.call('board.read', { token })).toEqual([task])
  await l.c.call('factory.ask', { token, to: 'architect', question: 'Is the router split right?' })
  const ask = (await posts()).find((p) => p.author.kind === 'chat' && p.text.startsWith('factory.ask'))!
  expect(ask.text).toBe('factory.ask\nto: architect\nquestion: Is the router split right?')
  expect(ask.tags).toEqual([{ kind: 'ticket', ref: 'ENG-1' }])
  // the call itself, for a client to draw: no token, no rid
  expect(ask.call).toEqual({ method: 'factory.ask', args: { to: 'architect', question: 'Is the router split right?' } })
  expect(ask.woke).toEqual([])
  // the role's chat got the question as a factory post; it posts, but reads no board
  const role = await until(() => (l.a.roles[0]?.sends.length ? l.a.roles[0] : null), 10_000, "the role's chat")
  expect((await posts()).find((p) => p.text === role.sends[0])?.note).toBe('ask')
  await expect(l.c.call('board.read', { token: role.token })).rejects.toThrow(
    "a reviewer's or role's chat reads no board",
  )
  // a line chat posts, tagging no chat: the line alone wakes its chats, and they wake none of the human's
  const mine = await l.c.call<Post>('board.post', { token: role.token, text: `looking @${builder} @human` })
  expect([mine.author.kind, mine.tags]).toEqual(['chat', [{ kind: 'human' }]])
}, 40_000)
