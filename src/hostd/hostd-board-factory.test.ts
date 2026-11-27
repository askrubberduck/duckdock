// The factory talks through the board (stage 3): its message to a line chat is a factory post tagging the chat and the
// item's ticket, delivered at once; a line chat's factory_* call is its post; a builder reads the board, a role only
// once it answered.
import { afterEach, expect, test } from 'bun:test'

import type { BoardChat, Post, Session, Workspace } from '../protocol.ts'
import { createBoardStore } from './board-store.ts'
import { openDb } from './db.ts'
import { aTick, cleanup, ids, line, seats, until, waitStatus } from './hostd-harness.ts'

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
  // the builder came: a quiet line for the human's feed (a factory chat too, the human's decision 2026-11-24)
  expect(
    (await posts()).some((p) => p.note === 'hatch' && p.tags.some((x) => x.kind === 'chat' && x.ref === builder)),
  ).toBe(true)
  expect(task.text).toBe(l.a.sends[0]!) // the text the builder got, as the factory wrote it
  expect(task.note).toBe('task')
  // the builder reads the board and posts; its factory_ask is on the board as its post
  expect((await l.c.call<{ posts: Post[] }>('board.read', { token })).posts).toEqual([task])
  await l.c.call('factory.ask', { token, to: 'architect', question: 'Is the router split right?' })
  const ask = (await posts()).find((p) => p.author.kind === 'chat' && p.text.startsWith('factory.ask'))!
  expect(ask.text).toBe('factory.ask\nto: architect\nquestion: Is the router split right?')
  expect(ask.tags).toEqual([{ kind: 'ticket', ref: 'ENG-1' }])
  // the call itself, for a client to draw: no token, no rid
  expect(ask.call).toEqual({ method: 'factory.ask', args: { to: 'architect', question: 'Is the router split right?' } })
  expect(ask.woke).toEqual([])
  // the builder keeps hostd's title past its first turn, and its posts carry it
  l.a.emits[0]!({ type: 'turn_complete' })
  await waitStatus(l.c, builder, 'idle')
  const mine0 = await l.c.call<Post>('board.post', { token, text: 'split done' })
  expect(mine0.author).toMatchObject({ title: 'ENG-1 split the router' })
  expect(mine0.tags).toEqual([{ kind: 'ticket', ref: 'ENG-1' }])
  // the role's chat got the question as a factory post; till it answers, it reads no board (its look its own)
  const role = await until(() => (l.a.roles[0]?.sends.length ? l.a.roles[0] : null), 10_000, "the role's chat")
  expect((await posts()).find((p) => p.text === role.sends[0])?.note).toBe('ask')
  await expect(l.c.call('board.read', { token: role.token })).rejects.toThrow('only after its verdict or answer')
  // a role's chat is named by its item and role; the agent's own name for it (its brief's first line) is not taken
  role.emits.at(-1)!({ type: 'title', title: 'duckdock factory: answer the question' })
  const roleChat = (await l.c.call<{ chats: BoardChat[] }>('board.read', { token })).chats.find(
    (x) => x.kind === 'role',
  )
  expect(roleChat?.title).toBe('ENG-1 architect')
  // a judge is called into no channel: it judges on its own (DD-224)
  const no = await l.c
    .call('channel.create', { token, name: 'arch', purpose: 'x', members: [roleChat!.id] })
    .catch((e: { kind?: string; message: string }) => e)
  expect(no).toMatchObject({ kind: 'channel', message: expect.stringContaining('judges for the factory') })
  // once it answered: its ticket's posts alone, and the live chats
  await l.c.call<Post>('board.say', { project: l.p.id, text: 'another thing #ENG-9' })
  await l.c.call('factory.role_answer', { token: role.token, text: 'Yes.' })
  const r = await l.c.call<{ posts: Post[]; chats: { id: string; kind: string }[] }>('board.read', {
    token: role.token,
  })
  expect(r.posts.length).toBeGreaterThan(0)
  expect(r.posts.every((p) => p.tags.some((t) => t.kind === 'ticket' && t.ref === 'ENG-1'))).toBe(true)
  expect(r.chats).toContainEqual(expect.objectContaining({ id: builder, kind: 'builder' }))
  // a line chat's tag names any chat of the project: the builder too
  const mine = await l.c.call<Post>('board.post', { token: role.token, text: `looking @${builder} @human` })
  expect([mine.author.kind, mine.tags]).toEqual([
    'chat',
    [{ kind: 'ticket', ref: 'ENG-1' }, { kind: 'chat', ref: builder }, { kind: 'human' }],
  ]) // its item's ticket first
  expect(mine.author).toMatchObject({ line: true }) // a factory chat's post: the board's Factory filter shows it
}, 40_000)

// The human's decision (2026-11-17): a reviewer judges blind, then talks with its builder on the board. A tag of it
// before its verdict waits; after it, a reply to its verdict post wakes it, and its reply wakes the builder.
test('builder and reviewer talk on the board once the verdict is in; before it a tag of the reviewer waits', async () => {
  const l = await line('commit', seats(1))
  await l.enqueue('ENG-1')
  const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0]! : null), 10_000, "the reviewer's prompt")
  const token = l.a.tokens[0]!
  const read = (t: string) => l.c.call<{ posts: Post[]; chats: BoardChat[] }>('board.read', { token: t })
  const reviewer = (await read(token)).chats.find((x) => x.kind === 'reviewer')!.id
  const builder = (await l.item('ENG-1')).session!
  await l.c.call('board.post', { token, text: `@${reviewer} early-question` })
  await l.c.call('board.say', { project: l.p.id, text: `@${builder} ping-in-review` }) // its tree is under review
  await expect(read(i.token)).rejects.toThrow('only after its verdict or answer')
  await aTick()
  expect(i.sends.some((x) => x.includes('early-question'))).toBe(false) // held: its first look its own
  expect(l.a.sends.some((x) => x.includes('ping-in-review'))).toBe(false)
  const [first, ...rest] = ids(i.sends[0]!)
  await l.c.call('factory.verdict', {
    token: i.token,
    criteria: [first, ...rest].map((id) => ({ id, pass: id !== first, evidence: `checked ${id}` })),
    notes: 'name the helper',
  })
  i.emits.at(-1)!({ type: 'turn_complete' })
  // the held tag goes once the verdict is in; its turn ends (paid, no review turn), and the line goes on
  await until(() => (i.sends.some((x) => x.includes('early-question')) ? true : null), 10_000, 'the held tag')
  i.emits.at(-1)!({ type: 'turn_complete' })
  // the rework names the way to the reviewer; the builder answers the verdict's post
  await until(() => (l.a.sends.some((x) => x.includes('reply to its verdict')) ? true : null), 10_000, 'the rework')
  // the line let go of the builder's tree: the human's tag of it goes
  await until(() => (l.a.sends.some((x) => x.includes('ping-in-review')) ? true : null), 10_000, "the builder's tag")
  const verdict = (await l.c.call<Post[]>('board.list', { project: l.p.id })).find(
    (p) => p.call?.method === 'factory.verdict',
  )!
  const q = await l.c.call<Post>('board.post', { token, text: 'which helper?', parent: verdict.id })
  expect(q.tags).toContainEqual({ kind: 'ticket', ref: 'ENG-1' }) // a reply is about its post's ticket
  await until(() => (i.sends.some((x) => x.includes('which helper?')) ? true : null), 10_000, "the builder's reply")
  // after its verdict the reviewer reads its ticket's posts: the builder's reply among them
  expect((await read(i.token)).posts.map((p) => p.id)).toContain(q.id)
  await l.c.call('board.post', { token: i.token, text: 'the one in util.ts', parent: q.id })
  await until(() => (l.a.sends.some((x) => x.includes('the one in util.ts')) ? true : null), 10_000, 'its answer')
  i.emits.at(-1)!({ type: 'turn_complete' })
  // the talk cost no review turn: the reworked branch gets its second round, by the same reviewer
  const briefs = async () =>
    (await l.c.call<Post[]>('board.list', { project: l.p.id })).filter(
      (p) => p.note === 'review' && p.tags.some((t) => t.kind === 'chat' && t.ref === reviewer),
    ).length
  await until(async () => ((await briefs()) >= 2 ? true : null), 10_000, 'the second round')
  expect((await l.item('ENG-1')).state).toBe('reviewing')
}, 40_000)

// Every chat of the project tags every other (2026-11-17): a line chat wakes the human's chats, and theirs it.
test("a line chat's tag wakes a chat of the human's, and that chat's wakes the builder", async () => {
  const l = await line('held')
  await l.enqueue('ENG-1')
  await l.reach('ENG-1', 'working')
  const btoken = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  const ws = await l.c.call<Workspace>('workspace.create', { project: l.p.id, mode: 'worktree' })
  const h = await l.c.call<Session>('session.create', { workspace: ws.id, agent: 'claude', permission: 'bypass' })
  await l.c.call('session.send', { session: h.id, text: 'hi' })
  await until(() => (l.a.emits.length >= 2 ? true : null), 10_000, "the human's chat's turn")
  l.a.emits[1]!({ type: 'turn_complete' })
  await waitStatus(l.c, h.id, 'idle')
  const htoken = l.a.tokens[1]!
  const chats = (await l.c.call<{ chats: BoardChat[] }>('board.read', { token: htoken })).chats
  const builder = chats.find((x) => x.kind === 'builder')!.id
  await l.c.call('board.post', { token: btoken, text: `@${h.id} touching the router` })
  await until(() => (l.a.sends.some((x) => x.includes('touching the router')) ? true : null), 10_000, 'the wake')
  l.a.emits.at(-1)!({ type: 'turn_complete' })
  await waitStatus(l.c, h.id, 'idle')
  const p = await l.c.call<Post>('board.post', { token: htoken, text: `@${builder} me too, wait` })
  expect(p.tags).toEqual([{ kind: 'chat', ref: builder }])
  l.a.emits[0]!({ type: 'turn_complete' }) // the builder's task turn ends: the post goes
  await until(() => (l.a.sends.some((x) => x.includes('me too, wait')) ? true : null), 10_000, "the builder's wake")
}, 40_000)

// A reviewer whose item moved on without its verdict (stopped): the tag that waited for it is dropped, not kept.
test('a tag held for a reviewer is dropped once its item leaves review without a verdict', async () => {
  const l = await line('commit', seats(1))
  await l.enqueue('ENG-1')
  const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0]! : null), 10_000, "the reviewer's prompt")
  const token = l.a.tokens[0]!
  const reviewer = (await l.c.call<{ chats: BoardChat[] }>('board.read', { token })).chats.find(
    (x) => x.kind === 'reviewer',
  )!.id
  const p = await l.c.call<Post>('board.post', { token, text: `@${reviewer} still there?` })
  await l.c.call('factory.stop', { project: l.p.id, key: 'ENG-1' })
  i.emits.at(-1)!({ type: 'turn_complete' })
  const store = createBoardStore(openDb(l.home).raw)
  await until(() => (store.dropped(p.id).includes(reviewer) ? true : null), 10_000, 'the drop')
  expect(i.sends.some((x) => x.includes('still there?'))).toBe(false)
}, 40_000)
