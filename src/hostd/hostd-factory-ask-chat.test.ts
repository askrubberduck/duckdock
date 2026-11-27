// A builder's factory_ask in its own chat (DD-54): the chat's Session carries the item's open question (asking) while
// it is open, and the answer the builder gets next reads back as the line's (its user event's origin, lineReplyOf), the
// human's, a role's or the product's.
import { expect, test } from 'bun:test'

import { lineReplyOf } from '../client/tools.ts'
import type { Session, SessionEvent } from '../protocol.ts'
import { until, shared } from './hostd-harness.ts'

const h = shared()

async function asking(roles?: object, factory: object = {}) {
  const l = await h.line('held', factory)
  if (roles) await l.c.call('settings.setLocal', { project: l.p.id, patch: { roles } })
  await l.enqueue('ENG-1', 'x', { title: 'split the router' })
  await l.reach('ENG-1', 'working')
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  const id = (await l.item('ENG-1')).session!
  const chat = async () => (await l.c.call<Session[]>('session.list')).find((s) => s.id === id)!
  const cleared = () =>
    until(async () => ((await chat()).asking ? null : true), 10_000, 'the question gone from the chat')
  const sent = (n: number) => until(() => l.a.sends[n] ?? null, 10_000, `builder message ${n + 1}`)
  // Its message n as the chat's log has it: the answer the line put in its user event's origin.
  const replied = async (n: number) => {
    await sent(n)
    const es = await l.c.call<SessionEvent[]>('session.events', { session: id, since: 0 })
    return lineReplyOf(es.findLast((e) => e.type === 'user')?.origin)
  }
  return {
    ...l,
    token,
    chat,
    cleared,
    replied,
    ask: (to: string, question: string) => l.c.call('factory.ask', { token, to, question }),
  }
}
const ARCHITECT = { architect: { agent: 'claude', brief: 'You own the module boundaries.' } }

test('to the human: the chat carries the question; answered, it says so till the builder gets it, then it is gone', async () => {
  const { c, p, a, chat, cleared, item, replied, ask } = await asking()
  expect([(await chat()).asking, (await chat()).owes]).toEqual([undefined, undefined])
  await ask('human', 'Keep the v1 columns?')
  expect((await chat()).owes).toBe(true) // its item waits for the human: the chat's mark is "!"
  expect((await chat()).asking).toMatchObject({
    project: p.id,
    key: 'ENG-1',
    to: 'human',
    question: 'Keep the v1 columns?',
  })
  await expect(ask('human', 'Again?')).rejects.toThrow('a question is open already') // the rejected second ask changes nothing
  expect((await chat()).asking).toMatchObject({ question: 'Keep the v1 columns?' })
  await c.call('factory.answer', { project: p.id, key: 'ENG-1', text: 'Keep them.' }) // its turn still runs: not sent yet
  await until(async () => ((await chat()).asking?.answered ? true : null), 10_000, 'answered on the chat')
  expect((await item('ENG-1')).asking).toMatchObject({ answered: true })
  expect((await chat()).owes).toBeUndefined() // answered: the human owes nothing
  a.emits[0]!({ type: 'turn_complete' })
  expect(await replied(1)).toEqual({ by: 'human', text: 'Keep them.' })
  await cleared()
}, 30_000)

test("to a role: the chat carries it as the role's; the role's answer reads back as its", async () => {
  const { c, a, chat, cleared, replied, ask } = await asking(ARCHITECT)
  await ask('architect', 'Where does the store live?')
  expect((await chat()).asking).toMatchObject({ to: 'architect', question: 'Where does the store live?' })
  const r = await until(() => (a.roles[0]?.sends.length ? a.roles[0] : null), 10_000, "the role's chat")
  a.emits[0]!({ type: 'turn_complete' })
  await c.call('factory.role_answer', { token: r.token, text: 'In src/store.' })
  r.emits.at(-1)!({ type: 'turn_complete' })
  expect(await replied(1)).toEqual({ by: 'architect', text: 'In src/store.' })
  await cleared()
}, 30_000)

test("a role that gives no answer: the chat's question becomes the human's, the role named", async () => {
  const { a, chat, ask } = await asking(ARCHITECT)
  await ask('architect', 'Where do sessions live?')
  const r = await until(() => (a.roles[0]?.sends.length ? a.roles[0] : null), 10_000, "the role's chat")
  r.emits.at(-1)!({ type: 'turn_complete' })
  await until(() => (a.roles[0]!.sends.length >= 2 ? true : null), 10_000, 'the reminder')
  r.emits.at(-1)!({ type: 'turn_complete' })
  await until(async () => ((await chat()).asking?.to === 'human' ? true : null), 10_000, "the human's")
  expect((await chat()).asking).toMatchObject({
    to: 'human',
    unanswered: 'architect',
    question: 'Where do sessions live?',
  })
}, 30_000)

test("the product first, then escalated: the chat carries it as the product's, then as the human's", async () => {
  const { c, a, chat, ask } = await asking(
    { pm: { agent: 'claude', brief: 'You own the roadmap.' } },
    { product: { role: 'pm', goal: 'Fast logins' } },
  )
  await ask('human', 'Drop legacy_id?')
  expect((await chat()).asking).toMatchObject({ to: 'human', product: true })
  const pm = await until(() => (a.products[0]?.sends.length ? a.products[0] : null), 10_000, "the product's chat")
  await c.call('factory.decide', { token: pm.token, subject: 'ENG-1', verdict: 'escalate', reason: "the owner's" })
  await until(async () => ((await chat()).asking?.product ? null : true), 10_000, "the human's")
  expect((await chat()).asking).toMatchObject({ to: 'human', question: 'Drop legacy_id?' })
}, 30_000)

test("the item leaves working (stopped, parked, then dropped): its chat's question is gone and stays so", async () => {
  for (const leave of ['stop', 'park'] as const) {
    const { c, p, a, chat, cleared, reach, ask } = await asking(undefined, { maxUsd: 1 })
    await ask('human', 'Keep the v1 columns?')
    expect((await chat()).asking).toBeTruthy()
    if (leave === 'stop') await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
    else a.emits[0]!({ type: 'turn_complete', costUsd: 2 }) // over $1: parked
    await cleared()
    await reach('ENG-1', 'waiting-human')
    await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'dropped' })
    await reach('ENG-1', 'dropped')
    expect((await chat()).asking).toBeUndefined()
    await c.call('project.remove', { id: p.id, force: true }) // the next pass on a host without it
  }
}, 60_000)
