// A builder's factory_already (DD-147): the base does its task already, no commits. Its turn's end claims the base,
// a reviewer checks it; a pass ends the item in already (no PR, its ticket done and told), a fail sends it back.
import { expect, test } from 'bun:test'

import { fakeGh, ids, line, type Reviewer, seats, until, shared } from './hostd-harness.ts'

const { ghCalls, ghReset } = fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts
const BODY = '## Goal\nfix\n\n## Acceptance criteria\n- the login works'

async function claimed(factory: object = {}) {
  ghReset()
  const l = await h.line('held', { ...seats(1), ...factory })
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // the line writes its tracker
  await l.enqueue('ENG-1', BODY)
  await l.reach('ENG-1', 'working')
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  await until(() => l.a.emits[0] ?? null, 10_000, "the builder's prompt")
  expect(l.a.sends[0]).toContain('factory_already')
  await l.c.call('factory.already', { token, ref: '#189', evidence: 'login.ts does it; its test passes' })
  l.a.emits.at(-1)!({ type: 'turn_complete', costUsd: 0.5 })
  const i = await until(() => (l.a.revs[0]?.sends.length ? l.a.revs[0] : null), 10_000, "the reviewer's prompt")
  return { ...l, token, i }
}
const verdict = (c: Awaited<ReturnType<typeof line>>['c'], i: Reviewer, pass: boolean) =>
  c.call('factory.verdict', {
    token: i.token,
    criteria: ids(i.sends[0]!).map((id) => ({ id, pass, evidence: `checked ${id}` })),
    notes: '',
  })

test('a pass ends the item in already: no PR, its ticket told what did it and moved to done', async () => {
  const { c, i, reach, list, tk } = await claimed()
  expect(i.sends[0]).toContain('done already and made no commits')
  expect(i.sends[0]).toContain('---\n#189\n')
  expect(i.sends[0]).toContain('login.ts does it')
  await verdict(c, i, true)
  i.emits.at(-1)!({ type: 'turn_complete' })
  const x = await reach('ENG-1', 'already')
  expect(x.why).toMatchObject({ code: 'already', args: { ref: '#189' } })
  expect((await list()).log.map((l) => l.to)).toEqual([
    'proposed',
    'queued',
    'working',
    'claimed',
    'reviewing',
    'already',
  ])
  await until(
    () => (tk.asks.some((a) => a.op === 'move' && a.args.state === 'done') ? true : null),
    10_000,
    'the ticket done',
  )
  expect(tk.asks.some((a) => a.op === 'comment' && a.args.text?.includes('was done already, by #189'))).toBe(true)
  expect(ghCalls().filter((l) => l.startsWith('pr '))).toEqual([])
})

test('a fail sends it back to work with the verdict, the claim gone; a later stall parks it as before', async () => {
  const { c, a, i, reach, item } = await claimed({ stallTurns: 1 })
  await verdict(c, i, false)
  i.emits.at(-1)!({ type: 'turn_complete' })
  await reach('ENG-1', 'working')
  const sent = await until(() => a.sends[1] ?? null, 10_000, 'the verdict to the builder')
  expect(sent).toContain('criteria not met')
  a.emits.at(-1)!({ type: 'turn_complete', costUsd: 0.5 }) // no change, no claim: a stall
  await reach('ENG-1', 'waiting-human')
  expect((await item('ENG-1')).why?.code).not.toBe('already')
})

test('refused from a chat that builds no item', async () => {
  const { c, i } = await claimed()
  await expect(c.call('factory.already', { token: i.token, ref: '#1', evidence: 'x' })).rejects.toThrow(
    'this chat builds no item now',
  )
})

test("without review seats the claim parks for the human, no PR; the human's Done already ends it", async () => {
  ghReset()
  const l = await h.line('held')
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' })
  await l.enqueue('ENG-1', BODY)
  await l.reach('ENG-1', 'working')
  const token = await until(() => l.a.tokens[0] ?? null, 10_000, "the builder's agent")
  await until(() => l.a.emits[0] ?? null, 10_000, "the builder's prompt")
  await l.c.call('factory.already', { token, ref: '#189', evidence: 'x' })
  l.a.emits.at(-1)!({ type: 'turn_complete', costUsd: 0.5 })
  expect((await l.reach('ENG-1', 'waiting-human')).why).toMatchObject({ code: 'already', args: { ref: '#189' } })
  expect(ghCalls().filter((x) => x.startsWith('pr '))).toEqual([])
  const resolve = (key: string) => l.c.call('factory.resolve', { project: l.p.id, key, to: 'already' })
  await l.enqueue('ENG-2', BODY)
  await expect(resolve('ENG-2')).rejects.toThrow() // not waiting on a claim
  await resolve('ENG-1')
  expect((await l.list()).log.filter((x) => x.to === 'already').map((x) => x.by)).toEqual(['the human'])
  await until(
    () => (l.tk.asks.some((a) => a.op === 'move' && a.args.state === 'done') ? true : null),
    10_000,
    'the ticket done',
  )
})
