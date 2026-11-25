// An auto chat's reviewer (approval-review.ts): the host's gate model (a fake TypeSafe endpoint, fetch faked) answers
// what the rules left, before the human; its denies in a row stop it in that chat till the human writes.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'

import type { Session, SessionEvent } from '../protocol.ts'
import { chat, cleanup, client, manual, start, temp, until, waitStatus } from './hostd-harness.ts'

afterEach(cleanup)

// risk: the level per command in the call, "0".."3"; asked: P(the human asked for it).
const RATE: Record<string, [string, number]> = { ls: ['0', 0.1], rm: ['3', 0.1], push: ['2', 0.1], slow: ['2', 0.1] }
let slow = Promise.withResolvers<void>(),
  reviews = 0
const real = globalThis.fetch
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).startsWith('http://review.test/')) return real(url, init)
    reviews++
    const call = /<data label="the call">\n([^\n]*)/.exec(JSON.parse(String(init!.body)).state)![1]!
    const cmd = /"command":"(\w+)/.exec(call)![1]!
    if (cmd === 'slow') await slow.promise
    const [risk, asked] = RATE[cmd]!
    return Response.json({
      model: 'jev-1',
      answers: { risk: { type: 'score', probabilities: { [risk]: 0.9 } }, asked: { type: 'noul', noul: asked } },
    })
  }) as typeof fetch
})
afterAll(() => void (globalThis.fetch = real))

test("the reviewer answers an auto chat's asks: allow and deny in the log with their risk, high and not asked to the human; three denies stop it till the human writes", async () => {
  const home = await temp(),
    m = manual(),
    c = await client((await start(home, m.factory)).path)
  await c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'dk-test-key-1' })
  await c.call('settings.setHost', {
    patch: { typesafe: { url: 'http://review.test/v1' }, permissions: { review: { model: { agent: 'typesafe' } } } },
  })
  const s = await chat(c, await temp(), 'folder', { permission: 'auto' })
  await c.call('session.send', { session: s.id, text: 'go' })
  await until(() => m.seen.starts.length > 0, 5000, 'the agent')
  expect(m.seen.starts[0]).toMatchObject({ permission: 'ask' })
  const ask = (id: string, command: string) =>
    m.emit({ type: 'approval_request', id, tool: 'Bash', input: { command } })
  const answered = (n: number) => until(() => m.seen.approved.length >= n || null, 5000, `${n} answers`)
  ask('a', 'ls -la')
  await answered(1)
  ask('b', 'rm -rf ~')
  await answered(2)
  expect(m.seen.approved).toEqual([
    ['a', 'allow'],
    ['b', 'deny'],
  ])
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.filter((e) => e.type === 'approval_resolved')).toMatchObject([
    { id: 'a', decision: 'allow', by: 'reviewer', risk: 'low' },
    { id: 'b', decision: 'deny', by: 'reviewer', risk: 'critical' },
  ])
  ask('c', 'push origin main')
  expect((await waitStatus(c, s.id, 'needs-approval')).approval).toMatchObject({ id: 'c', review: { risk: 'high' } })
  await c.call('session.approve', { session: s.id, id: 'c', decision: 'deny' })
  ask('d', 'rm a')
  await answered(4)
  ask('e', 'rm b')
  await answered(5)
  // b, d, e: three denies in a row, c the human's
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)?.autoStop).toBe('row')
  ask('f', 'ls')
  const f = (await waitStatus(c, s.id, 'needs-approval')).approval
  expect(f).toMatchObject({ id: 'f' })
  expect(f).not.toHaveProperty('review')
  // the human's message starts it again
  await c.call('session.approve', { session: s.id, id: 'f', decision: 'deny' })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  await c.call('session.send', { session: s.id, text: 'go on' })
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)?.autoStop).toBeUndefined()
  c.close()
})

test("a review the turn's end overtook goes nowhere: no ask on an idle chat", async () => {
  slow = Promise.withResolvers<void>()
  const home = await temp(),
    m = manual(),
    c = await client((await start(home, m.factory)).path)
  await c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'dk-test-key-1' })
  await c.call('settings.setHost', {
    patch: { typesafe: { url: 'http://review.test/v1' }, permissions: { review: { model: { agent: 'typesafe' } } } },
  })
  const s = await chat(c, await temp(), 'folder', { permission: 'auto' })
  await c.call('session.send', { session: s.id, text: 'go' })
  await until(() => m.seen.starts.length > 0, 5000, 'the agent')
  m.emit({ type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'slow push' } })
  m.emit({ type: 'turn_complete' })
  await waitStatus(c, s.id, 'idle')
  slow.resolve()
  await Bun.sleep(200) // what must not happen: the late answer reaching the log
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(es.some((e) => e.type === 'approval_request')).toBe(false)
  expect((await c.call<Session[]>('session.list')).find((x) => x.id === s.id)?.status).toBe('idle')
  c.close()
})

test("a rule's ask in an auto chat goes to the human: the reviewer gets no call", async () => {
  const home = await temp(),
    m = manual(),
    c = await client((await start(home, m.factory)).path)
  await c.call('secret.set', { name: 'TYPESAFE_API_KEY', value: 'dk-test-key-1' })
  await c.call('settings.setHost', {
    patch: {
      typesafe: { url: 'http://review.test/v1' },
      permissions: {
        review: { model: { agent: 'typesafe' } },
        rules: { push: { decision: 'ask', prefix: [['push']] } },
      },
    },
  })
  const s = await chat(c, await temp(), 'folder', { permission: 'auto' })
  await c.call('session.send', { session: s.id, text: 'go' })
  await until(() => m.seen.starts.length > 0, 5000, 'the agent')
  reviews = 0
  m.emit({ type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'push origin main' } })
  const a = (await waitStatus(c, s.id, 'needs-approval')).approval
  expect(a).toMatchObject({ id: 'a' })
  expect(a).not.toHaveProperty('review')
  expect(reviews).toBe(0)
  c.close()
})
