import { expect, test } from 'bun:test'

import { setLang } from '../i18n/index.ts'
import type { AgentEvent, BgTask, Session, SessionEvent, SessionId } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { archiveFinished, childList, type ChildRow } from './child-list.ts'
import { childChip, childRow, subMarks } from './look.ts'
import { createMockClient, mockLimits } from './mock.ts'
import { hiddenOf, unhideSubs } from './scope.ts'
import { subagentOf } from './subagents.ts'
import type { Client } from './types.ts'

setLang('en')
const log = (es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 'c', seq: i + 1, ts: (i + 1) * 1000 }) as SessionEvent)
const s = (x: Record<string, unknown> & { id: string }) =>
  ({ agent: 'claude', status: 'idle', kind: 'chat', title: x.id, createdAt: 0, ...x }) as unknown as Session
const task = (id: string, x: Partial<BgTask> = {}): BgTask => ({
  id,
  kind: 'agent',
  description: id,
  status: 'running',
  startedAt: 0,
  ...x,
})
const rows = (l: ReturnType<typeof childList>, of: Session) =>
  l.groups.map((g) => [g.kind, g.rows.map((r: ChildRow) => [r.state, childRow(r, of).label])])

// The children chip and /subs (design subagents-panel): each kind of child in its group (subchats with the asides,
// subagents, checkers), by state (asks, failed, running, done), then newest first. A subagent is its Agent call (done
// by its result, a background one's second; failed by an error; cut with an earlier turn: done, stopped) or its
// background task; an ended task is done or failed. Archived children and other chats' are not there; commands never
// are. The chip leads with the subchat the chat waits on.
test("a chat's children: each kind in its group, by state then newest first, counted for the chip", () => {
  const es = log([
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'cut', name: 'Agent', input: { description: 'Cut off' } },
    { type: 'tool_call', id: 'ok', name: 'Agent', input: { description: 'Read docs' } },
    { type: 'tool_result', id: 'ok', output: 'done', isError: false },
    { type: 'tool_call', id: 'bad', name: 'Agent', input: { description: 'Break it' } },
    { type: 'tool_result', id: 'bad', output: 'no', isError: true },
    { type: 'turn_end', turn: 1 },
    { type: 'turn_start', turn: 2 },
    { type: 'tool_call', id: 'now', name: 'Agent', input: { description: 'Scan', subagent_type: 'Explore' } },
    { type: 'tool_call', id: 'bg', name: 'Agent', input: { description: 'Run e2e' } },
    { type: 'tool_result', id: 'bg', output: 'launched', isError: false },
    { type: 'tool_call', id: 'w', name: 'Workflow', input: { name: 'release' } },
    // a background start before its task: its placeholder result is not its end
    { type: 'tool_call', id: 'late', name: 'Agent', input: { description: 'Late', run_in_background: true } },
    { type: 'tool_result', id: 'late', output: 'Async agent launched successfully.', isError: false },
    // one that ended (its second result), one refused at launch
    { type: 'tool_call', id: 'end', name: 'Agent', input: { description: 'Ended', run_in_background: true } },
    { type: 'tool_result', id: 'end', output: 'Async agent launched successfully.', isError: false },
    { type: 'tool_result', id: 'end', output: 'found it', isError: false },
    { type: 'tool_call', id: 'nope', name: 'Agent', input: { description: 'Refused', run_in_background: true } },
    { type: 'tool_result', id: 'nope', output: 'no', isError: true },
  ])
  const chat = s({
    id: 'c',
    status: 'working',
    tasks: [
      task('t-bg', { tool: 'bg', startedAt: 5 }),
      task('t-gone', { description: 'Old scan', status: 'failed', startedAt: 1 }),
      task('sh', { kind: 'bash', description: 'dev server' }),
    ],
  })
  const sessions = [
    chat,
    s({
      id: 'sub1',
      title: 'Port it',
      parent: 'c',
      status: 'working',
      createdAt: 2,
      child: { wait: true, from: 0, costUsd: 0 },
    }),
    s({ id: 'sub2', title: 'Ask me', parent: 'c', status: 'needs-approval', createdAt: 3 }),
    s({ id: 'btw', title: 'why?', parent: 'c', aside: true, createdAt: 1 }),
    s({ id: 'oops', title: 'Crash', parent: 'c', status: 'error', createdAt: 4 }),
    s({ id: 'gone', parent: 'c', archivedAt: 1 }),
    s({ id: 'other', parent: 'x' }),
    s({
      id: 'rv',
      title: 'review: c',
      reviewOf: 'c',
      agent: 'codex',
      status: 'working',
      check: { round: 2, pass: null },
    }),
    s({ id: 'old', reviewOf: 'c', archivedAt: 1 }),
  ]
  const l = childList({ sessions }, chat, es)
  expect(rows(l, chat)).toEqual([
    [
      'subs',
      [
        ['asks', '↳ Ask me'],
        ['failed', '↳ Crash'],
        ['running', '↳ Port it'],
        ['done', '↳ why?'],
      ],
    ],
    [
      'agents',
      [
        ['failed', '⚙ Refused'],
        ['failed', '⚙ Break it'],
        ['failed', '⚙ Old scan'],
        ['running', '⚙ Late'],
        ['running', '⚙ Explore · Scan'],
        ['running', '⚙ Run e2e'],
        ['done', '⚙ Ended'],
        ['done', '⚙ Read docs'],
        ['done', '⚙ Cut off'],
      ],
    ],
    ['checks', [['running', '◇ review r2']]],
  ])
  // a checker at rest says its verdict, not that it is idle; none given: done
  const rest = (check?: Session['check']) => {
    const x = s({ id: 'f', title: 'reviewer: c', itemReviewOf: 'c', agent: 'codex', check })
    return childRow(childList({ sessions: [x] }, chat, []).groups.at(-1)!.rows[0]!, chat)
  }
  expect(rest({ round: 8, pass: true })).toEqual({ label: '◇ reviewer r8', note: 'codex · APPROVE' })
  expect(rest({ round: 8, pass: false }).note).toBe('codex · REJECT')
  expect(rest()).toEqual({ label: '◇ reviewer', note: 'codex · done' })
  expect(childRow(l.groups[0]!.rows[3]!, chat).note).toBe('side question · claude · idle')
  expect(childRow(l.groups[1]!.rows[8]!, chat).note).toBe('stopped · 0 tool uses')
  expect(childChip(l)).toBe('waits for subchat «Port it» · 1 waits for you · 4 failed · 5 running')
  // Archive finished takes the done and failed ones, not a subchat the human wrote to; a hidden subagent is not listed
  const own = s({ id: 'mine', parent: 'c', child: { own: true, from: 0, costUsd: 0 } })
  const kept = childList({ sessions: [...sessions, own] }, chat, es, { hidden: ['ok', 't-gone'] })
  expect(kept.done.map((r) => childRow(r, chat).label)).toEqual([
    '↳ Crash',
    '↳ why?',
    '⚙ Refused',
    '⚙ Break it',
    '⚙ Ended',
    '⚙ Cut off',
  ])
  // built-in subagents: a Workflow is one
  expect(childList({ sessions }, chat, es, { native: { host: 'h' } }).groups[1]!.rows).toHaveLength(10)
  // none of them active: how many there are; no children: no groups
  setLang('ru')
  expect(childChip({ count: { asks: 0, failed: 0, running: 0, done: 5 } })).toBe('5 подчатов')
  expect(childChip({ count: { asks: 0, failed: 0, running: 2, done: 1 } })).toBe('2 работают')
  setLang('en')
  expect(childList({ sessions: [chat] }, s({ id: 'c' }), []).groups).toEqual([])
})

// session.start history and as, session.wait: a subchat's row marks them. Without the fields (spawn.native as-is)
// nothing of it shows.
test("a subchat's history, own agent and parent's wait show on its row, and nothing without them", () => {
  const chat = s({ id: 'p' })
  const sub = (child: Partial<NonNullable<Session['child']>>) =>
    s({ id: 'c', title: 'Port it', parent: 'p', status: 'working', child: { from: 0, costUsd: 0, ...child } })
  const note = (x: Session) => childRow(childList({ sessions: [x] }, chat, []).groups.at(-1)!.rows[0]!, chat).note
  expect(note(sub({ history: true, as: 'reviewer', wait: true }))).toBe(
    'claude · working · with history · as reviewer · parent waits · $0.00',
  )
  expect(note(sub({}))).toBe('claude · working · $0.00')
  expect(subMarks(sub({}))).toBe('')
})

// spawn.native duckdock: a swap (its model and effort) shows on its own call's row and pane only, its tokens on its row; a deny (of the family or the bounds) is not
// a swap: the denied card tells it, the pane its reason.
test("duckdock's swap of a built-in subagent's model shows on its row and its pane, not on another's", () => {
  const es = log([
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'a', name: 'Agent', input: { description: 'Find handlers', subagent_type: 'Explore' } },
    {
      type: 'subagent_route',
      call: 'a',
      task: 'search',
      by: 'rule',
      to: 'haiku',
      effort: 'low',
      reason: 'subagent type Explore',
    },
    // its tokens alone (codex's child thread, claude's end): no step of its own
    { type: 'progress', text: '', tokens: 12_400, parent: 'a' },
    { type: 'tool_call', id: 'c', name: 'Agent', input: { description: 'Check docs', subagent_type: 'general' } },
    {
      type: 'subagent_route',
      call: 'c',
      task: 'search',
      by: 'claude',
      to: 'haiku',
      reason: 'a lookup',
      deny: 'duckdock: haiku is outside the bounds.',
    },
    // a pick of the model it runs anyway (the chat's, by its alias): no swap
    { type: 'tool_call', id: 'd', name: 'Agent', input: { description: 'Read it', subagent_type: 'general' } },
    { type: 'subagent_route', call: 'd', task: 'search', by: 'typesafe', to: 'opus', reason: 'a read' },
  ])
  const chat = s({ id: 'c', status: 'working', model: 'claude-opus-5-5' })
  const agents = (o: Parameters<typeof childList>[3]) =>
    childList({ sessions: [chat] }, chat, es, o).groups[0]!.rows.map((r) => r.kind === 'agent' && [r.text, r.step])
  expect(agents({ native: { host: 'local' } })).toEqual([
    ['opus 5.5 · general · Read it', '0 tool uses'],
    ['opus 5.5 · general · Check docs', '0 tool uses'],
    ['haiku · Explore · Find handlers', 'duckdock: Search → haiku, low effort · 0 tool uses · 12k tokens'],
  ])
  expect(subagentOf(chat, es, 'a', 'local')?.why).toBe('Task Search: duckdock picked it by the subagent type.')
  expect(subagentOf(chat, es, 'c', 'local')?.why).toBe(
    'duckdock: haiku is outside the bounds. · Task Search: Claude Code picked it: a lookup',
  )
  expect(subagentOf(chat, es, 'd', 'local')?.why).toBe('Task Search: TypeSafe picked it: a read')
  // an effort alone, and an effort the bounds denied
  const route = (r: object) =>
    childList(
      { sessions: [chat] },
      chat,
      [
        ...es,
        ...log([
          { type: 'subagent_route', call: 'd', task: 'search', by: 'rule', reason: 'r', effort: 'high', ...r },
        ]).map((e) => ({ ...e, seq: 99 })),
      ],
      {
        native: { host: 'local' },
      },
    ).groups[0]!.rows.map((r) => r.kind === 'agent' && r.step)[0]
  expect(route({})).toBe('duckdock: Search → high effort · 0 tool uses')
  expect(route({ deny: 'no' })).toBe('0 tool uses')
  // no native host: no model, no route on the row
  expect(agents({}).map((x) => x && x[1])).toEqual(['0 tool uses', '0 tool uses', '0 tool uses · 12k tokens'])
})

// Archive finished, both frontends, on the mock: the toast counts the chats archived and the subagents hidden; a second
// press on the same chat while the first runs does nothing, another chat's runs at once.
test('Archive finished counts chats and subagents, and runs once a chat at a time', async () => {
  mockLimits.speed = 50
  const c = createMockClient(),
    list = () => c.call('local', 'session.list', {}),
    events = (id: SessionId) =>
      c.call('local', 'session.events', { session: id, since: 0, before: Number.MAX_SAFE_INTEGER })
  // a3f9's turn runs a subagent; each chat gets a finished subchat
  const done = await until(async () => {
    const ss = await list()
    return ['a3f9', 'b004'].every((id) => ss.some((x) => x.id === id && x.status === 'idle')) ? ss : undefined
  })
  const finished = async (id: string) => {
    const chat = done.find((x) => x.id === id)!,
      es = await events(chat.id)
    await c.call('local', 'session.fork', { session: chat.id, seq: es.at(-1)!.seq, sub: true })
    return childList({ sessions: await list() }, chat, es).done
  }
  const [a, b] = [await finished('a3f9'), await finished('b004')]
  let open = () => {}
  const held = new Promise<void>((r) => (open = r)),
    sub = a.flatMap((r) => (r.kind === 'sub' ? [r.s.id] : []))[0]
  const call = ((host, m, p) =>
    'session' in p && p.session === sub ? held.then(() => c.call(host, m, p)) : c.call(host, m, p)) as Client['call']
  const first = archiveFinished(call, 'local', 'local/a3f9', a)
  expect(await archiveFinished(call, 'local', 'local/a3f9', a)).toEqual({ done: [], hid: [], n: 0 })
  expect((await archiveFinished(call, 'local', 'local/b004', b)).n).toBe(b.length)
  open()
  expect(await first).toMatchObject({ hid: ['ag1'], n: 2 })
  expect(hiddenOf('local/a3f9')).toEqual(['ag1'])
  unhideSubs('local/a3f9', ['ag1'])
  unhideSubs('local/b004', hiddenOf('local/b004'))
  expect((await list()).filter((x) => x.parent && !x.archivedAt && ['a3f9', 'b004'].includes(x.parent))).toEqual([])
})
