// The factory line's watchdog and Needs you (factory.ts watchOf, ask, outage, factory.stop): on scripted agents.
import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { AGENT_METHODS, type FactoryItem, type FactoryMetrics, type Session } from '../protocol.ts'
import { openDb } from './db.ts'
import { git } from './git.ts'
import {
  agent,
  allBack,
  aTick,
  cleanup,
  client,
  commit,
  fakeGh,
  putOut,
  start,
  until,
  seats,
  shared,
} from './hostd-harness.ts'

const { ghReset } = fakeGh()
const h = shared() // after fakeGh: its gh on PATH before this hostd starts
const OVERLOADED = 'claude: API Error: 529 overloaded'

// The item's chat started and its first turn under way (held: the test ends it).
const held = async (o: object = {}, key = 'ENG-1') => {
  const l = await h.line('held', o)
  await l.c.call('factory.enqueue', { project: l.p.id, key })
  await until(() => (l.a.emits.length ? true : null), 10_000, 'its prompt')
  return { ...l, it: await l.item(key) }
}
const watched = (item: (k: string) => Promise<FactoryItem>, f: (w: string | null) => boolean) =>
  until(async () => ((x) => (f(x.watch) ? x : null))(await item('ENG-1')), 10_000, 'the watch note')

test('the same tool call again and again gets a repeats note; another call clears it', async () => {
  const { a, item, list } = await held({ watch: { repeats: 3 } })
  for (let i = 0; i < 3; i++) a.emits[0]!({ type: 'tool_call', id: `t${i}`, name: 'Bash', input: { command: 'ls' } })
  expect((await watched(item, (w) => w !== null)).watch).toBe('repeats Bash ×3')
  expect((await list()).log.at(-1)!.reason).toBe('watch: repeats Bash ×3')
  // text leaves the run of calls as it is (actAfter): only another call ends it
  a.emits[0]!({ type: 'tool_call', id: 't3', name: 'Bash', input: { command: 'pwd' } })
  expect((await watched(item, (w) => w === null)).state).toBe('working')
})

test("the builder's question keeps the item working, shows as ask; the answer clears it, is logged, and the item goes on", async () => {
  ghReset()
  const { a, c, item, list, reach, it } = await held()
  const questions = [{ text: 'Which DB?', options: [{ label: 'sqlite' }, { label: 'postgres' }] }]
  a.emits[0]!({ type: 'question', id: 'q1', questions })
  const asked = await until(async () => ((x) => (x.ask ? x : null))(await item('ENG-1')), 10_000, 'the ask')
  expect(asked.ask).toMatchObject({ id: 'q1', questions })
  await aTick() // a tick past it
  expect((await item('ENG-1')).state).toBe('working')
  await c.call('session.answer', { session: it.session, id: 'q1', answers: [['sqlite']] })
  expect(a.answers).toEqual([['q1', [['sqlite']]]])
  await until(async () => ((await item('ENG-1')).ask === null ? true : null), 10_000, 'the ask cleared')
  expect((await list()).log.at(-1)).toMatchObject({
    from: 'working',
    to: 'working',
    reason: 'question answered after 0m',
  })
  const ws = (await c.call<Session[]>('session.list'))[0]!.workspace
  writeFileSync(join(ws.dir, 'db.txt'), 'sqlite\n')
  await git(ws.dir, ['add', '.'])
  await commit(ws.dir, 'sqlite')
  a.emits[0]!({ type: 'turn_complete' })
  await reach('ENG-1', 'pr')
  expect((await list()).log.map((l) => l.to)).toContain('claimed')
}, 20_000)

test('two pending questions: ask shows the oldest; answering the newer keeps it and the item working', async () => {
  const { a, c, item, list, it } = await held()
  const q = (id: string) => ({ type: 'question' as const, id, questions: [{ text: id, options: [{ label: 'y' }] }] })
  a.emits[0]!(q('q1'))
  a.emits[0]!(q('q2'))
  await until(async () => ((await item('ENG-1')).ask?.id === 'q1' ? true : null), 10_000, 'the oldest ask')
  await c.call('session.answer', { session: it.session, id: 'q2', answers: [['y']] })
  await aTick()
  expect(await item('ENG-1')).toMatchObject({ state: 'working', ask: { id: 'q1' } })
  await c.call('session.answer', { session: it.session, id: 'q1', answers: null })
  await until(async () => ((await item('ENG-1')).ask === null ? true : null), 10_000, 'no ask')
  expect((await list()).log.filter((l) => l.reason?.startsWith('question ')).map((l) => l.reason)).toEqual([
    'question asked',
    'question asked',
    'question answered after 0m',
    'question declined after 0m',
  ])
  expect((await item('ENG-1')).state).toBe('working')
}, 20_000)

test("a secret answer repeated in a later question is redacted in the item's ask", async () => {
  const { a, c, item, it } = await held()
  a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: 'token?', options: [], custom: true, secret: true }] })
  await until(async () => ((await item('ENG-1')).ask?.id === 'q1' ? true : null), 10_000, 'the ask')
  await c.call('session.answer', { session: it.session, id: 'q1', answers: [['correct-horse-battery']] })
  a.emits[0]!({
    type: 'question',
    id: 'q2',
    questions: [{ text: 'is correct-horse-battery right?', options: [{ label: 'y' }] }],
  })
  const asked = await until(
    async () => ((x) => (x.ask?.id === 'q2' ? x : null))(await item('ENG-1')),
    10_000,
    'the second ask',
  )
  expect(asked.ask!.questions[0]!.text).toContain('${secret:')
  expect(JSON.stringify(await c.call('factory.list', {}))).not.toContain('correct-horse-battery')
}, 20_000)

test('stopped while its worktree is made: no chat, no prompt; queued again, it gets both', async () => {
  const { a, c, p, item, src } = await h.line('held')
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  // as soon as start has moved it: it is then in workspaceCreate
  const it = await until(
    () =>
      c
        .call<FactoryItem>('factory.stop', { project: p.id, key: 'ENG-1' })
        .catch((e) => (String(e.message).includes('is queued') ? null : Promise.reject(e))),
    10_000,
    'working',
  )
  expect([it.state, it.workspace, it.session]).toEqual(['waiting-human', null, null])
  const made = () =>
    git(src, ['worktree', 'list', '--porcelain']).then((x) => (x.split('\n\n').length > 1 ? true : null))
  await until(made, 10_000, 'the worktree') // start goes on past it, to its stop check
  await aTick()
  expect([a.sends.length, (await c.call<Session[]>('session.list')).length, (await item('ENG-1')).state]).toEqual([
    0,
    0,
    'waiting-human',
  ])
  await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'queued' })
  await until(() => (a.sends.length ? true : null), 10_000, 'its prompt')
  expect(a.sends[0]).toEndWith(
    '---\nENG-1: do it\n\nhttps://tracker.test/ENG-1\n\nKind: code\n\nx\n\n## Acceptance criteria\n- ok',
  ) // the task after the instruction (P10)
}, 20_000)

test('an approval request still parks, a question pending or not', async () => {
  const { a, item, reach } = await held()
  a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
  await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
  a.emits[0]!({ type: 'approval_request', id: 'p1', tool: 'Bash', input: {} })
  expect((await reach('ENG-1', 'waiting-human')).reason).toBe('chat needs-approval')
})

test('a turn failed at the provider: only its cost counts, the item waits (a restart too), then its chat is told to carry on', async () => {
  h.alone() // it stops its hostd: one of its own
  const one = await held({ retries: 0, stallTurns: 1 })
  one.a.emits[0]!({ type: 'error', message: OVERLOADED })
  one.a.emits[0]!({ type: 'turn_complete', costUsd: 0.5 })
  const w = await until(async () => ((x) => (x.waitUntil ? x : null))(await one.item('ENG-1')), 10_000, 'the wait')
  expect([w.state, w.turns, w.attempts, w.costUsd, w.reason]).toEqual([
    'working',
    0,
    0,
    0.5,
    `provider: ${OVERLOADED}; waiting`,
  ])
  expect(w.waitUntil! - Date.now()).toBeGreaterThan(4 * 60_000)
  expect(openDb(one.home).raw.query('SELECT stall FROM factory_items').get()).toEqual({ stall: 0 })
  await aTick() // a tick past it: not judged (retries 0 would park it), nothing sent
  expect([(await one.item('ENG-1')).state, one.a.sends.length]).toEqual(['working', 1])
  one.c.close()
  await one.s.stop()

  const a = agent('held')
  const c = await client((await start(one.home, a.factory)).path)
  const item = async () => (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!
  await aTick()
  expect([(await item()).state, (await item()).waitUntil, a.sends.length]).toEqual(['working', w.waitUntil, 0])
  openDb(one.home).raw.run('UPDATE factory_items SET wait_until = 1') // the wait over, the provider back
  allBack(one.home)
  await until(() => (a.sends.length ? true : null), 10_000, 'the carry-on')
  expect(a.sends[0]).toBe(`duckdock factory: the provider was out (${OVERLOADED}). Carry on with the task.`)
  expect([(await item()).state, (await item()).waitUntil]).toEqual(['working', null])
}, 30_000)

test("factory.stop parks a working item and interrupts its chat; the interrupted turn's end moves nothing; no agent may call it", async () => {
  expect(AGENT_METHODS).not.toContain('factory.stop')
  const { a, c, p, item, list } = await held()
  await expect(c.call('factory.stop', { project: p.id, key: 'ENG-2' })).rejects.toThrow('no factory item ENG-2')
  const it = await c.call<FactoryItem>('factory.stop', { project: p.id, key: 'eng-1' })
  expect([it.state, it.reason, a.interrupts()]).toEqual(['waiting-human', 'stopped by the human', 1])
  a.emits[0]!({ type: 'turn_complete' })
  await aTick()
  expect(await item('ENG-1')).toMatchObject({
    state: 'waiting-human',
    reason: 'stopped by the human',
    turns: 0,
    attempts: 0,
  })
  expect((await list()).log.map((l) => l.to)).toEqual(['proposed', 'queued', 'working', 'waiting-human'])
  await expect(c.call('factory.stop', { project: p.id, key: 'ENG-1' })).rejects.toThrow(
    'only a working, claimed or reviewing item is stopped',
  )
}, 20_000)

test("a reviewer turn failed at the provider: not counted, the round's prompt sent again once the wait is over", async () => {
  const { c, p, a, item, home } = await h.line('commit', { ...seats(1) })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' })
  const i = await until(() => (a.revs[0]?.sends.length ? a.revs[0] : null), 10_000, "the reviewer's prompt")
  const turns = (await item('ENG-1')).turns
  putOut(home, p.id) // no fallback
  i.emits[0]!({ type: 'error', message: 'codex: rate limit reached' })
  i.emits[0]!({ type: 'turn_complete', costUsd: 0.25 })
  const w = await until(async () => ((x) => (x.waitUntil ? x : null))(await item('ENG-1')), 10_000, 'the wait')
  expect([w.state, w.turns]).toEqual(['reviewing', turns])
  await aTick()
  expect(i.sends).toHaveLength(1)
  openDb(home).raw.run('UPDATE factory_items SET wait_until = 1')
  allBack(home)
  await until(() => (i.sends.length > 1 ? true : null), 10_000, 'the prompt again')
  expect(i.sends[1]).toBe(i.sends[0]!)
  expect((await item('ENG-1')).waitUntil).toBeNull()
}, 20_000)

test('a question pending when hostd stops: it waits on across the restart, and its wait counts', async () => {
  h.alone() // it stops its hostd: one of its own
  const one = await held()
  one.a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
  await until(async () => ((await one.item('ENG-1')).ask ? true : null), 10_000, 'the ask')
  one.c.close()
  await one.s.stop()
  openDb(one.home).raw.run(`UPDATE factory_log SET ts = ts - ${30 * 60_000} WHERE reason = 'question asked'`) // asked 30 minutes ago
  const b = agent('held')
  const c = await client((await start(one.home, b.factory)).path)
  const first = async () => (await c.call<{ items: FactoryItem[] }>('factory.list', {})).items[0]!
  const { log } = await c.call<{ log: { reason: string | null }[] }>('factory.list', {})
  expect(log.filter((l) => l.reason?.startsWith('question ')).map((l) => l.reason)).toEqual(['question asked'])
  expect((await first()).ask?.id).toBe('q1')
  expect((await c.call<FactoryMetrics[]>('factory.metrics', {}))[0]!.humanMin).toBe(30)
  // answered: the resumed builder gets it as its next message, and works on
  await c.call('session.answer', { session: (await first()).session!, id: 'q1', answers: [['y']] })
  await until(() => (b.sends.length ? true : null), 10_000, 'the answer to the builder')
  expect(b.sends).toEqual(['?\ny'])
  await aTick()
  expect([(await first()).state, (await first()).ask]).toEqual(['working', null])
}, 30_000)

test("a stopped item's builder turn that ends after the stop still counts its dollars, nothing else", async () => {
  const { a, c, p, item, home } = await held()
  await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
  a.emits[0]!({ type: 'turn_complete', costUsd: 4 })
  await until(async () => ((await item('ENG-1')).costUsd === 4 ? true : null), 10_000, 'its dollars')
  expect([
    (await item('ENG-1')).state,
    (await item('ENG-1')).turns,
    openDb(home).raw.query('SELECT spent FROM factory_items').get(),
  ]).toEqual(['waiting-human', 0, { spent: 4 }])
}, 20_000)

test('a question its turn ended under (no answer): its wait ends then', async () => {
  const { a, item, list } = await held()
  a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
  await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
  a.emits[0]!({ type: 'turn_complete' })
  await until(
    async () => ((await list()).log.some((l) => l.reason === 'question dropped (turn ended)') ? true : null),
    10_000,
    'the wait ended',
  )
}, 20_000)

test("a turn's dollars go to the run whose chat it is, whatever it does now: stopped and dropped, then enqueued again over", async () => {
  const { a, c, p, item, home, it } = await held()
  await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
  await c.call('factory.resolve', { project: p.id, key: 'ENG-1', to: 'dropped' })
  a.emits[0]!({ type: 'turn_complete', costUsd: 4 }) // the stopped turn ends late (its end checkpoint)
  await until(async () => ((await item('ENG-1')).costUsd === 4 ? true : null), 10_000, 'its dollars')
  await c.call('factory.halt', { project: p.id, on: true })
  await c.call('factory.enqueue', { project: p.id, key: 'ENG-1' }) // run 1 goes to factory_runs
  await c.call('session.send', { session: it.session, text: 'one more thing' }) // the user, in run 1's chat
  await until(() => (a.emits.length > 1 ? true : null), 10_000, 'its turn')
  a.emits[1]!({ type: 'turn_complete', costUsd: 1 })
  const spent = () => openDb(home).raw.query('SELECT run, spent FROM factory_runs').get()
  await until(() => ((spent() as { spent: number })?.spent === 5 ? true : null), 10_000, "run 1's dollars")
  expect([spent(), (await item('ENG-1')).costUsd]).toEqual([{ run: 1, spent: 5 }, 0])
}, 30_000)

test("a question's wait ends with every way out: its chat removed, its item stopped", async () => {
  h.alone() // it stops its hostd: one of its own
  for (const out of ['remove', 'stop'] as const) {
    const { a, c, p, item, list, it, reach } = await held()
    a.emits[0]!({ type: 'question', id: 'q1', questions: [{ text: '?', options: [{ label: 'y' }] }] })
    await until(async () => ((await item('ENG-1')).ask ? true : null), 10_000, 'the ask')
    if (out === 'remove') await c.call('session.remove', { session: it.session })
    else await c.call('factory.stop', { project: p.id, key: 'ENG-1' })
    await reach('ENG-1', 'waiting-human')
    expect([
      (await item('ENG-1')).ask,
      (await list()).log.filter((l) => l.reason?.startsWith('question ')).map((l) => l.reason),
    ]).toEqual([null, ['question asked', 'question dropped (waiting-human)']])
    await cleanup()
  }
}, 40_000)
