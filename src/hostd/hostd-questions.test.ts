import { afterEach, expect, test } from 'bun:test'

import type { AdapterFactory, SessionEvent } from '../protocol.ts'
import { transcript } from './handoff.ts'
import { cleanup, temp, start, client, waitStatus, chat, types, manual, until } from './hostd-harness.ts'
import { idleLimits } from './sessions-turns.ts'

afterEach(cleanup)

test('a question waits for its answer; a secret answer is stored masked but reaches the agent', async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: '?' })
  await waitStatus(c, s.id, 'needs-approval')
  await expect(c.call('session.approve', { session: s.id, id: 't1', decision: 'allow' })).rejects.toThrow(
    /no pending approval/,
  )
  await c.call('session.answer', { session: s.id, id: 't1', answers: [['red'], ['S', 'XL'], ['hunter2']] })
  await waitStatus(c, s.id, 'idle')
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(types(es).filter((t) => t !== 'status')).toEqual([
    'user',
    'turn_start',
    'question',
    'answered',
    'assistant_text',
    'turn_end',
  ])
  expect(es.find((e) => e.type === 'answered')).toMatchObject({ answers: [['red'], ['S', 'XL'], ['•••']] })
  expect(es.find((e) => e.type === 'assistant_text')).toMatchObject({ text: '[["red"],["S","XL"],["hunter2"]]' }) // the fake echoes what it got
  await expect(c.call('session.answer', { session: s.id, id: 't1', answers: null })).rejects.toThrow(
    /no pending question/,
  )
})

test('answers not fitting the questions are refused; the question stays pending', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'question', id: 'q0', questions: [] }) // nothing to answer: declined, not shown
  m.emit({ type: 'question', id: 'q9', questions: [{ text: '?', options: [] }] })
  m.emit({
    type: 'question',
    id: 'q1',
    questions: [
      { text: 'pick', options: [{ label: 'a' }, { label: 'b' }] },
      { text: 'why', options: [{ label: 'x' }], custom: true, multi: true },
    ],
  })
  await waitStatus(c, s.id, 'needs-approval')
  expect(m.seen.answered).toEqual([
    ['q0', null],
    ['q9', null],
  ])
  for (const answers of [
    [['a']],
    [['a', 'b'], ['x']],
    [['c'], ['x']],
    [['a'], [1]],
    'x',
    [[], ['x']],
    [['a'], []],
    [['a'], ['p', 'q']],
    [['a'], ['x', 'x']],
    [['a'], ['']],
    [, ['x']],
  ]) {
    await expect(c.call('session.answer', { session: s.id, id: 'q1', answers })).rejects.toThrow(/answers/)
  }
  await c.call('session.answer', { session: s.id, id: 'q1', answers: [['b'], ['x', 'because']] })
  expect(m.seen.answered.at(-1)).toEqual(['q1', [['b'], ['x', 'because']]])
})

test('an interrupt declines a pending question; answering it afterwards is refused', async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: '?' })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.interrupt', { session: s.id })
  await waitStatus(c, s.id, 'idle')
  await expect(c.call('session.answer', { session: s.id, id: 't1', answers: null })).rejects.toThrow(
    /no pending question/,
  )
})

test('the handoff transcript gives the question and its answers', () => {
  const t = transcript([
    {
      type: 'question',
      id: 'q',
      questions: [
        { text: 'Which color?\nmore', options: [] },
        { text: 'Size?', options: [] },
      ],
    },
    { type: 'answered', id: 'q', answers: [['red'], ['S', 'M'], ['•••']] },
    { type: 'question', id: 'q2', questions: [{ text: 'Again?', options: [] }] },
    { type: 'answered', id: 'q2', answers: null },
  ])
  expect(t).toContain('[question: Which color?; Size?]')
  expect(t).toContain('[answered: red; S, M; •••]')
  expect(t).toContain('[answered: declined]')
})

test('a secret answer the agent repeats is redacted from what it says next', async () => {
  const c = await client((await start(await temp())).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.send', { session: s.id, text: '?' })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.answer', { session: s.id, id: 't1', answers: [['red'], ['S'], ['correct-horse-battery']] })
  await waitStatus(c, s.id, 'idle')
  const es = await c.call<SessionEvent[]>('session.events', { session: s.id, since: 0 })
  expect(JSON.stringify(es)).not.toContain('correct-horse-battery')
})

test("a secret answer stays redacted after the agent's idle stop and resume", async () => {
  const saved = { ...idleLimits }
  Object.assign(idleLimits, { idleMs: 100, sweepMs: 20 })
  try {
    const m = manual()
    let stops = 0
    const f: AdapterFactory = async (o) => {
      const a = await m.factory(o)
      return { ...a, stop: async () => (stops++, a.stop()) }
    }
    const c = await client((await start(await temp(), f)).path)
    const s = await chat(c, await temp(), 'folder')
    await c.call('session.send', { session: s.id, text: 'hi' })
    m.emit({ type: 'question', id: 'q1', questions: [{ text: 'pin?', options: [], custom: true, secret: true }] })
    await waitStatus(c, s.id, 'needs-approval')
    await c.call('session.answer', { session: s.id, id: 'q1', answers: [['4821-7753']] })
    m.emit({ type: 'turn_complete' })
    await waitStatus(c, s.id, 'idle')
    await until(() => stops === 1, 5000, 'the idle stop')
    await c.call('session.send', { session: s.id, text: 'again' })
    expect(m.seen.starts.length).toBe(2) // a new adapter, resumed
    m.emit({ type: 'assistant_text', text: 'your pin was 4821-7753' })
    m.emit({ type: 'turn_complete' })
    await waitStatus(c, s.id, 'idle')
    expect(JSON.stringify(await c.call('session.events', { session: s.id, since: 0 }))).not.toContain('4821-7753')
  } finally {
    Object.assign(idleLimits, saved)
  }
})

test('a secret answer is redacted from tool output already streaming', async () => {
  const m = manual()
  const c = await client((await start(await temp(), m.factory)).path)
  const s = await chat(c, await temp(), 'folder')
  await c.call('session.events', { session: s.id, since: 0 }) // subscribes to output
  await c.call('session.send', { session: s.id, text: 'hi' })
  m.emit({ type: 'tool_call', id: 'r1', name: 'Bash', input: { command: 'x' } })
  m.emit({ type: 'output', id: 'r1', chunk: 'ready\n' }) // the stream opens before the secret exists
  m.emit({ type: 'question', id: 'q1', questions: [{ text: 'token?', options: [], custom: true, secret: true }] })
  await waitStatus(c, s.id, 'needs-approval')
  await c.call('session.answer', { session: s.id, id: 'q1', answers: [['correct-horse-battery']] })
  m.emit({ type: 'output', id: 'r1', chunk: 'correct-horse-battery\n' })
  await until(
    () => c.notes.some((n) => n.method === 'output' && n.params.tail.includes('${secret:')),
    3000,
    'the redacted tail',
  )
  expect(JSON.stringify(c.notes)).not.toContain('correct-horse-battery')
})
