import { expect, test } from 'bun:test'

import { setLang } from '../../i18n/index.ts'
import type { AgentEvent, BgTask, Session, SessionEvent, SessionId } from '../../protocol.ts'
import { asSessionId } from '../../protocol/ids.ts'
import { until } from '../../test-hostd.ts'
import { createMockClient, mockLimits } from '../mock.ts'
import { hiddenOf, unhideSubs } from '../scope.ts'
import type { Client } from '../types.ts'
import { archiveFinished, childList, type ChildRow } from './child-list.ts'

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
const idOf = (r: ChildRow): string => (r.kind === 'agent' ? r.id : r.s.id)
const states = (l: ReturnType<typeof childList>) =>
  Object.fromEntries(l.groups.map((g) => [g.kind, Object.fromEntries(g.rows.map((r) => [idOf(r), r.state]))]))

// The children chip and /subs (design subagents-panel): each kind of child in its group (subchats with the asides,
// subagents, checkers), by state (asks, failed, running, done), then newest first. A subagent is its Agent call (done
// by its result, a background one's second; failed by an error; cut with an earlier turn: done, stopped) or its
// background task; an ended task is done or failed. Archived children and other chats' are not there; commands never
// are. The chip leads with the subchat the chat waits on.
test("a chat's children: each kind in its group with its state; Archive finished takes the ended ones", () => {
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
  expect(states(l)).toEqual({
    subs: { sub2: 'asks', oops: 'failed', sub1: 'running', btw: 'done' },
    agents: {
      nope: 'failed',
      bad: 'failed',
      't-gone': 'failed',
      late: 'running',
      now: 'running',
      bg: 'running',
      end: 'done',
      ok: 'done',
      cut: 'done',
    },
    checks: { rv: 'running' },
  })
  expect(l.waits?.id).toBe(asSessionId('sub1'))
  // Archive finished takes the done and failed ones, not a subchat the human wrote to; a hidden subagent is not listed
  const own = s({ id: 'mine', parent: 'c', child: { own: true, from: 0, costUsd: 0 } })
  const kept = childList({ sessions: [...sessions, own] }, chat, es, { hidden: ['ok', 't-gone'] })
  expect(kept.done.map(idOf).toSorted()).toEqual(['bad', 'btw', 'cut', 'end', 'nope', 'oops'])
  // built-in subagents: a Workflow is one
  expect(childList({ sessions }, chat, es, { native: { host: 'h' } }).groups[1]!.rows).toHaveLength(10)
  // no children: no groups
  expect(childList({ sessions: [chat] }, s({ id: 'c' }), []).groups).toEqual([])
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
