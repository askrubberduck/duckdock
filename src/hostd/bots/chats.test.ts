import { Database } from 'bun:sqlite'
import { afterEach, expect, mock, test } from 'bun:test'
import { join } from 'node:path'

import * as oneshot from '../../adapters/claude-oneshot.ts'
import { fake } from '../../adapters/fake.ts'
import { limits } from '../../node/limits.ts'
import type { ErrorKind, Project, Result, Session, SessionEvent, Workspace } from '../../protocol.ts'
import { FILE_TOOLS } from '../../protocol/factory/line.ts'
import { asHelperId } from '../../protocol/ids.ts'
import { act, cleanup, client, repo, start, temp, until, waitStatus } from '../hostd-harness.ts'

const { botLookTickMs, botNudgeMs, botMorning, botInHandMs } = limits
const [real, cheap] = [{ ...oneshot }, { says: 'wake', asked: 0 }] // the model that reads a bot's news first
afterEach(async () => {
  void mock.module('../../adapters/claude-oneshot.ts', () => real)
  Object.assign(limits, { botLookTickMs, botNudgeMs, botMorning, botInHandMs, botSiftMs: 0 })
  await cleanup()
})

// Else a bot changes its own rights, works where it may not, sleeps through its projects, or talks of nothing.
test('a bot agrees on its job, looks around by itself, works in tasks, answers a chat and is called in one', async () => {
  Object.assign(limits, { botLookTickMs: 50, botNudgeMs: 0, botSiftMs: 1 })
  const oneShot = async () => ({ text: `{"answer":"${cheap.says}","reason":"${cheap.asked++}"}`, usd: 0 })
  void mock.module('../../adapters/claude-oneshot.ts', () => ({ ...real, oneShot }))
  const starts: { token: string; instructions: string; permission: string; disallowedTools?: string[] }[] = []
  const home = await temp()
  const s = await start(home, (o) => {
      starts.push({ ...o, token: o.mcp!.env.DUCKDOCK_MCP_TOKEN!, instructions: o.instructions ?? '' })
      return fake({ ...o, permission: 'bypass' }) // the fake asks before each turn's write: what hostd gave is in starts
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
    helper: { id, name: 'New helper', prompt: '-', agent: 'claude', permission: 'bypass', maxUsd: 5 },
  })
  const talk = (await state()).talk!
  const looks = async () => (await events(talk)).flatMap((e) => (e.type === 'user' && e.own ? [e.text] : [])) // own: else the reviewer takes it for the human's word
  await c.call('session.send', { session: talk, text: 'watch the CI' })
  await waitStatus(c, talk, 'idle')
  const { token } = starts.at(-1)!
  const job = { token, where: project.name, title: 'Fix it', prompt: 'fix' }
  await no(c.call('helper.agent_task', job), 'refused') // it has no job

  // it tells how it understood the job, takes a correction, and does nothing till the human agrees
  const change = { token, name: 'Watch', task: 'Fix the pelican CI.', projects: [project.name], maxUsd: 9 }
  const never = [{ text: 'look', cron: '0 9 * * *', tz: 'MSK' }], // it would stop every automation of the host
    all = [{ text: 'fix', event: 'issue-new', project: project.name, author: 'all' }] // strangers' words
  await expect(c.call('helper.agent_ask', { ...change, wakes: never })).rejects.toThrow('time zone')
  await expect(c.call('helper.agent_ask', { ...change, wakes: all } as never)).rejects.toThrow('me or team')
  await no(c.call('helper.agent_ask', { token, permission: 'ask' }), 'refused') // no job yet
  const rules = { every: 15, on: ['chat-waits'], asks: ['money'] }
  expect(await c.call('helper.agent_ask', { ...change, ...rules })).toEqual({ asks: true })
  expect(await c.call('helper.agent_ask', { token, may: ['answer'] })).toEqual({ asks: true })
  const { ask, may, next } = await state()
  expect([may, next]).toEqual([undefined, undefined])
  expect(ask).toMatchObject({ first: true, rules: { ...rules, may: ['answer'] } })
  const bot = async () => (await list()).helpers.find((x) => x.id === id)!
  expect(await bot()).toMatchObject({ name: 'New helper', prompt: '-', maxUsd: 5 })
  await c.call('helper.decide', { id, at: ask!.at, helper: ask!.helper, rules: true })
  expect(await bot()).toMatchObject({ name: 'Watch', projects: [project.id], permission: 'bypass', maxUsd: 9 })
  expect(await state()).toMatchObject({ ...rules, may: ['answer'] })
  await until(async () => (await looks()).some((x) => x.includes('first look')) || null) // it begins by itself
  await c.call('session.send', { session: talk, text: 'go' })
  await until(() => /pelican[^]*no messenger is connected/.test(starts.at(-1)!.instructions) || null)
  await waitStatus(c, talk, 'idle')
  const own = starts.at(-1)!.token
  expect(starts.at(-1)).toMatchObject({ permission: 'ask', disallowedTools: FILE_TOOLS }) // else a stranger's words make its conversation write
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
  expect(task).toMatchObject({ parent: talk, helper: id, permission: 'auto', workspace: { projectId: project.id } })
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

  // the factory: by the right alone, one task at work, a big one waits for the human
  await c.call('settings.setLocal', { project: project.id, patch: { factory: { tracker: false } } })
  await c.call('factory.halt', { project: project.id, on: true })
  const task2 = { ...job, token: own, criteria: ['it holds'], size: 'big' }
  await no(c.call('helper.agent_build', task2), 'refused')
  edit("UPDATE helper_states SET body = json_insert(body, '$.may[#]', ?)", 'build')
  expect(await c.call('helper.agent_build', task2)).toEqual({ key: 'FP-1', at: 'proposed' })
  expect(await c.call('helper.agent_build', { ...task2, title: 'b', size: 'small' })).toMatchObject({ at: 'queued' })
  await no(c.call('helper.agent_build', { ...task2, title: 'c', size: 'small' }), 'refused')
  const line = async () => (await c.call<Result<'factory.list'>>('factory.list', { project: project.id })).items
  expect((await line()).map((i) => `${i.source} ${i.bot} ${i.class}`).toSorted()).toEqual([
    `bot ${id} deep`,
    `bot ${id} light`,
  ])
  // a task that stopped goes back to work by the bot one time: else a bot pays for a task that fails each time
  const retry = { token: own, where: project.name, key: 'fp-2' } // mid-turn: its chat's turn ends first
  const back = () => c.call('helper.agent_retry', retry).catch((e) => (/mid-turn/.test(e.message) ? null : e.kind))
  await c.call('factory.halt', { project: project.id, on: false }) // the human's stop is not a bot's to undo
  for (const [n, got] of ['refused', { key: 'FP-2', at: 'build' }, 'refused'].entries()) {
    await until(async () => (await line()).some((i) => i.key === 'FP-2' && i.step === 'build' && i.chats.length))
    await act(c, project.id, 'FP-2', { do: 'stop' }).catch(() => {}) // parked already
    // a chat's approval: the line does not go on from it by itself
    const why = n ? { code: 'chat', args: { status: 'needs-approval' } } : { code: 'stopped', args: {} }
    edit("UPDATE factory_items SET why = ? WHERE key = 'FP-2'", JSON.stringify(why))
    expect(await until(back)).toEqual(got)
  }

  // no more its own: else a late move of theirs starts a look past the cheap model
  edit('UPDATE factory_items SET bot = NULL WHERE bot = ?', id)

  // called in a chat: it answers there, and that chat's agent does not run
  await c.call('helper.call', { id, session: chat, text: 'write a note' })
  const said = await until(async () => (await events(chat)).find((e) => e.type === 'bot_said'))
  expect(said).toMatchObject({ name: 'Watch', text: expect.stringMatching(/write a note[^]*pay by card/) })
  expect((await events(chat)).filter((e) => e.type === 'turn_end')).toHaveLength(1)

  // its look tells what changed in its projects alone; paused, it does not look
  edit("UPDATE helper_states SET body = json_set(body, '$.looked', ?)", Date.now() - 16 * 60_000)
  const news = await until(async () => (await looks()).find((x) => /wrote there \d+ min ago[^]*pay by card/.test(x)))
  expect(news).not.toContain('secret plan')
  // news that the cheap model finds not the bot's wake nobody, and the next look that goes tells them: else they are lost
  edit("UPDATE helper_states SET body = json_set(body, '$.every', ?)", (cheap.says = 'skip').length - 4)
  await c.call('session.send', { session: chat, text: 'left for later' })
  await waitStatus(c, chat, 'idle')
  const [quiet, asked, second] = [(await looks()).length, cheap.asked, await chatIn(project, 'more')]
  expect((await until(() => cheap.asked > asked || null)) && (await looks()).length).toBe(quiet)
  cheap.says = 'wake'
  await c.call('session.send', { session: second, text: 'at last' })
  await until(async () => (await looks()).some((x) => x.includes(second) && x.includes(chat)) || null)

  // a question in a chat makes it look at once; hostd holds its answers to what the human gave, and tells whose they are
  const asker = await chatIn(project, 'hello')
  await c.call('session.send', { session: asker, text: '!edit a' })
  const q = (await until(async () => (await find(asker)).question))!
  await until(async () => (await looks()).some((x) => x.includes(q.id) && x.includes('Go on?')) || null)
  const answer = { chat: asker, id: q.id, answers: [['yes']], why: 'the ticket', sure: 0.9, undo: 'easy', human: false }
  const mine = starts.findLast((x) => x.instructions.includes('one conversation'))!.token
  const say = (x: object = {}) => c.call('helper.agent_answer', { ...answer, token: mine, ...x })
  for (const x of [{ sure: 0.5 }, { undo: 'hard' }, { human: true }, { answers: [['no']] }]) await no(say(x), 'refused')
  await say()
  const answered = await until(async () => (await events(asker)).find((e) => e.type === 'answered'))
  expect(answered).toMatchObject({ answers: [['yes']], bot: 'Watch' })
  await c.call('helper.agent_watch', { token: mine, after: 5, text: 'still waits', chat }) // a look shows no chat that stands still
  edit('UPDATE helper_watches SET at = ?', 0)
  await until(async () => (await looks()).some((x) => /has not moved[^]*still waits/.test(x)) || null)
  const { deeds } = await c.call<Result<'helper.did'>>('helper.did', { id })
  expect(deeds.map((d) => d.kind)).toEqual(['answer', 'retry', 'build', 'build', 'task'])
  // before 0.18.0 a client's card shows no rights: its yes gives none
  await c.call('helper.agent_ask', { token: mine, may: ['answer', 'build', 'merge-usual'] })
  const more = (await state()).ask!
  await c.call('helper.decide', { id, at: more.at, helper: more.helper })
  expect((await state()).may).toEqual(['answer', 'build'])
  // a new day: it closes the old one, starts afresh, and only then takes stock; else each look costs more than the last
  edit("UPDATE helper_states SET body = json_set(body, '$.day', ?)", (limits.botMorning = limits.botInHandMs = 0))
  const fresh = /Your day ends[^]*"cleared"[^]*you told the human[^]*echo: You looked[^]*first look today/
  await until(async () => fresh.test(JSON.stringify(await events(talk))) || null)
  await c.call('helper.set', { id, off: true })
  expect((await state()).next).toBeUndefined()
  // its model and rights are the bot's alone, which a paired device may not change
  await expect(c.call('session.configure', { session: talk, permission: 'ask' })).rejects.toThrow('helper.put')
  await c.call('helper.put', { helper: { ...(await bot()), agent: 'codex', permission: 'ask' } })
  await until(async () => (({ agent, permission }) => agent === 'codex' && permission === 'ask')(await find(talk)))
}, 40_000)
