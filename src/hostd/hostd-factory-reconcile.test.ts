// The line kept as the tracker has it (factory-gate.ts intakePoll): an item not started whose ticket is done or
// canceled in the tracker leaves as done outside, its dependents' blocks cleared. Scripted agents, the tracker as a
// relaying client has it (hostd-harness tracker).
import { expect, test } from 'bun:test'

import { fakeGh, polls, until, shared } from './hostd-harness.ts'

fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts

test('a queued or proposed item whose ticket is done in the tracker leaves, done outside; its dependent is unblocked', async () => {
  const { tk, enqueue, item, list } = await h.line('hang', { wip: 1 })
  await enqueue('ENG-0') // working, hangs: holds the one place
  await until(async () => ((await item('ENG-0')).state === 'working' ? true : null), 10_000, 'ENG-0 working')
  await enqueue('ENG-1')
  await enqueue('ENG-2', 'x', { blockedBy: ['ENG-1'] })
  await enqueue('ENG-3', 'No kind.', { kind: null }) // not ready: proposed
  expect([(await item('ENG-1')).state, (await item('ENG-2')).blocked, (await item('ENG-3')).state]).toEqual([
    'queued',
    true,
    'proposed',
  ])
  tk.put('ENG-1', 'x', { category: 'done', state: 'Done' })
  tk.put('ENG-2', 'x', { blockedBy: [{ key: 'ENG-1', state: 'Done', category: 'done' }] })
  tk.put('ENG-3', 'No kind.', { kind: null, category: 'canceled', state: 'Canceled' })
  const left = (key: string, reason: string) =>
    until(
      async () => ((await item(key)).state === 'dropped' && (await item(key)).reason === reason ? true : null),
      10_000,
      `${key} ${reason}`,
    )
  await left('ENG-1', 'done outside')
  await left('ENG-3', 'canceled outside')
  await until(async () => ((await item('ENG-2')).blocked === false ? true : null), 10_000, 'ENG-2 unblocked')
  expect((await item('ENG-0')).state).toBe('working') // started: the line's, not the tracker's
  expect((await list()).log.some((x) => x.key === 'ENG-2' && x.reason === 'blockers cleared: ENG-1')).toBe(true)
}, 30_000)

test("one started then queued again is the human's: never dropped by its ticket; a deferred one is", async () => {
  const { c, p, tk, enqueue, item } = await h.line('hang', { wip: 1 })
  await enqueue('ENG-1')
  await until(async () => ((await item('ENG-1')).state === 'working' ? true : null), 10_000, 'ENG-1 working')
  await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
  await c.call('factory.halt', { project: p.id, on: true }) // queued again stays queued
  await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'queued' })
  tk.put('ENG-1', 'x', { category: 'done', state: 'Done' })
  await enqueue('ENG-2', 'No kind.', { kind: null }) // proposed
  await c.call('factory.gate', { project: p.id, key: 'ENG-2', verdict: 'defer' })
  tk.put('ENG-2', 'No kind.', { kind: null, category: 'done', state: 'Done' })
  await until(async () => ((await item('ENG-2')).reason === 'done outside' ? true : null), 10_000, 'ENG-2 done outside')
  await polls(3) // three more polls
  expect((await item('ENG-1')).state).toBe('queued')
}, 30_000)
