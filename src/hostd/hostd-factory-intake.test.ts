// The entry criterion (protocol.ts FactoryFact) for every source, and [factory.intake]: a ticket in the intake status
// enters the gate by itself (proposed, source tracker:<status>); a fact failed: it waits with "not ready: <fact>: <what
// to fix>" on its status, checked again when its ticket changes or the human puts it on. Scripted agents, the tracker as
// a relaying client has it (hostd-harness tracker), strict: a key never put is no ticket of the mapping.
import { expect, test } from 'bun:test'

import { fakeGh, polls, ticketAt, until, shared } from './hostd-harness.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

const READY = { category: 'todo', state: 'Ready' } as const
const rig = async (factory: object = {}) => {
  const l = await h.line('hang', factory)
  l.tk.strict = true
  await l.c.call('project.setTrust', { project: l.p.id, mode: 'trusted' }) // its status comments are writes
  const why = (key: string, reason: string) =>
    until(async () => ((await l.item(key))?.reason === reason ? l.item(key) : null), 10_000, `${key}: ${reason}`)
  const status = (key: string) =>
    l.tk.asks.filter((x) => x.op === 'comment' && x.args.key === key).at(-1)?.args.text ?? ''
  return { ...l, why, status }
}

test('intake: each failed fact waits proposed with its reason on its ticket; all met goes to the gate; outside the status or the mapping, nothing', async () => {
  const { tk, why, item, list, status, enqueue } = await rig({ intake: { status: 'ready' } })
  await enqueue('ENG-9', 'on the line already') // E6: the human's, then moved to the intake status
  tk.put('ENG-9', 'on the line already', READY)
  tk.put('ENG-1', 'All good.', READY)
  tk.put('ENG-2', 'No criteria.', { ...READY, criteria: null })
  tk.put('ENG-3', 'No kind.', { ...READY, kind: null })
  tk.put('ENG-4', 'Odd kind.', { ...READY, kind: 'chore' })
  tk.put('ENG-5', 'An epic.', { ...READY, children: ['ENG-50'] })
  tk.put('ENG-6', 'Closed.', { category: 'done', state: 'Ready' })
  tk.put('ENG-7', 'Waits.', { ...READY, blockedBy: [{ key: 'ENG-70', state: 'In Progress', category: 'started' }] })
  tk.put('ENG-8', 'Another status.')
  tk.listed.push(ticketAt('OPS-1', READY)) // listed, but no ticket of the repo's mapping
  expect(await why('ENG-1', 'no auto rule matches')).toMatchObject({ state: 'proposed', source: 'tracker:ready' })
  expect(
    (
      await why(
        'ENG-2',
        'not ready: criteria: ENG-2 has no list under an "Acceptance criteria" heading in its description: add its criteria',
      )
    ).state,
  ).toBe('proposed')
  await why('ENG-3', 'not ready: kind: ENG-3 has no "Kind: <name>" line in its description: add one')
  await until(
    async () =>
      (await item('ENG-4'))?.reason?.startsWith("not ready: kind: ENG-4's Kind must be one of code, research"),
    10_000,
    "ENG-4's kind",
  ) // intake reads the listing's tickets one by one: ENG-4 may come after ENG-3 is seen
  await why('ENG-5', 'not ready: epic: ENG-5 is an epic: go puts its open tickets on, each on its own')
  // A closed ticket: its wait is journaled, then a poll's sync drops it (done outside), so its reason may be gone.
  await until(
    async () =>
      (await list()).log.some(
        (l) =>
          l.key === 'ENG-6'
          && l.reason === 'not ready: open: ENG-6 is Ready in the tracker: only an open ticket goes on the line',
      ) || null,
    10_000,
    "ENG-6's wait",
  )
  expect(await why('ENG-7', 'no auto rule matches')).toMatchObject({
    state: 'proposed',
    blocked: true,
    blockedBy: ['ENG-70'],
  }) // open blockers only: taken in
  await until(
    () => status('ENG-2').includes('not ready: criteria: ENG-2 has no list') || null,
    10_000,
    "ENG-2's status",
  )
  expect(status('ENG-2')).toContain('State: proposed')
  expect(status('ENG-1')).toBe('') // at the gate, nothing to fix
  const keys = (await list()).items.map((i) => i.key)
  expect([keys.includes('ENG-8'), keys.includes('OPS-1'), (await item('ENG-9')).source]).toEqual([
    false,
    false,
    'human',
  ])
}, 30_000)

test("re-entry: a not-ready ticket edited goes back to the gate; the human's enqueue of one waits with why, and once its ticket is fixed goes to the line", async () => {
  const { c, p, tk, why, list } = await rig({ intake: { status: 'Ready' }, auto: [{ from: 'agent' }] })
  await c.call('factory.halt', { project: p.id, on: true }) // queued stays queued: the test reads it there
  tk.put('ENG-1', 'No criteria.', { ...READY, criteria: null })
  tk.put('ENG-2', 'No kind.', { ...READY, kind: null })
  await why(
    'ENG-1',
    'not ready: criteria: ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria',
  )
  await why('ENG-2', 'not ready: kind: ENG-2 has no "Kind: <name>" line in its description: add one')
  tk.put('ENG-1', 'Now with criteria.', READY) // updatedAt moves
  expect(await why('ENG-1', 'no auto rule matches')).toMatchObject({
    state: 'proposed',
    prompt: expect.stringContaining('Now with criteria.'),
  }) // a rule for agents, none for the tracker
  expect((await list()).log.some((l) => l.key === 'ENG-1' && l.reason === 'ready: back to the gate')).toBe(true)
  const r = await c.call<{ items: { state: string; reason: string }[] }>('factory.enqueue', {
    project: p.id,
    key: 'ENG-2',
  })
  expect(r.items[0]).toMatchObject({
    state: 'proposed',
    reason: expect.stringMatching(/^not ready: kind: ENG-2 has no "Kind: <name>" line/),
  })
  tk.put('ENG-2', 'Kind: code\n\nFixed.', READY)
  expect(await why('ENG-2', null as never)).toMatchObject({ state: 'queued', source: 'tracker:Ready' }) // its source kept; the go the human's
  expect(
    (await list()).log.some((l) => l.key === 'ENG-2' && l.to === 'queued' && l.reason === 'ready: by the human'),
  ).toBe(true)
}, 30_000)

test("the human's enqueue of a ticket failing a fact: proposed, the reason returned and on its status; an edit re-checks it, then queued", async () => {
  const { c, p, tk, why, status, enqueue, list } = await rig()
  await c.call('factory.halt', { project: p.id, on: true })
  const it = await enqueue('ENG-1', 'No criteria yet.', { criteria: null })
  expect(it).toMatchObject({
    state: 'proposed',
    source: 'human',
    reason:
      'not ready: criteria: ENG-1 has no list under an "Acceptance criteria" heading in its description: add its criteria',
  })
  await until(
    () => status('ENG-1').includes('not ready: criteria: ENG-1 has no list') || null,
    10_000,
    "ENG-1's status",
  )
  expect(status('ENG-1')).toContain('State: proposed')
  tk.put('ENG-1', 'Now with criteria.') // updatedAt moves
  expect(await why('ENG-1', null as never)).toMatchObject({
    state: 'queued',
    prompt: expect.stringContaining('Now with criteria.'),
  })
  expect((await list()).log.filter((l) => l.key === 'ENG-1').map((l) => l.to)).toEqual([
    'proposed',
    'proposed',
    'queued',
  ])
}, 30_000)

test("the gate's clarify writes not ready to the ticket; only an edit of it returns it to the gate", async () => {
  const { c, p, tk, why, status } = await rig({ intake: { status: 'Ready' } })
  tk.put('ENG-1', 'Unclear.', READY)
  await why('ENG-1', 'no auto rule matches')
  await c.call('factory.gate', { project: p.id, key: 'ENG-1', verdict: 'clarify', note: 'which screen?' })
  await until(
    () => status('ENG-1').includes('not ready: clarify: which screen?') || null,
    10_000,
    'the clarify on its status',
  )
  tk.put('ENG-1', 'Unclear.', READY) // updatedAt alone (as a comment moves it): no edit, it stays
  await polls(4)
  await why('ENG-1', 'clarify: which screen?')
  tk.put('ENG-1', 'The settings screen.', READY)
  await why('ENG-1', 'no auto rule matches')
}, 30_000)

test("an owner's rule for the tracker lets an intake ticket go by itself", async () => {
  const { c, p, tk, why } = await rig({ intake: { status: 'Ready' }, auto: [{ from: 'tracker' }] })
  await c.call('factory.halt', { project: p.id, on: true })
  tk.put('ENG-1', 'Clear.', READY)
  expect(await why('ENG-1', 'go by rule 1')).toMatchObject({ state: 'queued', source: 'tracker:Ready' })
}, 30_000)

test('a tracker outage enqueues nothing; once it answers, the ticket enters', async () => {
  const { tk, list, why } = await rig({ intake: { status: 'Ready' } })
  tk.listFail = 'linear: 503'
  tk.put('ENG-1', 'x', READY)
  await polls(5)
  expect((await list()).items).toEqual([])
  tk.listFail = null
  await why('ENG-1', 'no auto rule matches')
}, 30_000)

test("the human's go on an epic at the gate: its open tickets go on, each on its own, and the epic leaves the gate", async () => {
  const { c, p, tk, why, item } = await rig({ intake: { status: 'ready' } })
  await c.call('factory.halt', { project: p.id, on: true }) // queued stays queued
  tk.put('ENG-50', 'A child.', { category: 'started', state: 'In Progress' }) // outside the intake status: the epic's go alone puts it on
  tk.put('ENG-5', 'An epic.', { ...READY, children: ['ENG-50'] })
  await why('ENG-5', 'not ready: epic: ENG-5 is an epic: go puts its open tickets on, each on its own')
  expect(await c.call('factory.gate', { project: p.id, key: 'ENG-5', verdict: 'go' })).toMatchObject({
    state: 'dropped',
    reason: 'split into its tickets: ENG-50',
  })
  expect((await item('ENG-50')).state).toBe('queued')
}, 30_000)
