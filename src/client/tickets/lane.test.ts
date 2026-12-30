import { expect, test } from 'bun:test'

import { type FactoryItem, type FactoryLog, type FactoryVerdict, type Session } from '../../protocol.ts'
import { asProjectId, asSessionId, asWorkspaceId } from '../../protocol/ids.ts'
import { factoryItem, stand } from '../factory/lane-fixture.ts'
import { cardsOf, chatLane, hasPr, taskOf } from './lane.ts'

const item = (o: Partial<FactoryItem> = {}): FactoryItem =>
  factoryItem(asProjectId('p1'), 'DD-29', 'build', 100, {
    prompt: 'DD-29: Flakes under load\n\nFix them.\n\n## Acceptance criteria\n- two runs green\n- no timeout above 5 s',
    workspace: asWorkspaceId('w1'),
    session: asSessionId('s2'),
    run: 2,
    ...o,
  })
const chat = (id: string, branch: string | null) =>
  ({
    id,
    kind: id === 's2' ? 'builder' : id === 'r9' ? 'reviewer' : 'chat',
    workspace: {
      projectId: 'p1',
      branch,
      ticket: branch?.startsWith('eng-')
        ? { key: 'ENG-7', tracker: 'linear' }
        : branch?.startsWith('dd-')
          ? { key: 'DD-29', tracker: 'jira' }
          : null,
    },
  }) as Pick<Session, 'id' | 'workspace' | 'kind'>
const log = (
  run: number,
  ts: number,
  from: FactoryLog['from'],
  to: FactoryLog['to'],
  reason: string | null = null,
): FactoryLog => ({
  project: asProjectId('p1'),
  key: 'DD-29',
  run,
  ts,
  from,
  to,
  reason,
  by: null,
})
const verdict = (run: number, pass: boolean[]): FactoryVerdict => ({
  run,
  round: 1,
  sha: '9c41d02aa',
  pass: pass.every(Boolean),
  notes: '',
  ts: 0,
  criteria: pass.map((p, n) => ({
    id: `c${n + 1}`,
    text: ['two runs green', 'no timeout above 5 s'][n]!,
    pass: p,
    evidence: p ? 'ok' : 'no test fails',
  })),
})

test('pin: a linked chat has one, its own item or none; a chat on no ticket has none', () => {
  const fl = { items: [item()], log: [log(2, 10, null, 'queued'), log(2, 11, 'queued', 'build')] }
  const l = chatLane(chat('s2', 'dd-29-flakes'), fl, null)!
  expect([l.pin.key, l.mine]).toEqual(['DD-29', true])
  expect(chatLane(chat('s9', 'main'), fl, null)).toBeNull()
  expect(chatLane(chat('s9', null), fl, null)).toBeNull()
  // the ticket's chat off the line (Start work): its pin, no item, the tracker's reading as the task
  const off = chatLane(chat('s9', 'eng-7-x'), fl, {
    title: 'Seven',
    body: '## Acceptance criteria\n- it works',
    read: 5,
  })!
  expect([off.pin.key, off.cards, off.task?.criteria]).toEqual(['ENG-7', [], [{ text: 'it works' }]])
})

test("cards: only this chat's run; another run's events are not shown", () => {
  const i = item({ ...stand('review'), verdict: verdict(2, [true, false]) })
  const l = [
    log(1, 1, 'review', 'build', 'check failed: exit 1'),
    log(1, 2, 'review', 'pr', 'https://github.com/me/x/pull/1'),
    log(1, 3, 'pr', 'closed'),
    log(2, 10, 'queued', 'build'),
    log(2, 11, 'check', 'build', 'check failed: exit 2'),
    log(2, 12, 'review', 'build', 'review failed: c2'),
    log(2, 13, 'check', 'hold', 'protected paths changed: src/protocol.ts'),
    log(2, 14, 'hold', 'hold', 'to PR by the human'),
    log(2, 15, 'hold', 'hold', 'to PR by the human'), // notes, no new park
    { ...log(2, 16, 'review', 'pr', 'https://github.com/me/x/pull/9'), key: 'DD-30' }, // another key
  ]
  const cs = cardsOf(i, l)
  expect(cs.map((c) => c.k)).toEqual(['check', 'reviewers', 'parked'])
  expect(cs[0]).toMatchObject({ why: 'check failed: exit 2' })
  expect(cs[1]).toMatchObject({ pass: false, v: { run: 2 } })
  expect(cs[2]).toMatchObject({ paths: 'src/protocol.ts' })
  // a chat on the branch that is not the builder's, its reviewer's too: no cards, not its lane
  expect(chatLane(chat('other', 'dd-29'), { items: [i], log: l }, null)!.cards).toEqual([])
  // the builder's question to the human: its need, the builder's; the reviewer sees the task as the run read it
  const asked: FactoryItem = {
    ...i,
    chats: [...i.chats, { role: 'reviewer', seat: 0, session: asSessionId('r9'), agent: 'codex' }],
    waits: [{ kind: 'question', by: 'human', id: '1', since: 1, text: '?' }],
  }
  const tracker = { title: 'renamed since', body: 'edited since', read: 999 }
  expect(chatLane(chat('s2', 'dd-29'), { items: [asked], log: l }, tracker)!.pin.need).not.toBeNull()
  const rv = chatLane(chat('r9', 'dd-29'), { items: [asked], log: l }, tracker)!
  expect([rv.cards, rv.mine, rv.pin.need]).toEqual([[], false, null])
  expect([rv.task?.title, rv.task?.read]).toEqual(['Flakes under load', 10]) // the run's first log row, not the tracker's
  expect(chatLane(chat('s2', 'dd-29'), { items: [i], log: l }, null)!.cards.length).toBe(3)
})

test("task: the run's reading with the latest verdicts; what the previous run left open", () => {
  const t1 = taskOf('DD-29', null, item({ verdict: verdict(2, [true, false]) }), [log(2, 50, null, 'queued')])!
  expect([t1.title, t1.read, t1.left]).toEqual(['Flakes under load', 50, []])
  expect(t1.criteria.map((c) => [c.text, c.pass])).toEqual([
    ['two runs green', true],
    ['no timeout above 5 s', false],
  ])
  const t2 = taskOf('DD-29', null, item({ verdict: verdict(1, [true, false]) }), [])!
  expect(t2.criteria.map((c) => c.pass)).toEqual([undefined, undefined])
  expect(t2.left).toEqual(['no timeout above 5 s'])
})

test("hasPr: the current run's PR, not another run's", () => {
  expect(hasPr(item(), [log(2, 10, 'review', 'pr', 'https://github.com/me/x/pull/9')])).toBe(true)
  expect(hasPr(item(), [log(1, 10, 'review', 'pr', 'https://github.com/me/x/pull/1')])).toBe(false)
})
