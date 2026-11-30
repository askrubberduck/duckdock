import { afterEach, expect, test } from 'bun:test'

import { fake } from '../adapters/fake.ts'
import {
  isKind,
  MAX_MESSAGE,
  type AdapterStart,
  type MessageRef,
  type Post,
  type Session,
  type SessionEvent,
} from '../protocol.ts'
import { agent, chat, cleanup, client, manual, repo, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

test('an ask is the sender’s feed post: it wakes its chat in another project, the reply wakes the sender, a referenced project gets no grant back, and the grant ends with the feed or the archive', async () => {
  const starts: AdapterStart[] = []
  const c = await client((await start(await temp(), (o) => (starts.push(o), fake(o)))).path)
  await c.call('settings.labs', { board: true, artifacts: false })
  const source = await chat(c, await temp(), 'folder', { prompt: 'source' })
  const target = await chat(c, await temp(), 'folder', { prompt: 'target' })
  const other = await chat(c, await temp(), 'folder', { prompt: 'other' })
  for (const s of [source, target, other]) await waitStatus(c, s.id, 'idle')
  const token = (s: Session) => starts.find((o) => o.cwd === s.workspace.dir)!.mcp!.env.DUCKDOCK_MCP_TOKEN!
  const evs = (s: Session) => c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  const users = async (s: Session) => (await evs(s)).filter((e) => e.type === 'user')
  const woken = (s: Session, post: string) =>
    until(async () => (await users(s)).find((e) => e.origin?.kind === 'board' && e.origin.post === post))
  const read = (s: Session) => c.call('session.read', { session: target.id, token: token(s) })
  const [t, o] = [target, other].map((s) => (s.handle ? `@${s.handle}` : `@${s.id}`)) as [string, string]
  const text = `${t} ${o} ${t}`
  const refs: MessageRef[] = [
    { at: 0, label: t, mode: 'link', target: { kind: 'session', session: target.id } },
    { at: t.length + 1, label: o, mode: 'link', target: { kind: 'project', project: other.workspace.projectId } },
    { at: t.length + o.length + 2, label: t, mode: 'ask', target: { kind: 'session', session: target.id } },
  ]
  await expect(read(source)).rejects.toThrow('no session')

  await c.call('session.send', { session: source.id, text, refs })
  const said = (await users(source)).at(-1)!
  expect(said.refs).toEqual(refs)
  expect(said.snapshots?.[0]?.context).toContain(
    `Read it with session_read ${target.id}; ask it with feed_post @${target.id}.`,
  )
  const page = () => c.call<Post[]>('board.list', { project: source.workspace.projectId })
  const ask = await until(async () => (await page()).find((p) => p.text.startsWith('From the human')))
  expect(ask).toMatchObject({
    author: { kind: 'chat', id: source.id },
    text: `From the human: ${t.slice(1)} ${o.slice(1)} @${target.id}`,
    tags: [{ kind: 'chat', ref: target.id }],
  })
  expect((await read(source)).id).toBe(target.id)
  await woken(target, ask.id)
  await waitStatus(c, target.id, 'idle')

  // N1: a chat of a referenced project is open to the source, never the source to it
  expect((await c.call<Session>('session.read', { session: other.id, token: token(source) })).id).toBe(other.id)
  await expect(c.call('session.read', { session: source.id, token: token(other) })).rejects.toThrow('no session')
  const stray = await c.call<Post>('board.post', { token: token(other), text: `@${source.id} stray` })
  expect(stray.tags.filter((x) => x.kind === 'chat')).toEqual([])
  const reply = await c.call<Post>('board.post', { token: token(target), text: `@${source.id} answer` })
  expect(reply.project).toBe(target.workspace.projectId)
  await woken(source, reply.id)
  expect((await users(source)).some((e) => e.origin?.kind === 'board' && e.origin.post === stray.id)).toBe(false)
  expect((await users(other)).some((e) => e.origin?.kind === 'board')).toBe(false)
  await waitStatus(c, source.id, 'idle')

  await c.call('board.off', { session: target.id, off: true })
  await expect(read(source)).rejects.toThrow('no session')
  const before = (await users(source)).length
  const refused = await c
    .call('session.send', { session: source.id, text: `ask ${t}`, refs: [{ ...refs[2]!, at: 4 }] })
    .catch((e: unknown) => e)
  expect(isKind(refused, 'refused')).toBe(true)
  expect(await users(source)).toHaveLength(before)
  await c.call('board.off', { session: target.id, off: false })
  expect((await read(source)).id).toBe(target.id)
  await c.call('session.archive', { session: target.id })
  await c.call('session.restore', { session: target.id })
  await expect(read(source)).rejects.toThrow('no session')
})

test('an ask is refused before its send, the answer is a post in its own feed, and a removed author’s wake stays in its project alone', async () => {
  const starts: AdapterStart[] = []
  const c = await client((await start(await temp(), (o) => (starts.push(o), fake(o)))).path)
  await c.call('settings.labs', { board: true, artifacts: false })
  const source = await chat(c, await temp(), 'folder', { prompt: 'source' })
  const target = await chat(c, await temp(), 'folder', { prompt: 'target' })
  const sibling = await c.call<Session>('session.create', {
    workspace: source.workspace.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: 'sibling',
  })
  for (const s of [source, target, sibling]) await waitStatus(c, s.id, 'idle')
  const token = (s: Session) => starts.find((o) => o.cwd === s.workspace.dir)!.mcp!.env.DUCKDOCK_MCP_TOKEN!
  const users = async (s: Session) =>
    (await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })).filter((e) => e.type === 'user')
  const woken = (s: Session, post: string) =>
    until(async () => (await users(s)).find((e) => e.origin?.kind === 'board' && e.origin.post === post))
  const page = () => c.call<Post[]>('board.list', { project: source.workspace.projectId })
  const t = target.handle ? `@${target.handle}` : `@${target.id}`
  const sib = sibling.handle ? `@${sibling.handle}` : `@${sibling.id}`
  const ask = (text: string, at = 0) => ({
    session: source.id,
    text,
    refs: [{ at, label: t, mode: 'ask', target: { kind: 'session', session: target.id } }] satisfies MessageRef[],
  })
  const refusedSend = async (text: string) => {
    const before = (await users(source)).length
    expect(isKind(await c.call('session.send', ask(text)).catch((e) => e), 'refused')).toBe(true)
    expect(await users(source)).toHaveLength(before)
  }

  // refused before the user event: the post longer than a message, raw (its prefix) or redacted (relay sends that);
  // a typed tag of a chat out of the feed
  await refusedSend(`${t} ${'x'.repeat(MAX_MESSAGE - t.length - 1)}`)
  await c.call('secret.set', { name: 'A_LONG_NAME_FOR_A_SHORT_SECRET', value: 'short-secret-1' })
  await refusedSend(`${t}${' short-secret-1'.repeat(Math.floor((MAX_MESSAGE - 100) / 15))}`)
  await c.call('board.off', { session: sibling.id, off: true })
  await refusedSend(`${t} and ${sib}?`)
  await c.call('board.off', { session: sibling.id, off: false })

  // the answer is the target's post in its own feed, tagging the source by id: it wakes the source alone. R10: an
  // ask glued to a word still tags its target.
  await c.call('session.send', ask(`x${t}why?`, 1))
  const first = await until(async () => (await page()).find((p) => p.text.startsWith('From the human')))
  expect(first.text).toBe(`From the human: x @${target.id} why?`)
  expect((await woken(target, first.id)).text).toContain(`Answer with feed_post @${source.id}`)
  await waitStatus(c, target.id, 'idle')
  const reply = await c.call<Post>('board.post', { token: token(target), text: `@${source.id} answer ${sib}` })
  expect([reply.project, reply.tags.filter((x) => x.kind === 'chat')]).toEqual([
    target.workspace.projectId,
    [{ kind: 'chat', ref: source.id }],
  ])
  await woken(source, reply.id)
  expect((await users(sibling)).some((e) => e.origin?.kind === 'board')).toBe(false)
  expect((await page()).some((p) => p.author.kind === 'chat' && p.author.id === target.id)).toBe(false)
  await waitStatus(c, source.id, 'idle')

  // both wait on a question; the source's removal drops its queued ask's wake (its grant ended), never its own
  // project's wake of the sibling
  const question = async (s: Session) => {
    await c.call('session.send', { session: s.id, text: '?' })
    return until(async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)?.question)
  }
  const [q1, q2] = [await question(target), await question(sibling)]
  await c.call('session.send', ask(`${t} again?`))
  const second = await until(async () => (await page()).find((p) => p.text.endsWith('again?')))
  const check = await c.call<Post>('board.post', { token: token(source), text: `${sib} check` })
  await c.call('session.remove', { session: source.id })
  const ping = await c.call<Post>('board.say', { project: target.workspace.projectId, text: `${t} ping` })
  await c.call('session.answer', { session: target.id, id: q1.id, answers: null })
  await c.call('session.answer', { session: sibling.id, id: q2.id, answers: null })
  await woken(sibling, check.id)
  await woken(target, ping.id)
  expect((await users(target)).some((e) => e.origin?.kind === 'board' && e.origin.post === second.id)).toBe(false)
})

test('a usage limit’s retry sends the stored snapshot again, with no second user event', async () => {
  const a = agent('held')
  const c = await client((await start(await temp(), a.factory)).path)
  const s = await chat(c, await repo(), 'folder', { agent: 'codex' })
  const refs: MessageRef[] = [
    { at: 6, label: '@here', mode: 'link', target: { kind: 'workspace', workspace: s.workspace.id } },
  ]
  await c.call('session.send', { session: s.id, text: 'Check @here', refs })
  await until(() => a.emits[0], 5000, 'agent took the prompt')
  expect(a.sends[0]).toContain('<duckdock-message>')
  a.emits[0]!({ type: 'usage_limit', message: 'Weekly usage limit reached', resetAt: null, retry: true })
  a.emits[0]!({ type: 'turn_complete' })
  const limit = await until(async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)?.limit)
  await c.call('session.resumeLimit', { session: s.id, seq: limit.seq })
  await until(() => a.sends[1], 5000, 'the retry')
  expect(a.sends[1]).toBe(a.sends[0])
  const events = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(events.filter((e) => e.type === 'user')).toHaveLength(1)
})

test('a first prompt and a queued edit retain the file reference to the source workspace', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const source = await chat(c, await repo({ 'source.txt': 'original' }), 'worktree')
  const refs: MessageRef[] = [
    {
      at: 0,
      mode: 'link',
      label: '@source.txt',
      target: { kind: 'file', workspace: source.workspace.id, path: 'source.txt' },
    },
  ]
  const w = await c.call<typeof source.workspace>('workspace.create', {
    project: source.workspace.projectId,
    mode: 'worktree',
  })
  const fork = await c.call<typeof source>('session.create', {
    workspace: w.id,
    agent: 'claude',
    permission: 'bypass',
    prompt: '@source.txt',
    refs,
  })
  expect(fork.workspace.id).not.toBe(source.workspace.id)
  expect(m.seen.sends[0]).toContain(source.workspace.dir)
  await c.call('session.send', { session: fork.id, text: '@source.txt', refs })
  const row = (await c.call<(typeof source)[]>('session.list')).find((s) => s.id === fork.id)
  const queued = row?.queue?.[0]
  expect(queued?.refs).toEqual(refs)
  expect(await c.call('session.queue', { session: fork.id, id: queued!.id, action: 'edit' })).toEqual({
    text: '@source.txt',
    refs,
  })
})
