import { afterEach, expect, test } from 'bun:test'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'

import { type Result, type Session, waitOf } from '../../protocol.ts'
import { openDb } from '../db.ts'
import { agent, chat, cleanup, client, fakeGh, line, repo, start, temp, until } from '../hostd-harness.ts'

afterEach(cleanup)
fakeGh()

async function hit(resetAt: number | null, retry?: true) {
  const home = await temp()
  const a = agent('held')
  const server = await start(home, a.factory)
  const c = await client(server.path)
  const s = await chat(c, await repo(), 'folder', { agent: 'codex' })
  const current = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!
  await c.call('session.send', { session: s.id, text: 'Check the workspace.' })
  await until(() => a.emits[0], 5000, 'agent took the prompt')
  a.emits[0]!({ type: 'usage_limit', message: 'Weekly usage limit reached', resetAt, retry })
  a.emits[0]!({ type: 'turn_complete' })
  const paused = await until(
    async () => {
      const now = await current()
      return now.status === 'idle' && now.limit ? now.limit : null
    },
    5000,
    'usage limit to settle',
  )
  return { home, a, server, c, s, current, paused }
}

function due(home: string, id: Session['id']) {
  const db = openDb(home)
  try {
    const opts = db.sessionOpts(id)
    if (!opts.limit) throw new Error('no usage limit')
    const resetAt = Date.now() - 1
    db.setSessionOpts(id, { ...opts, limit: { ...opts.limit, resetAt } })
    return resetAt
  } finally {
    db.raw.close()
  }
}

test('an unknown reset stays manual and continues the native context without another user event', async () => {
  const { a, c, s, current, paused } = await hit(null)
  const p = { session: s.id, seq: paused.seq }
  expect(paused).toEqual({ seq: paused.seq, resetAt: null, scheduled: false, canSchedule: false })
  await expect(c.call('session.scheduleLimit', { ...p, on: true })).rejects.toMatchObject({ kind: 'busy' })
  await c.call('session.resumeLimit', p)
  expect(a.sends).toEqual(['Check the workspace.', 'Continue the task from where the usage limit stopped you.'])
  a.emits[1]!({ type: 'turn_complete' })
  await until(async () => !(await current()).limit, 5000, 'limit to clear')
  const events = await c.call<Result<'session.events'>>('session.events', { session: s.id, since: 0 })
  expect(events.filter((e) => e.type === 'user')).toHaveLength(1)
  expect(events.filter((e) => e.type === 'usage_limit')).toHaveLength(1)
  expect(events.filter((e) => e.type === 'error')).toHaveLength(0)
})

test('an agent override and a round override survive restart and schedule one retry', async () => {
  const { a, c, s, server, home, current, paused } = await hit(Date.now() + 120_000, true)
  const p = { session: s.id, seq: paused.seq }
  await c.call('settings.dock', { dock: { limitMode: 'auto' } })
  expect((await current()).limit?.scheduled).toBe(true)
  await c.call('settings.setHost', { patch: { agents: { codex: { limitMode: 'manual' } } } })
  expect((await current()).limit?.scheduled).toBe(false)
  await c.call('session.scheduleLimit', { ...p, on: true })
  expect((await current()).limit?.scheduled).toBe(true)
  await c.call('session.scheduleLimit', { ...p, on: false })
  expect((await current()).limit?.scheduled).toBe(false)
  await c.call('session.scheduleLimit', { ...p, on: true })
  c.close()
  await server.stop()
  const resetAt = due(home, s.id)
  const next = await client((await start(home, a.factory)).path)
  await until(() => a.emits[1], 5000, 'one automatic continuation')
  await expect(next.call('session.resumeLimit', p)).rejects.toMatchObject({ kind: 'busy' })
  expect(a.sends).toEqual(['Check the workspace.', 'Check the workspace.'])
  a.emits[1]!({ type: 'usage_limit', message: 'Still limited', resetAt })
  a.emits[1]!({ type: 'turn_complete' })
  const pausedAgain = await until(
    async () => {
      const row = (await next.call<Session[]>('session.list')).find((x) => x.id === s.id)
      return row?.status === 'idle' && row.limit && row.limit.seq !== paused.seq ? row.limit : null
    },
    5000,
    'new usage limit',
  )
  expect(pausedAgain).toMatchObject({ scheduled: false, canSchedule: false })
  await expect(next.call('session.resumeLimit', p)).rejects.toMatchObject({ kind: 'busy' })
  expect(a.sends).toHaveLength(2)
})

test('a factory limit waits without judgment and respects a halted line', async () => {
  const { a, c, p, item, enqueue } = await line('held', { retries: 0 })
  await enqueue('ENG-1')
  await until(() => a.emits[0], 5000, 'factory prompt')
  a.emits[0]!({ type: 'usage_limit', message: 'Usage limit reached', resetAt: null })
  a.emits[0]!({ type: 'turn_complete', costUsd: 0.5 })
  const paused = await until(
    async () => {
      const current = await item('ENG-1')
      return current?.costUsd === 0.5 ? waitOf(current, 'outage') : undefined
    },
    5000,
    'factory wait and charge',
  )
  expect(await item('ENG-1')).toMatchObject({ state: 'build', attempts: 0, turns: 0, costUsd: 0.5 })
  const request = { session: paused.session!, seq: paused.limit!.seq }
  await c.call('factory.halt', { project: p.id, on: true })
  await expect(c.call('session.resumeLimit', request)).rejects.toMatchObject({ kind: 'busy' })
  await c.call('factory.halt', { project: p.id, on: false })
  await c.call('session.resumeLimit', request)
  expect(a.sends[1]).toBe('Continue the task from where the usage limit stopped you.')
})

// The limit held through the resumed turn: its banner stayed and the human's messages were refused.
test('a resumed turn drops the limit once the agent takes it and accepts the human messages', async () => {
  const { a, c, s, current, paused } = await hit(null)
  await c.call('session.resumeLimit', { session: s.id, seq: paused.seq })
  const now = await current()
  expect(now.status).toBe('working')
  expect(now.limit).toBeUndefined()
  await c.call('session.send', { session: s.id, text: 'Also check the tests.' })
  a.emits[1]!({ type: 'turn_complete' })
  await until(() => a.sends.includes('Also check the tests.') || null, 5000, 'the human message to reach the agent')
  expect((await current()).limit).toBeUndefined()
})

// DD-257: an update of the agent on the host reaches an open chat, whose process would stay on the old version.
test('a chat whose agent refused its model as too old starts the agent anew on the next send', async () => {
  const a = agent('held')
  const c = await client((await start(await temp(), a.factory)).path)
  // the settings' PATH runs a copy that an install on the host does not update
  const bin = await temp()
  await Bun.write(join(bin, 'codex'), '#!/bin/sh\n')
  chmodSync(join(bin, 'codex'), 0o755)
  await c.call('settings.setHost', { patch: { env: { PATH: `${bin}:${process.env.PATH}` } } })
  const s = await chat(c, await repo(), 'folder', { agent: 'codex' })
  const send = (text: string) => c.call('session.send', { session: s.id, text })
  const settled = async () => (await c.call<Session[]>('session.list')).find((x) => x.id === s.id)!.status === 'idle'
  await send('one')
  await until(() => a.emits[0], 5000, 'the first send')
  a.emits[0]!({ type: 'error', message: 'too old', outdated: { agent: 'codex', model: 'gpt-7' } })
  a.emits[0]!({ type: 'turn_complete' })
  await until(settled, 5000, 'the refused turn to end')
  await send('two')
  await until(() => a.emits[1], 5000, 'the second send')
  a.emits[1]!({ type: 'turn_complete' })
  await until(settled, 5000, 'the second turn to end')
  await send('three')
  expect([a.sends, a.shells.length]).toEqual([['one', 'two', 'three'], 2]) // starts: the refused one, then one for both
  const events = await c.call<Result<'session.events'>>('session.events', { session: s.id, since: 0 })
  expect(events.filter((e) => e.type === 'error')).toMatchObject([{ outdated: { own: join(bin, 'codex') } }])
})
