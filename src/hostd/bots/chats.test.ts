import { Database } from 'bun:sqlite'
import { afterEach, expect, test } from 'bun:test'
import { join } from 'node:path'

import { fake } from '../../adapters/fake.ts'
import { limits } from '../../node/limits.ts'
import type { ErrorKind, Project, Result, Session, SessionEvent, Workspace } from '../../protocol.ts'
import { asHelperId } from '../../protocol/ids.ts'
import { cleanup, client, repo, start, temp, until, waitStatus } from '../hostd-harness.ts'

const { botLookTickMs } = limits
afterEach(async () => ((limits.botLookTickMs = botLookTickMs), await cleanup()))

// Else a bot changes its own rights, works where it may not, sleeps through its projects, or talks of nothing.
test('a bot takes its job from words, looks around by itself, works in tasks and is called in a chat', async () => {
  limits.botLookTickMs = 50
  const starts: { token: string; instructions: string }[] = []
  const home = await temp()
  const s = await start(home, (o) => {
      starts.push({ token: o.mcp!.env.DUCKDOCK_MCP_TOKEN!, instructions: o.instructions ?? '' })
      return fake(o)
    }),
    c = await client(s.path),
    project = await c.call<Project>('project.add', { path: await repo() }),
    other = await c.call<Project>('project.add', { path: await repo() }),
    id = asHelperId(crypto.randomUUID())
  const events = (session: string) => c.call<SessionEvent[]>('session.events', { session, since: 0 }),
    list = async () => await c.call<Result<'helper.list'>>('helper.list'),
    state = async () => (await list()).state![id]!,
    find = async (x: string) => (await c.call<Session[]>('session.list')).find((y) => y.id === x)!
  const no = (p: Promise<unknown>, kind: ErrorKind) => expect(p).rejects.toMatchObject({ kind })
  await c.call('helper.new', {
    helper: { id, name: 'New bot', prompt: '-', agent: 'claude', permission: 'bypass', maxUsd: 5 },
  })
  const talk = (await state()).talk!
  const looks = async () => (await events(talk)).flatMap((e) => (e.type === 'user' && e.own ? [e.text] : [])) // own: else the reviewer takes it for the human's word
  await c.call('session.send', { session: talk, text: 'watch the CI' })
  await waitStatus(c, talk, 'idle')
  const { token } = starts.at(-1)!
  const job = { token, where: project.name, title: 'Fix it', prompt: 'fix' }
  await no(c.call('helper.agent_task', job), 'refused') // it has no job

  // the job holds at once; the dollars that it asks for with it wait for the human
  const change = { token, name: 'Watch', task: 'Fix the pelican CI.', projects: [project.name], maxUsd: 9 }
  const never = [{ text: 'look', cron: '0 9 * * *', tz: 'MSK' }], // it would stop every automation of the host
    all = [{ text: 'fix', event: 'issue-new', project: project.name, author: 'all' }] // strangers' words
  await expect(c.call('helper.agent_ask', { ...change, wakes: never })).rejects.toThrow('time zone')
  await expect(c.call('helper.agent_ask', { ...change, wakes: all } as never)).rejects.toThrow('me or team')
  expect(await c.call('helper.agent_ask', { token, permission: 'ask' })).toEqual({ asks: true }) // it goes with the job
  expect(await c.call('helper.agent_ask', { ...change, every: 15 })).toEqual({ asks: true })
  const { ask } = await state()
  expect(ask!.helper).toMatchObject({ prompt: 'Fix the pelican CI.', permission: 'bypass' })
  const bot = async () => (await list()).helpers.find((x) => x.id === id)!
  expect(await bot()).toMatchObject({ name: 'Watch', projects: [project.id], permission: 'bypass', maxUsd: 5 })
  await c.call('helper.decide', { id, at: ask!.at, helper: ask!.helper })
  expect([(await bot()).maxUsd, (await state()).every, (await state()).ask]).toEqual([9, 15, undefined])
  await c.call('session.send', { session: talk, text: 'go' })
  await until(() => starts.at(-1)!.instructions.includes('pelican') || null)
  await waitStatus(c, talk, 'idle')
  const own = starts.at(-1)!.token
  const chatIn = async (p: Project, text: string) => {
    const w = await c.call<Workspace>('workspace.create', { project: p.id, mode: 'worktree' })
    const x = await c.call<Session>('session.create', { workspace: w.id, agent: 'claude', permission: 'bypass' })
    await c.call('session.send', { session: x.id, text })
    await waitStatus(c, x.id, 'idle')
    return x.id
  }
  const chat = await chatIn(project, 'pay by card'),
    far = await chatIn(other, 'a secret plan')
  await no(c.call('helper.agent_say', { token: own, chat: far, text: 'hi' }), 'absent')
  await no(c.call('helper.agent_task', { ...job, token: own, where: other.name }), 'absent')
  const task = await c.call<Session>('helper.agent_task', { ...job, token: own })
  expect(task).toMatchObject({ parent: talk, helper: id, workspace: { projectId: project.id } })
  await until(async () => (await events(talk)).some((e) => e.type === 'user' && /echo: [^]*fix/.test(e.text)) || null)
  expect(await c.call('helper.agent_ask', { token: own, task: 'Rule the host.' })).toEqual({ asks: true }) // another job
  expect((await bot()).prompt).toBe('Fix the pelican CI.')
  await c.call('helper.decide', { id, at: (await state()).ask!.at })

  // what it has already is no card; the task's answer was the last word here: over the limit, that starts nothing
  expect(await c.call('helper.agent_ask', { token: own, projects: [project.name] })).toEqual({ asks: false })
  const edit = (sql: string, x: string | number) => {
    using db = new Database(join(home, 'state.db'))
    db.run(sql, [x])
  }
  edit('UPDATE helpers SET body = json_remove(body, ?)', '$.maxUsd') // helper.put would restart its agent
  edit('UPDATE helper_spent SET usd = ?', 6)
  await no(c.call('helper.agent_task', { ...job, token: own }), 'refused')
  await no(c.call('helper.agent_say', { token: own, chat, text: 'hi' }), 'refused')
  edit('UPDATE helper_spent SET usd = ?', 0)

  // called in a chat: it answers there, and that chat's agent does not run
  await c.call('helper.call', { id, session: chat, text: 'write a note' })
  const said = await until(async () => (await events(chat)).find((e) => e.type === 'bot_said'))
  expect(said).toMatchObject({ name: 'Watch', text: expect.stringMatching(/write a note[^]*pay by card/) })
  expect((await events(chat)).filter((e) => e.type === 'turn_end')).toHaveLength(1)

  // its look tells what changed in its projects alone; paused, it does not look
  edit("UPDATE helper_states SET body = json_set(body, '$.looked', ?)", Date.now() - 16 * 60_000)
  const [news] = await until(async () => ((await looks()).length ? await looks() : null))
  expect(news).toContain('pay by card')
  expect(news).not.toContain('secret plan')
  await c.call('helper.set', { id, off: true })
  expect((await state()).next).toBeUndefined()
  // its model and rights are the bot's alone, which a paired device may not change
  await expect(c.call('session.configure', { session: talk, permission: 'ask' })).rejects.toThrow('helper.put')
  await c.call('helper.put', { helper: { ...(await bot()), agent: 'codex', permission: 'ask' } })
  await until(async () => (({ agent, permission }) => agent === 'codex' && permission === 'ask')(await find(talk)))
}, 40_000)
