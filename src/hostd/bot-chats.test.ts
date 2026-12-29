import { afterEach, expect, test } from 'bun:test'

import { fake } from '../adapters/fake.ts'
import { asHelperId } from '../ids.ts'
import type { Project, Result, Session, SessionEvent, Workspace } from '../protocol.ts'
import { cleanup, client, repo, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

// Else a bot works before the human let it, changes its own rights, or its task's end is lost.
test('a bot made by words: it asks to start, works in tasks of its conversation, and is called in a chat', async () => {
  const starts: { token: string; instructions: string }[] = []
  const s = await start(await temp(), (o) => {
      starts.push({ token: o.mcp!.env.DUCKDOCK_MCP_TOKEN!, instructions: o.instructions ?? '' })
      return fake(o)
    }),
    c = await client(s.path),
    project = await c.call<Project>('project.add', { path: await repo() }),
    other = await c.call<Project>('project.add', { path: await repo() }),
    id = asHelperId(crypto.randomUUID())
  const events = (session: string) => c.call<SessionEvent[]>('session.events', { session, since: 0 }),
    state = async () => (await c.call<Result<'helper.list'>>('helper.list')).state![id]!,
    find = async (x: string) => (await c.call<Session[]>('session.list')).find((y) => y.id === x)!
  await c.call('helper.new', {
    helper: { id, name: 'New bot', prompt: '-', agent: 'claude', permission: 'bypass' },
  })
  const talk = (await state()).talk!
  await c.call('session.send', { session: talk, text: 'watch the CI' })
  await waitStatus(c, talk, 'idle')
  const { token } = starts.at(-1)!
  const job = { token, where: project.name, title: 'Fix it', prompt: 'fix' }
  await expect(c.call('helper.agent_task', job)).rejects.toMatchObject({ kind: 'refused' }) // a draft

  const change = { token, name: 'Watch', task: 'Fix the pelican CI.', projects: [project.name] }
  // else a time that never comes stops every automation of the host
  await expect(
    c.call('helper.agent_ask', { ...change, wakes: [{ text: 'look', cron: '0 9 * * *', tz: 'MSK' }] }),
  ).rejects.toThrow('time zone')
  await c.call('helper.agent_ask', { ...change, wakes: [{ text: 'look', event: 'chat-ended' }] })
  const { ask } = await state()
  expect(ask!.helper).toMatchObject({ name: 'Watch', projects: [project.id] })
  await expect(c.call('helper.agent_task', job)).rejects.toMatchObject({ kind: 'refused' }) // the human said nothing yet
  await expect(c.call('helper.decide', { id, at: 1, helper: ask!.helper })).rejects.toMatchObject({ kind: 'stale' })
  await c.call('helper.decide', { id, at: ask!.at, helper: ask!.helper })
  expect(await state()).toMatchObject({ talk, wakes: [{ text: 'look' }] })
  expect((await state()).draft).toBeUndefined()

  await c.call('session.send', { session: talk, text: 'go' })
  await until(() => starts.at(-1)!.instructions.includes('pelican') || null)
  await waitStatus(c, talk, 'idle')
  const own = starts.at(-1)!.token
  await expect(c.call('helper.agent_task', { ...job, token: own, where: other.name })).rejects.toMatchObject({
    kind: 'absent',
  })
  const task = await c.call<Session>('helper.agent_task', { ...job, token: own })
  expect(task).toMatchObject({ parent: talk, helper: id, workspace: { projectId: project.id } })
  await until(async () => (await events(talk)).some((e) => e.type === 'user' && /echo: [^]*fix/.test(e.text)) || null)

  // called in a chat: it answers there, that chat's agent does not run, and hears of it with the next message
  const w = await c.call<Workspace>('workspace.create', { project: project.id, mode: 'worktree' })
  const chat = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
  await c.call('session.send', { session: chat.id, text: 'pay by card' })
  await waitStatus(c, chat.id, 'idle')
  const turns = async () => (await events(chat.id)).filter((e) => e.type === 'turn_end').length
  const n = await turns()
  await c.call('helper.call', { id, session: chat.id, text: 'write a note' })
  const said = await until(async () => (await events(chat.id)).find((e) => e.type === 'bot_said'))
  expect(said).toMatchObject({ name: 'Watch', text: expect.stringMatching(/write a note[^]*pay by card/) })
  expect([(await find(chat.id)).status, await turns()]).toEqual(['idle', n])

  // the human's chat ended: its own event writes into the conversation
  await c.call('session.send', { session: chat.id, text: 'use the note' })
  await until(async () =>
    (await events(chat.id)).some((e) => e.type === 'assistant_text' && /use the note/.test(e.text)),
  )
  await until(
    async () => (await events(talk)).some((e) => e.type === 'user' && /\blook\b/.test(e.text)) || null,
    10_000,
  )

  // its model and rights are the bot's alone, which a paired device may not change
  await expect(c.call('session.configure', { session: talk, permission: 'ask' })).rejects.toThrow('helper.put')
  await c.call('helper.put', { helper: { ...ask!.helper, agent: 'codex', permission: 'ask' } })
  await until(async () => (({ agent, permission }) => agent === 'codex' && permission === 'ask')(await find(talk)))
  const anew = await c.call<Session>('helper.talk', { id, anew: true })
  expect(anew.id).not.toBe(talk)
  expect([(await find(talk)).archivedAt, (await find(task.id)).archivedAt].every(Boolean)).toBe(true)
}, 40_000)
