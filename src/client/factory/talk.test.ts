import { afterEach, expect, test } from 'bun:test'

import { asProjectId } from '../../protocol/ids.ts'
import { createMockClient } from '../mock.ts'
import { resetStore, state } from '../store.ts'
import { doAct } from './act.ts'
import { shownNeed } from './lane.ts'
import { lineAct, readTalk } from './line-talk.ts'
import { dialogueOf } from './talk.ts'

afterEach(resetStore)

// The words come from the mock's factory.talk (hostd's shape). A dialogue that hides a word, shows an open matter twice
// or puts a verdict under a wrong round makes the human rule on the wrong thing.
test('the dialogue of a disputed ticket: rounds in order, a late finding told, the open dispute left to its card', async () => {
  const { call } = createMockClient(),
    p = { project: asProjectId('p1'), key: 'ENG-167' }
  const item = async () => (await call('local', 'factory.list', {})).items.find((x) => x.key === p.key)!
  const read = async (need: boolean) => {
    const i = await item()
    return dialogueOf(await call('local', 'factory.talk', p), i, need ? shownNeed(i) : undefined)
  }
  const said = (d: Awaited<ReturnType<typeof read>>) =>
    d.runs[0]!.rows.map((r) =>
      'round' in r
        ? `= ${r.round}`
        : [r.who, r.mark?.map(([x]) => x).join(''), r.crits?.length].filter(Boolean).join(' | '),
    )
  const d = await read(true)
  expect(said(d)).toEqual([
    'Builder → You',
    'You → Builder',
    'Builder',
    '= 1',
    'Seat 1 · Codex | ✕ Failed c2, c3 | 2',
    'Seat 2 · Claude Code | ✕ Failed c3 | 1',
    'Builder',
    '= 2',
    'Seat 1 · Codex | ✕ Failed c2 | 1',
    'Seat 2 · Claude Code | ✓ Passed',
    'Builder',
    '= 3',
    'Seat 1 · Codex | ✕ Failed c2 | 1',
    'Seat 2 · Claude Code | ✓ Passed',
  ])
  expect(said(await read(false)).at(-1)).toBe('Builder | Disputes c2') // no card beside it: the thread's own row
  expect(d.rounds?.rows.map((r) => [...r.cells, r.builder].map((c) => c?.mark[0] ?? null))).toEqual([
    ['✕ Failed c2, c3', '✕ Failed c3', 'legacy_id is back in the header, and a test covers it.'],
    ['✕ Failed c2', '✓ Passed', 'The writer now sends rows in batches.'],
    ['✕ Failed c2', '✓ Passed', 'Disputes c2'],
  ])
  // a finding first made in a later round is told as new
  const i = await item(),
    words = await call('local', 'factory.talk', p),
    late = words.map((x) =>
      x.kind === 'verdict' && x.round === 3 && x.seat === 1
        ? { ...x, pass: false, criteria: x.criteria.map((c) => ({ ...c, pass: c.id !== 'c4' })) }
        : x,
    )
  expect(said(dialogueOf(late, i, shownNeed(i))).at(-1)).toBe('Seat 2 · Claude Code | ✕ New finding · c4 | 1')
  // ruled: the dispute is a row again, its ruling under it
  await doAct(call, 'local', i, { do: 'keep', note: 'It is in the ticket.' })
  expect(said(await read(true)).slice(-2)).toEqual(['Builder | Disputes c2', 'You | c2 stays'])
})

// DD-259: the refusal said that the foreman changed, so the human read the wrong thing again before they decided.
test('a stale step of the foreman’s answer names its task, a stale order the foreman', async () => {
  const { call, hosts } = createMockClient(),
    answer = async () => (await readTalk(call, ['local'])).lines.at(-1)!
  state.hosts = hosts()
  await call('local', 'factory.enqueue', { project: asProjectId('p1'), key: 'ENG-142' }) // two queued: one can go first
  await call('local', 'factory.chat_ask', { text: 'remember: no releases' })
  const drawn = await answer(),
    { title, project, key } = drawn.acts.find((a) => a.do === 'first')!
  const press = (a: Parameters<typeof lineAct>[3], on = drawn) =>
    lineAct(call, ['local'], on, a).then(String, (e: Error) => e.message.split(' changed')[0])
  const step = { do: 'first', project, key } as const
  await lineAct(call, ['local'], drawn, step)
  await lineAct(call, ['local'], drawn, { do: 'keep' })
  // pressed again on the answer as it was drawn, then as it is now, without the step
  expect([await press(step), await press(step, await answer())]).toEqual([title, key])
  expect([await press({ do: 'keep' }), await press({ do: 'leave' })]).toEqual(['Foreman', 'Foreman'])
})
