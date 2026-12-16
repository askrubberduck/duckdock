// The transcript's model (transcript.ts), the one the app and the TUI render: turns, tool rows by id, folds,
// background ends, subagents, approvals, plans, messages from elsewhere, board threads, lane cards, /clear and rewound
// events, todos. Each frontend keeps one render scenario of it.
import { afterEach, expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { setLang } from '../i18n/index.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import type { AgentEvent, SessionEvent, TodoItem } from '../protocol.ts'
import { boardRuns, fromOf } from './board.ts'
import { useCleared } from './cleared.ts'
import { recorded } from './recorded-fixture.ts'
import { foldCaption, foldHead } from './steps.ts'
import { planMirror } from './tools.ts'
import {
  cardAt,
  collapse,
  duration,
  foldThreads,
  groupTurns,
  heldMessages,
  omittedIn,
  planItem,
  type Item,
  type Tool,
  turnLine,
} from './transcript.ts'

afterEach(() => setLang('en'))

// Events one second apart from ts 1000.
const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const call = (id: string, name = 'Bash'): AgentEvent => ({ type: 'tool_call', id, name, input: { command: id } })
const res = (id: string, isError = false): AgentEvent => ({ type: 'tool_result', id, output: 'ok', isError })
const kinds = (xs: { k: string }[]) => xs.map((x) => x.k)
const ids = (xs: { k: string }[]) => xs.map((x) => (x.k === 'tool' ? (x as Tool).id : x.k))
// The frontends' pipeline (app chat.tsx, TUI turnsOf): turns, each collapsed around the lane cards' times, the board
// runs folded into threads.
const view = (es: SessionEvent[], cuts: number[] = []) => {
  const ts = groupTurns(es)
  const shown = foldThreads(
    ts.map((x, n) => collapse(x, cuts, n === ts.length - 1)),
    boardRuns(es),
  )
  return { ts, shown }
}
const cardIn = (es: SessionEvent[], ts: number) => {
  const v = view(es, [ts])
  return cardAt(ts, v.ts, v.shown)
}

test('turns: user opens, steering inside, import tail without turn_start, footer duration', () => {
  const ts = groupTurns(
    evs(
      { type: 'assistant_text', text: 'imported' },
      { type: 'user', text: 'go' },
      { type: 'status', status: 'working' },
      { type: 'turn_start', turn: 1 },
      { type: 'user', text: 'also this' },
      { type: 'assistant_text', text: 'done' },
      { type: 'turn_end', turn: 1, costUsd: 0.01 },
    ),
  )
  expect(ts.map((x) => [x.n, x.started, kinds(x.items)])).toEqual([
    [undefined, false, ['text']],
    [1, true, ['user', 'user', 'text']],
  ])
  expect(duration(ts[1]!)).toBe(7000 - 4000) // turn_start → turn_end
  expect(duration(groupTurns(evs({ type: 'assistant_text', text: 'a' }, { type: 'turn_end', turn: 1 }))[0]!)).toBe(1000)
})

test('a turn without turn_end is cut by the next turn_start; its trailing user message moves on', () => {
  const ts = groupTurns(
    evs(
      { type: 'user', text: 'a' },
      { type: 'turn_start', turn: 1 },
      call('1'),
      { type: 'user', text: 'b' }, // hostd restarted: no turn_end
      { type: 'turn_start', turn: 2 },
      { type: 'assistant_text', text: 'ok' },
      { type: 'turn_end', turn: 2 },
    ),
  )
  expect(ts.map((x) => [x.n, !!x.cut, kinds(x.items)])).toEqual([
    [1, true, ['user', 'tool']],
    [2, false, ['user', 'text']],
  ])
})

// DD-180: a result whose call is not loaded is a done line from its own text, never a "?" row.
test('tools: call and result by id, an orphan result a done line, an approval merged by id or its own row (DD-180)', () => {
  const [turn] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'rm' } }, // claude: id = tool_call id
      { type: 'approval_resolved', id: 'a', decision: 'allow' },
      call('a'),
      res('a', true),
      res('orphan'),
      { type: 'approval_request', id: 'codex-key', tool: 'Edit', input: {} }, // codex: own id
      call('c2'),
    ),
  )
  const tools = turn!.items.filter((i) => i.k === 'tool')
  expect(tools.map((x) => [x.id, !!x.call, x.result?.isError, x.ask?.tool, x.decision])).toEqual([
    ['a', true, true, 'Bash', 'allow'],
    ['codex-key', false, undefined, 'Edit', undefined],
    ['c2', true, undefined, undefined, undefined],
  ])
  expect(turn!.items.flatMap((i) => (i.k === 'done' ? [[i.e.id, i.call]] : []))).toEqual([['orphan', undefined]])
})

test('approvals: ids are per turn (codex reuses id 0); two pending stay in view; an answer without its request makes no row', () => {
  const ask: AgentEvent = { type: 'approval_request', id: '0', tool: 'Bash', input: { command: 'ls' } }
  const reused = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      ask,
      { type: 'approval_resolved', id: '0', decision: 'allow' },
      { type: 'turn_end', turn: 1 },
      { type: 'turn_start', turn: 2 },
      ask,
    ),
  )
  expect(reused.map((x) => x.items.map((i) => i.k === 'tool' && [i.id, i.decision]))).toEqual([
    [['0', 'allow']],
    [['0', undefined]],
  ])
  const [two] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('1'),
      call('2'),
      call('3'),
      { type: 'approval_request', id: 'p1', tool: 'Bash', input: {} },
      { type: 'approval_request', id: 'p2', tool: 'Edit', input: {} },
    ),
  )
  expect(ids(collapse(two!))).toEqual(['group', 'p1', 'p2'])
  const lone = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'approval_resolved', id: 'gone', decision: 'allow' },
      { type: 'turn_start', turn: 2 },
      call('c'),
    ),
  )
  expect(lone.map((x) => [x.seq, x.n, kinds(x.items)])).toEqual([
    [1, 1, []],
    [4, 2, ['tool']],
  ])
  // a codex approval's own row is no step: with one call, no fold
  const codex = (more: AgentEvent[]) =>
    collapse(
      groupTurns(
        evs(
          { type: 'turn_start', turn: 1 },
          { type: 'approval_request', id: 'q', tool: 'Bash', input: { command: 'ls' } },
          { type: 'approval_resolved', id: 'q', decision: 'allow' },
          call('b'),
          res('b'),
          ...more,
        ),
      )[0]!,
    )
  expect(ids(codex([]))).toEqual(['q', 'b'])
  const folded = codex([call('c'), res('c')])
  expect(folded[0]!.k === 'group' && foldHead(folded[0]!.steps).count).toBe('2 tool uses')
})

test('fold: steps and their texts between fold from two; the answer, a waiting approval and a running call stay as they belong', () => {
  const done = collapse(
    groupTurns(
      evs(
        { type: 'turn_start', turn: 1 },
        { type: 'assistant_text', text: 'first' },
        call('1', 'Read'),
        res('1'),
        call('2', 'Edit'),
        res('2', true),
        call('3', 'Read'),
        res('3'),
        { type: 'assistant_text', text: 'last' },
        { type: 'turn_end', turn: 1 },
      ),
    )[0]!,
  )
  expect(kinds(done)).toEqual(['group', 'text'])
  expect(done[0]!.k === 'group' && foldHead(done[0]!.steps, done[0]!.texts).count).toBe('3 tool uses, 1 message')
  expect(done[0]!.k === 'group' && foldCaption(done[0]!.steps)).toBe('read 2 files, 1 edit, 1 ✕')
  const one = (...es: AgentEvent[]) => collapse(groupTurns(evs({ type: 'turn_start', turn: 1 }, ...es))[0]!)
  expect(kinds(one(call('1'), res('1')))).toEqual(['tool'])
  expect(kinds(one(call('1'), res('1'), call('2'), res('2')))).toEqual(['group'])
  expect(one({ type: 'thinking', text: 'hm' }, call('1', 'Read'), res('1'))[0]).toMatchObject({ k: 'group' })
  // a running call, and one still running while later ones end (codex), belong to the group
  const running = one(call('1'), res('1'), call('2'), res('2'), call('3'))
  expect(running[0]!.k === 'group' && ids(running[0]!.items)).toEqual(['1', '2', '3'])
  const long = one(call('1'), ...['2', '3', '4'].flatMap((id) => [call(id), res(id)]))
  expect(long[0]!.k === 'group' && long[0]!.items.length).toBe(4)
  expect(
    ids(
      one(call('1'), call('2'), call('3'), { type: 'approval_request', id: 'q', tool: 'Bash', input: {} }, call('5')),
    ),
  ).toEqual(['group', 'q', '5'])
  // a fold's head sums its edits' lines; a failed edit changed nothing
  const edits = one(
    { type: 'tool_call', id: '1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x\ny', new_string: 'z' } },
    res('1'),
    { type: 'tool_call', id: '2', name: 'Write', input: { file_path: 'b.ts', content: '1\n2\n3\n' } },
    res('2'),
    { type: 'tool_call', id: '3', name: 'Edit', input: { file_path: 'c.ts', old_string: 'q', new_string: 'w' } },
    res('3', true),
  )
  expect(edits[0]!.k === 'group' && foldHead(edits[0]!.steps)).toEqual({
    count: '3 tool uses',
    kinds: ['edit'],
    failed: 1,
    add: 4,
    del: 2,
  })
  // ToolSearch shows nowhere and counts in no fold; a file read three times is one file
  const read = (id: string): AgentEvent[] => [
    { type: 'tool_call', id, name: 'Read', input: { file_path: 'src/x.ts', offset: +id } },
    res(id),
  ]
  const [g] = one(
    { type: 'tool_call', id: 'ts', name: 'ToolSearch', input: { query: 'select:mcp__duckdock__feed_post' } },
    { type: 'tool_result', id: 'ts', output: '{"type":"tool_reference"}', isError: false },
    ...read('1'),
    ...read('2'),
    ...read('3'),
    call('b'),
  )
  expect(g?.k === 'group' && [g.items.length, foldCaption(g.steps)]).toEqual([4, 'read 1 file, 1 command'])
})

test('groupSteps off: no group, the same rows in the same order', () => {
  const [turn] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'user', text: 'go' },
      { type: 'thinking', text: 'hm' },
      call('1', 'Read'),
      res('1'),
      { type: 'assistant_text', text: 'between' },
      call('2'),
      res('2'),
      { type: 'approval_request', id: 'q', tool: 'Bash', input: {} },
      call('3'),
      call('4'),
    ),
  )
  const grouped = collapse(turn!, [], true),
    flat = collapse(turn!, [], true, false)
  expect(kinds(grouped).filter((k) => k === 'group')).toHaveLength(2)
  expect(kinds(flat)).not.toContain('group')
  expect(flat).toEqual(grouped.flatMap((i) => (i.k === 'group' ? i.items : [i])))
})

test('an answer after the steps stays below the fold when the turn ends or is cut; only the last entry previews closed', () => {
  const head: AgentEvent[] = [{ type: 'turn_start', turn: 1 }, call('1'), res('1'), call('2'), res('2')]
  const answer = { type: 'assistant_text', text: 'said' } as const
  const show = (...tail: AgentEvent[]) => collapse(groupTurns(evs(...head, ...tail))[0]!)
  const active = show(answer)
  expect(active).toMatchObject([
    { k: 'group', texts: 0 },
    { k: 'text', e: { text: 'said' } },
  ])
  expect(show(answer, { type: 'turn_end', turn: 1 })).toEqual(active)
  expect(show(answer, { type: 'turn_start', turn: 2 })).toEqual(active)
  expect(show(answer, call('3'))).toMatchObject([{ k: 'group', texts: 1 }])
  const last = (...tail: AgentEvent[]) => collapse(groupTurns(evs(...head, ...tail))[0]!, [], true)
  expect(last()).toMatchObject([{ k: 'group', tail: true }])
  expect(last(answer)).toMatchObject([{ k: 'group', tail: false }, { k: 'text' }])
})

test("background ends: an agent's or command's second result is an entry of its own, also turns later, named by its call", () => {
  const later = (name: string) =>
    groupTurns(
      evs(
        { type: 'turn_start', turn: 1 },
        call('b', name),
        res('b'), // the placeholder
        { type: 'turn_end', turn: 1 },
        { type: 'tool_result', id: 'b', output: 'finished', isError: false },
      ),
    )
  for (const name of ['Agent', 'Bash']) {
    const ts = later(name)
    expect(ts.map((x) => kinds(collapse(x)))).toEqual([['tool'], ['done']])
    const d = ts[1]!.items[0]!
    expect(d.k === 'done' && [d.call?.name, d.e.output]).toEqual([name, 'finished'])
  }
  // an end that came while idle joins the turn claude starts for it: the command's folds with its steps, no lone turn
  const idle = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 'b', name: 'Bash', input: { command: 'sleep 20', description: 'Wait for CI' } },
      res('b'),
      { type: 'turn_end', turn: 1 },
      { type: 'tool_result', id: 'b', output: 'finished', isError: false },
      { type: 'turn_start', turn: 2 },
      call('r', 'Read'),
      res('r'),
      { type: 'turn_end', turn: 2 },
    ),
  )
  const [g] = collapse(idle[1]!)
  expect([idle.length, g?.k === 'group' && g.steps.map((s) => [s.title, s.preview])]).toEqual([
    2,
    [
      ['Background task', 'Wait for CI'],
      ['Read', 'r'],
    ],
  ])
  // a command's end folds among its turn's steps and counts as no tool use; a subagent's report stays a row
  const [, t] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('b'),
      res('b'),
      call('ag', 'Agent'),
      res('ag'),
      { type: 'turn_end', turn: 1 },
      { type: 'turn_start', turn: 2 },
      call('r', 'Read'),
      res('r'),
      { type: 'tool_result', id: 'b', output: 'Background command "b" completed (exit code 0)', isError: false },
      { type: 'tool_result', id: 'ag', output: 'report', isError: false },
      { type: 'turn_end', turn: 2 },
    ),
  )
  const shown = collapse(t!)
  expect(kinds(shown)).toEqual(['group', 'done'])
  expect(shown[0]!.k === 'group' && [shown[0]!.steps.map((s) => s.preview), foldHead(shown[0]!.steps).count]).toEqual([
    ['r', 'b'],
    '1 tool use',
  ])
  // A text after a background command whose end has not come says the agent waits: it folds in while the turn runs.
  // Once the turn ends, its last text is the answer and stays below the group, the command running or not (the
  // human, 2026-11-28; #768 folded a finished turn's answer too).
  const bg = (end: boolean, done: boolean) =>
    collapse(
      groupTurns(
        evs(
          { type: 'turn_start', turn: 1 },
          call('1'),
          res('1'),
          { type: 'tool_call', id: '3', name: 'Bash', input: { command: 'bun test', run_in_background: true } },
          res('3'),
          ...(end ? [res('3')] : []),
          { type: 'assistant_text', text: 'tests run' },
          ...(done ? [{ type: 'turn_end' as const, turn: 1 }] : []),
        ),
      )[0]!,
    )
  expect([bg(false, false), bg(true, false), bg(false, true), bg(true, true)].map(kinds)).toEqual([
    ['group'],
    ['group', 'text'],
    ['group', 'text'],
    ['group', 'text'],
  ])
})

test('subagents: steps nest under the Agent call, also past its turn (a codex child); its approval is a row until answered', () => {
  const asking = groupTurns(
    evs({ type: 'turn_start', turn: 1 }, call('ag', 'Agent'), { ...call('s1'), parent: 'ag' } as AgentEvent, {
      type: 'approval_request',
      id: 's1',
      tool: 'Bash',
      input: {},
    }),
  )[0]!
  expect(asking.items.map((i) => [i.k, i.k === 'tool' && i.id, i.k === 'tool' && !!i.ask])).toEqual([
    ['tool', 'ag', false],
    ['tool', 's1', true],
  ])
  const [turn] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('ag', 'Agent'),
      { type: 'assistant_text', text: 'looking', parent: 'ag' },
      { ...call('s1'), parent: 'ag' } as AgentEvent,
      { type: 'approval_request', id: 's1', tool: 'Bash', input: {} },
      { ...res('s1'), parent: 'ag' } as AgentEvent,
      { type: 'approval_resolved', id: 's1', decision: 'allow' },
      res('ag'),
    ),
  )
  expect(ids(turn!.items)).toEqual(['ag'])
  const ag = turn!.items[0] as Tool
  expect(kinds(ag.sub!)).toEqual(['text', 'tool'])
  const s1 = ag.sub![1] as Tool
  expect([s1.result?.output, s1.ask?.id, s1.decision]).toEqual(['ok', 's1', 'allow'])

  const child = groupTurns(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      call('ag', 'Agent'),
      { type: 'turn_end', turn: 1 },
      { type: 'tool_call', id: 'c1', name: 'Bash', input: { command: 'rg' }, parent: 'ag' },
      { type: 'user', text: 'next' },
      { type: 'turn_start', turn: 2 },
      { type: 'tool_result', id: 'c1', output: 'hit', isError: false, parent: 'ag' },
      { type: 'progress', text: 'WebSearch', tools: 4, parent: 'ag' },
      { type: 'assistant_text', text: 'found it', parent: 'ag' },
      { type: 'turn_end', turn: 2 },
    ),
  )
  expect(child.map((x) => kinds(x.items))).toEqual([['user', 'tool'], ['user']])
  const c = child[0]!.items[1] as Tool
  expect([kinds(c.sub!), (c.sub![0] as Tool).result?.output, c.step?.tools]).toEqual([['tool', 'text'], 'hit', 4])
})

// DD-180: a subagent's background command ends with a parentless result: under the Agent row. Ids repeat (codex reuses
// them per process): a foreground sub call's id never claims a later parentless result.
test("a subagent's background end goes under its Agent row; a reused foreground id stays out of it (DD-180)", () => {
  const bg = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('ag', 'Agent'),
      {
        type: 'tool_call',
        id: 'sb',
        name: 'Bash',
        input: { command: 'npm test', run_in_background: true },
        parent: 'ag',
      },
      { type: 'tool_result', id: 'sb', output: 'ok', isError: false, parent: 'ag' },
      res('ag'),
      { type: 'turn_end', turn: 1 },
      { type: 'tool_result', id: 'sb', output: 'Background command finished', isError: false },
    ),
  )
  expect(bg.length).toBe(1)
  const ag = bg[0]!.items[0] as Tool
  expect(ag.sub!.map((i) => (i.k === 'done' ? [i.k, i.call?.id, i.e.output] : [i.k]))).toEqual([
    ['tool'],
    ['done', 'sb', 'Background command finished'],
  ])
  const reused = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('ag', 'Agent'),
      { type: 'tool_call', id: 'c1', name: 'Bash', input: { command: 'rg' }, parent: 'ag' },
      { type: 'tool_result', id: 'c1', output: 'hit', isError: false, parent: 'ag' },
      res('ag'),
      { type: 'turn_end', turn: 1 },
      { type: 'turn_start', turn: 2 },
      { type: 'tool_result', id: 'c1', output: 'another process', isError: false },
      { type: 'turn_end', turn: 2 },
    ),
  )
  expect([kinds((reused[0]!.items[0] as Tool).sub!), kinds(reused[1]!.items)]).toEqual([['tool'], ['done']])
})

test("rows of their own: a hand-off after a turn, a fork's context, shells between turns with their ends", () => {
  const handed = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'done' },
      { type: 'turn_end', turn: 1 },
      { type: 'handoff', to: asSessionId('s2'), agent: 'codex' },
      { type: 'user', text: 'more' },
      { type: 'turn_start', turn: 2 },
    ),
  )
  expect(handed.map((x) => kinds(collapse(x)))).toEqual([['text'], ['handoff'], ['user']])
  const forked = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'forked', from: asSessionId('src'), at: 2, agent: 'claude' },
      { type: 'user', text: 'check the plan', context: 'You continue a chat…' },
    ),
  )
  expect(forked.at(-1)!.items[0]).toMatchObject({ k: 'user', ctx: { from: 'src', turns: 1 } })
  const shells = groupTurns(
    evs(
      { type: 'shell', id: 'a', command: 'ls' },
      { type: 'shell', id: 'b', command: 'pwd' },
      { type: 'shell_end', id: 'a', output: 'x', exitCode: 0 },
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'shell_end', id: 'b', output: '/w', exitCode: 1 },
      { type: 'turn_end', turn: 1 },
    ),
  )
  expect(shells.map((x) => [x.n, kinds(collapse(x))])).toEqual([
    [undefined, ['shell', 'shell']],
    [1, ['user']],
  ])
  expect(shells[0]!.items.map((i) => i.k === 'shell' && i.end?.exitCode)).toEqual([0, 1])
})

test("a plan's outcomes: approved, denied with its reason, handed off as one block with no hand-off row; the new chat mirrors it", () => {
  const ask = { type: 'approval_request', id: 'p', tool: 'ExitPlanMode', input: { plan: '1. do it' } } as const
  const plan = (...more: AgentEvent[]) => {
    const [t] = groupTurns(evs({ type: 'user', text: 'plan it' }, { type: 'turn_start', turn: 1 }, ask, ...more))
    const shown = collapse(t!)
    const p = shown.find((i) => i.k === 'tool' && !!planItem(i)) as Tool
    return [kinds(shown), p.decision, p.ans?.to ?? p.ans?.message]
  }
  expect(plan({ type: 'approval_resolved', id: 'p', decision: 'allow' })).toEqual([
    ['user', 'tool'],
    'allow',
    undefined,
  ])
  expect(plan({ type: 'approval_resolved', id: 'p', decision: 'deny', message: 'ask first' })).toEqual([
    ['user', 'tool'],
    'deny',
    'ask first',
  ])
  expect(
    plan(
      { type: 'handoff', to: asSessionId('n'), agent: 'claude' },
      { type: 'approval_resolved', id: 'p', decision: 'deny', to: asSessionId('n') },
    ),
  ).toEqual([['user', 'tool'], 'deny', 'n'])
  expect(plan({ type: 'handoff', to: asSessionId('n'), agent: 'codex' })[0]).toEqual(['user', 'tool', 'handoff']) // an agent's own hand-off keeps its row
  const mirror = evs({ type: 'user', text: 'Implement this plan:\n\n1. do it', planFrom: asSessionId('s0') })
  expect([
    planMirror(mirror, asSessionId('s0')),
    planMirror(evs({ type: 'user', text: 'go' }), asSessionId('s0')),
  ]).toEqual([true, false])
})

// DD-168: every message not from the human is one From by its origin: a strip when it asks for work, one line when it
// reminds. A delivered message leaves the model for its relay; till its agent takes it, its pending row shows it.
test('messages from elsewhere: From strip or line by origin; delivered, pending and discarded messages', () => {
  const other = asSessionId('o')
  expect(
    [
      { kind: 'factory', note: 'task', ticket: 'ENG-1', body: 'do it' },
      { kind: 'factory', note: 'rework', ticket: 'ENG-1', bad: true, body: 'failed' },
      { kind: 'factory', note: 'remind', ticket: 'ENG-1', body: 'no answer yet' },
      { kind: 'board', post: 'p1', why: 'tag', author: { kind: 'chat', id: other, title: 'Other' }, body: '@s FYI' },
      { kind: 'board', post: 'p2', why: 'tag', author: { kind: 'human' }, body: '@s wait' },
      { kind: 'board', post: 'p3', why: 'tag', author: { kind: 'factory' }, body: '@s wait' },
      { kind: 'chat', from: other, title: 'Release', workspace: 'main', task: true, body: 'build' },
    ].map((o) => {
      const f = fromOf(o as Parameters<typeof fromOf>[0])
      return [f.strip, f.tone, f.chat?.title, f.what]
    }),
  ).toEqual([
    [true, 'accent', undefined, 'task'],
    [true, 'err', undefined, 'back to work'],
    [false, 'accent', undefined, 'reminded: no answer yet'],
    [true, 'tag-1', 'Other', 'tagged you'],
    [true, 'tag-1', undefined, 'you tagged this chat'],
    [true, 'tag-1', undefined, 'the factory tagged this chat'],
    [true, 'tag-2', 'Release', 'main'],
  ])
  const msg: AgentEvent = {
    type: 'message',
    id: 'm1',
    from: other,
    fromTitle: 'Other',
    workspace: 'app',
    text: 'rebase',
  }
  const relay: AgentEvent = {
    type: 'user',
    text: 'Message from chat "Other" …',
    relay: 'm1',
    origin: { kind: 'chat', from: other, title: 'Other', workspace: 'app', body: 'rebase' },
  }
  const items = (...es: AgentEvent[]) => groupTurns(evs(...es)).flatMap((x) => x.items)
  expect(kinds(items(msg, relay, { type: 'message_resolved', id: 'm1', delivered: true }))).toEqual(['user'])
  expect(items(msg, relay).map((i) => [i.k, i.k === 'msg' && !!i.end])).toEqual([['msg', false]])
  expect(
    items(msg, { type: 'message_resolved', id: 'm1', delivered: false }).map((i) => i.k === 'msg' && i.end?.delivered),
  ).toEqual([false])
  // the tools around a delivered message fold as one
  const [turn] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('1'),
      res('1'),
      { ...msg, id: 'm' },
      call('2'),
      res('2'),
      { type: 'message_resolved', id: 'm', delivered: true },
      { type: 'assistant_text', text: 'last' },
      { type: 'turn_end', turn: 1 },
    ),
  )
  expect(kinds(collapse(turn!))).toEqual(['group', 'text'])
})

// DD-171: duckdock's calls read as acts: a feed reply its bubble (said), effects (create, comment) rows outside the
// fold, reads (ticket_get, feed_read) in it, a failed one an ordinary failed step.
test('duckdock calls: a feed reply a bubble, effects outside the fold, reads in it (DD-171)', () => {
  const [t] = groupTurns(
    evs(
      {
        type: 'user',
        text: 'Post on the project feed by chat "Other" …',
        origin: {
          kind: 'board',
          post: 'p1',
          author: { kind: 'chat', id: asSessionId('o'), title: 'Other' },
          why: 'tag',
          body: 'Is the schema free?',
        },
      },
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 'g', name: 'mcp__duckdock__ticket_get', input: { key: 'WKS-97' } },
      { type: 'tool_result', id: 'g', output: 'WKS-97: Schema', isError: false },
      { type: 'tool_call', id: 'b', name: 'mcp__duckdock__feed_read', input: {} },
      { type: 'tool_result', id: 'b', output: 'No new posts.', isError: false },
      { type: 'tool_call', id: 'r', name: 'Read', input: { file_path: 'src/a.ts' } },
      { type: 'tool_result', id: 'r', output: '1\tx', isError: false },
      { type: 'tool_call', id: 'p', name: 'mcp__duckdock__feed_post', input: { text: 'Yes, take it', parent: 'p1' } },
      { type: 'tool_result', id: 'p', output: 'Posted 3a42793f.', isError: false },
      {
        type: 'tool_call',
        id: 'c',
        name: 'mcp__duckdock__ticket_create',
        input: { items: [{ ref: 'a', title: 'Chat header', body: '' }] },
      },
      { type: 'tool_result', id: 'c', output: 'a: DD-170 https://x/DD-170', isError: false },
      { type: 'tool_call', id: 'x', name: 'mcp__duckdock__ticket_comment', input: { key: 'WKS-9', text: 'Hm' } },
      { type: 'tool_result', id: 'x', output: 'no such ticket', isError: true },
      { type: 'assistant_text', text: 'replied' },
      { type: 'turn_end', turn: 1 },
    ),
  )
  const shown = collapse(t!)
  expect(ids(shown)).toEqual(['user', 'group', 'p', 'c', 'x', 'text'])
  const g = shown[1]!
  expect(g.k === 'group' && [ids(g.items), foldCaption(g.steps)]).toEqual([
    ['g', 'b', 'r'],
    'read WKS-97, the feed, 1 file',
  ])
  expect((shown[2] as Tool).said).toMatchObject({
    reply: true,
    text: 'Yes, take it',
    to: { body: 'Is the schema free?', author: { title: 'Other' } },
  })
})

// DD-172: a line chat's factory_* calls are its words to the factory (told), never folded; its next message from the
// factory after an ask is that ask's reply.
test("a line chat's factory calls: words to the factory outside the fold, an enqueue an act (DD-172)", () => {
  const [t] = groupTurns(
    evs(
      {
        type: 'user',
        text: 'duckdock factory: your task',
        origin: { kind: 'factory', note: 'task', ticket: 'WKS-120', body: 'your task' },
      },
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 'r', name: 'mcp__duckdock__factory_result', input: { text: '# WKS-120\n\nDone.' } },
      { type: 'tool_result', id: 'r', output: 'Result recorded.', isError: false },
      {
        type: 'tool_call',
        id: 'd',
        name: 'mcp__duckdock__factory_dispute',
        input: { criterion: 'c2', why: 'An owner step.' },
      },
      { type: 'tool_result', id: 'd', output: 'ok', isError: false },
      { type: 'tool_call', id: 'q', name: 'mcp__duckdock__factory_enqueue', input: { key: 'WKS-97' } },
      { type: 'tool_result', id: 'q', output: 'WKS-97 is proposed', isError: false },
      { type: 'turn_end', turn: 1 },
    ),
  )
  const shown = collapse(t!)
  expect(ids(shown)).toEqual(['user', 'r', 'd', 'q'])
  expect(shown.slice(1).map((i) => !!(i as Tool).told)).toEqual([true, true, false])
})

// DD-178: three or more posts and wakes in a row with one chat fold into one thread across turns, at its last member;
// the agent's texts to the human stay; two stay as they are, and a message of the human ends a run.
test('board threads: three posts with one chat fold into a thread at its last member; two, or a break, do not (DD-178)', () => {
  const wake = (post: string, body: string): AgentEvent => ({
    type: 'user',
    text: `Post on the project feed by chat "Other" … ${body}`,
    origin: { kind: 'board', post, author: { kind: 'chat', id: asSessionId('o'), title: 'Other' }, why: 'reply', body },
  })
  const thread: AgentEvent[] = [
    wake('p1', 'Does your plan touch hub.ts?'),
    { type: 'turn_start', turn: 1 },
    {
      type: 'tool_call',
      id: 'a',
      name: 'mcp__duckdock__feed_post',
      input: { text: 'Ours do not overlap', parent: 'p1' },
    },
    { type: 'tool_result', id: 'a', output: 'Posted x.', isError: false },
    { type: 'assistant_text', text: 'I replied.' },
    { type: 'turn_end', turn: 1 },
    wake('p2', 'Accepted, stage 1 started\nmore'),
    { type: 'turn_start', turn: 2 },
    { type: 'assistant_text', text: 'Stage 1 has started.' },
    { type: 'turn_end', turn: 2 },
  ]
  const folded = view(evs(...thread)).shown.map((s) => kinds(s))
  expect(folded).toEqual([['text'], ['thread', 'text']])
  const t = view(evs(...thread)).shown[1]![0]!
  expect(t.k === 'thread' && [t.run.seqs.length, t.run.last, t.run.chat.title]).toEqual([
    3,
    'Accepted, stage 1 started',
    'Other',
  ])
  const broken = view(evs(...thread.slice(0, 6), { type: 'user', text: 'go on' }, ...thread.slice(6))).shown
  expect(broken.flat().some((s) => s.k === 'thread')).toBe(false)
})

// DD-78: a card between a turn's opening message and its turn_start goes after that message. A card during a turn sits
// among its items by time, and no fold spans it; one after a turn's end goes after its footer; an untimed one after all.
test('lane cards: where cardAt puts them, and no fold spans one (DD-78)', () => {
  const opener = evs(
    { type: 'user', text: 'OPENER' },
    { type: 'turn_start', turn: 1 },
    { type: 'assistant_text', text: 'done' },
  )
  expect(cardIn(opener, 1500)).toEqual({ n: 0, j: 1 })
  const second = evs(
    { type: 'user', text: 'first' },
    { type: 'turn_start', turn: 1 },
    { type: 'turn_end', turn: 1 },
    { type: 'user', text: 'second' },
    { type: 'turn_start', turn: 2 },
    { type: 'assistant_text', text: 'reply' },
  )
  expect(cardIn(second, 4500)).toEqual({ n: 1, j: 1 })
  const during = evs(
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    { type: 'assistant_text', text: 'before' },
    { type: 'user', text: 'steer' },
    { type: 'assistant_text', text: 'after' },
  )
  expect(cardIn(during, 3500)).toEqual({ n: 0, j: 2 })
  const ended = evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, { type: 'turn_end', turn: 1 })
  expect([cardIn(ended, 5000), cardIn(ended, 500), cardIn(ended, Infinity)]).toEqual([
    { n: 0, j: Infinity },
    { n: -1, j: 0 },
    { n: 1, j: 0 },
  ])
  // an approval row keeps its time once its call comes
  const asked = evs(
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    { type: 'approval_request', id: 'x', tool: 'Bash', input: { command: 'ls' } },
    { type: 'approval_resolved', id: 'x', decision: 'allow' },
    { type: 'tool_call', id: 'x', name: 'Bash', input: { command: 'ls' } },
  )
  expect(cardIn(asked, 3500)).toEqual({ n: 0, j: 2 })
  const reads = evs(
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    ...['a', 'b', 'c', 'd', 'e', 'f'].flatMap((id): AgentEvent[] => [
      { type: 'tool_call', id, name: 'Read', input: { file_path: `/${id}` } },
      res(id),
    ]),
    { type: 'turn_end', turn: 1 },
  )
  const at = reads.find((e) => e.type === 'tool_call' && e.id === 'd')!.ts - 1
  const shown = view(reads, [at]).shown[0]!
  expect(shown.map((g) => (g.k === 'group' ? g.items.length : g.k))).toEqual(['user', 3, 3])
  expect(cardIn(reads, at)).toEqual({ n: 0, j: 2 })
})

test('a step or message with a part not shown lists it (omittedIn)', () => {
  const es = evs(
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts' } },
    { type: 'tool_result', id: 'e', output: 'ok', isError: false },
    { type: 'assistant_text', text: '[text too large to show]' },
    { type: 'turn_end', turn: 1 },
  ).map((e) =>
    e.seq === 3 ? { ...e, omitted: 'patch (6.0 MB)' } : e.seq === 4 ? { ...e, omitted: 'text (5.1 MB)' } : e,
  )
  const [t] = groupTurns(es)
  expect(t!.items.map((i) => omittedIn(i).map((e) => e.seq))).toEqual([[3], [4]])
})

// What useCleared keeps of a chat: from the last /clear on, the rest behind one line (hidden); events rewound away
// (DD-88) behind another, and a clear among them folds nothing.
test('/clear folds what came before the last clear; rewound events leave, a rewound clear folds nothing (DD-88)', () => {
  const kept = (es: SessionEvent[]) => {
    let out: ReturnType<typeof useCleared> | undefined
    renderToString(createElement(() => ((out = useCleared(es)), null)))
    return [out!.hidden, out!.rewound, out!.events.map((e) => e.seq)]
  }
  const clear: AgentEvent[] = [
    { type: 'user', text: '/clear' },
    { type: 'turn_start', turn: 9 },
    { type: 'cleared' },
    { type: 'turn_end', turn: 9 },
  ]
  const before: AgentEvent[] = [
    { type: 'user', text: 'old ask' },
    { type: 'turn_start', turn: 1 },
    { type: 'assistant_text', text: 'old answer' },
    { type: 'turn_end', turn: 1 },
  ]
  expect(kept(evs(...before, ...clear, { type: 'user', text: 'new' }))).toEqual([6, 0, [7, 8, 9]])
  expect(kept(evs(...before, ...clear, { type: 'user', text: 'mid' }, ...clear))[0]).toBe(11)
  expect(kept(evs(...before))).toEqual([0, 0, [1, 2, 3, 4]])
  const reset = evs(
    ...before,
    { type: 'user', text: 'rewound ask' },
    { type: 'turn_start', turn: 2 },
    { type: 'cleared' },
    { type: 'assistant_text', text: 'rewound answer' },
    { type: 'turn_end', turn: 2 },
    { type: 'rewound', to: 4 },
  )
  expect(kept(reset)).toEqual([0, 5, [1, 2, 3, 4, 10]])
  const [t] = groupTurns(evs({ type: 'rewound', to: 0 }, { type: 'cleared' }))
  expect(kinds(t!.items)).toEqual(['switch', 'switch'])
})

const todos = (done: number): TodoItem[] =>
  ['Read the handler', 'Fix the guard', 'Run the tests'].map((text, i) => ({
    text,
    status: i < done ? 'done' : i === done ? 'active' : 'pending',
  }))

test("todos: the last list in full, an earlier one a folded row outside the tools' fold; a todo call shows only when it failed", async () => {
  // recorded: claude's TodoWrite, its list, then a subagent's call and the main agent's
  const rec = groupTurns(await recorded('claude-todos'))
  expect(rec.flatMap((t) => collapse(t)).map((i) => i.k)).toEqual(['todos', 'group'])
  const [t] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 'ts', name: 'ToolSearch', input: { query: 'select:x' } },
      { type: 'tool_result', id: 'ts', output: '{}', isError: false },
      { type: 'tool_call', id: 'a', name: 'TodoWrite', input: {} },
      { type: 'tool_result', id: 'a', output: 'ok', isError: false },
      { type: 'todos', items: todos(0) },
      ...['b1', 'b2', 'b3'].flatMap((id) => [call(id), res(id)]),
      { type: 'tool_call', id: 'b', name: 'TodoWrite', input: { todos: 'x' } },
      { type: 'tool_result', id: 'b', output: 'InputValidationError: todos', isError: true },
      { type: 'todos', items: todos(1) },
      { type: 'turn_end', turn: 1 },
    ),
  )
  expect(
    collapse(t!).map((i) =>
      i.k === 'todos' ? `todos${i.fold ? ' folded' : ''}` : i.k === 'group' ? ids(i.items).join() : i.k,
    ),
  ).toEqual(['todos folded', 'b1,b2,b3,b', 'todos'])
  // after a /clear no earlier list is the last: it folds
  const cleared = groupTurns(evs({ type: 'todos', items: todos(0) }, { type: 'cleared' }))[0]!.items
  expect(cleared.map((i) => i.k === 'todos' && i.fold)).toEqual([true, false])
})

test("only a chat's latest review card shows", () => {
  const card = (n: number): AgentEvent => ({
    type: 'review',
    review: {
      session: asSessionId('s'),
      workspace: asWorkspaceId('w'),
      rounds: [
        {
          round: n,
          sha: 'abc',
          reviewer: asSessionId('r'),
          agent: 'codex',
          pass: true,
          criteria: [],
          notes: '',
          findings: [],
          since: null,
          ts: 0,
        },
      ],
    },
  })
  const items: Item[] = groupTurns(evs(card(1), { type: 'assistant_text', text: 'x' }, card(2))).flatMap((x) => x.items)
  expect(items.map((i) => [i.k, i.seq])).toEqual([
    ['text', 2],
    ['review', 3],
  ])
})

// The turn line's state, one per case: the host offline wins, then the human's wait, then a retry or compaction going
// on; background commands keep it after the turn.
test('turn line: what the line at the transcript end shows', () => {
  const todo: TodoItem[] = [{ text: 'a', status: 'active' }]
  const [retry, compact, text] = evs(
    { type: 'notice', kind: 'retry', text: 'stream closed', n: 2, of: 5 },
    { type: 'notice', kind: 'compact', text: '' },
    { type: 'assistant_text', text: 'hi' },
  )
  const cases: [Parameters<typeof turnLine>, ReturnType<typeof turnLine>][] = [
    [[{ status: 'idle' }, true], undefined],
    [[{ status: 'released', bg: 0 }, true], undefined],
    [[{ status: 'working', todos: todo }, true, text], { k: 'work', todos: todo }],
    [[{ status: 'working', todos: [{ text: 'a', status: 'done' }] }, true], { k: 'work' }],
    [[{ status: 'working' }, true, retry], { k: 'retry', text: 'Retrying the request 2/5 · stream closed' }],
    [[{ status: 'working' }, true, compact], { k: 'compact' }],
    [[{ status: 'needs-approval' }, true], { k: 'ask', plan: false }],
    [[{ status: 'needs-approval', planSeq: 4 }, true], { k: 'ask', plan: true }],
    [[{ status: 'needs-approval' }, false], { k: 'off' }],
    [[{ status: 'idle', bg: 2 }, true], { k: 'bg', n: 2 }],
  ]
  for (const [args, want] of cases) expect(turnLine(...args)).toEqual(want)
})

// The app showed a message rewound away as held (its y/n bar stayed), where the TUI and hostd dropped it.
test('a held message: not resolved, not rewound away, not an auto one', () => {
  const m = (id: string, auto?: 'task'): AgentEvent => ({
    type: 'message',
    id,
    from: asSessionId('o'),
    fromTitle: 'Other',
    workspace: 'w',
    text: id,
    ...(auto && { auto }),
  })
  const es = evs(
    m('kept'),
    m('rewound'),
    { type: 'rewound', to: 1 },
    m('resolved'),
    { type: 'message_resolved', id: 'resolved', delivered: true },
    m('auto', 'task'),
  )
  expect(heldMessages(es).map((e) => e.id)).toEqual(['kept'])
})
