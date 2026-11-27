import { afterEach, expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { fmtTime } from '../client/look.ts'
import { createMockClient } from '../client/mock.ts'
import { foldCaption, foldHead } from '../client/steps.ts'
import { state, timer } from '../client/store.ts'
import { askChanges, ticketEditOf } from '../client/tools.ts'
import { collapse, duration, groupTurns, type Item, type Tool } from '../client/transcript.ts'
import type { HostState } from '../client/types.ts'
import { setLang } from '../i18n/index.ts'
import { asSessionId, asWorkspaceId } from '../ids.ts'
import { CODEX_PLAN, type AgentEvent, type BgTask, type SessionEvent } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { ApprovalStrip } from './chat-composer.tsx'
import { GroupRow } from './chat-group.tsx'
import { OpenEvent, Deliver, ItemView, Omitted, Opens, PendingBubble } from './chat-rows.tsx'
import { retryOf, retrySend } from './chat-turns.ts'
import { Chat } from './chat.tsx'

afterEach(() => setLang('en'))

// Events one second apart from ts 1000.
const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const call = (id: string, name = 'Bash'): AgentEvent => ({ type: 'tool_call', id, name, input: { command: id } })
const res = (id: string, isError = false): AgentEvent => ({ type: 'tool_result', id, output: 'ok', isError })
const kinds = (xs: { k: string }[]) => xs.map((x) => x.k)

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
  // no turn_start: from the first event
  expect(duration(groupTurns(evs({ type: 'assistant_text', text: 'a' }, { type: 'turn_end', turn: 1 }))[0]!)).toBe(1000)
})

test('tools: call+result by id, orphan result, approval merged by id or its own row', () => {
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
  expect(turn!.items.flatMap((i) => (i.k === 'done' ? [[i.e.id, i.call]] : []))).toEqual([['orphan', undefined]]) // DD-180
})

test('collapse groups steps and their intermediate text, leaving the answer and unanswered approvals visible', () => {
  const done = groupTurns(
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
  )[0]!
  const shown = collapse(done)
  expect(kinds(shown)).toEqual(['group', 'text'])
  expect(shown[0]!.k === 'group' && foldHead(shown[0]!.steps, shown[0]!.texts).count).toBe('3 tool uses, 1 message')
  expect(shown[0]!.k === 'group' && foldCaption(shown[0]!.steps)).toBe('read 2 files, 1 edit, 1 ✕')

  // A text after a background command whose end comes in a later turn says the agent waits: it folds in.
  // Its end inside the turn: the text after it is the answer again.
  const bg = (end: boolean) =>
    collapse(
      groupTurns(
        evs(
          { type: 'turn_start', turn: 1 },
          call('1'),
          res('1'),
          call('2'),
          res('2'),
          { type: 'tool_call', id: '3', name: 'Bash', input: { command: 'bun test', run_in_background: true } },
          res('3'),
          ...(end ? [res('3')] : []),
          { type: 'assistant_text', text: 'tests run' },
          { type: 'turn_end', turn: 1 },
        ),
      )[0]!,
    )
  expect(kinds(bg(false))).toEqual(['group'])
  expect(kinds(bg(true))).toEqual(['group', 'text'])

  // the group's head sums its edits' lines (a failed edit changed nothing)
  const edits = collapse(
    groupTurns(
      evs(
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: '1', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x\ny', new_string: 'z' } },
        res('1'),
        { type: 'tool_call', id: '2', name: 'Write', input: { file_path: 'b.ts', content: '1\n2\n3\n' } },
        res('2'),
        { type: 'tool_call', id: '3', name: 'Edit', input: { file_path: 'c.ts', old_string: 'q', new_string: 'w' } },
        res('3', true),
        { type: 'turn_end', turn: 1 },
      ),
    )[0]!,
  )
  expect(edits[0]!.k === 'group' && foldHead(edits[0]!.steps)).toEqual({
    count: '3 tool uses',
    kinds: ['edit'],
    failed: 1,
    add: 4,
    del: 2,
  })

  const two = collapse(
    groupTurns(
      evs({ type: 'turn_start', turn: 1 }, call('1'), res('1'), call('2'), res('2'), { type: 'turn_end', turn: 1 }),
    )[0]!,
  )
  expect(two).toMatchObject([{ k: 'group' }])

  const one = collapse(
    groupTurns(evs({ type: 'turn_start', turn: 1 }, call('1'), res('1'), { type: 'turn_end', turn: 1 }))[0]!,
  )
  expect(kinds(one)).toEqual(['tool'])

  const thinking = collapse(
    groupTurns(
      evs({ type: 'turn_start', turn: 1 }, { type: 'thinking', text: 'hm' }, call('1', 'Read'), res('1'), {
        type: 'turn_end',
        turn: 1,
      }),
    )[0]!,
  )
  expect(thinking[0]!.k === 'group' && foldHead(thinking[0]!.steps)).toMatchObject({
    count: '1 tool use',
    kinds: ['think', 'read'],
  })

  // A running fourth call belongs to the same group.
  const running = collapse(
    groupTurns(
      evs({ type: 'turn_start', turn: 1 }, call('1'), res('1'), call('2'), res('2'), call('3'), res('3'), call('4')),
    )[0]!,
  )
  expect(running).toMatchObject([{ k: 'group' }])
  expect(running[0]!.k === 'group' && running[0]!.items.map((x) => x.k === 'tool' && x.id)).toEqual([
    '1',
    '2',
    '3',
    '4',
  ])

  // a call still running while later ones end (codex): inside the group too
  const long = collapse(
    groupTurns(
      evs({ type: 'turn_start', turn: 1 }, call('1'), ...['2', '3', '4', '5'].flatMap((id) => [call(id), res(id)])),
    )[0]!,
  )
  expect(long).toMatchObject([{ k: 'group' }])
  expect(long[0]!.k === 'group' && long[0]!.items.length).toBe(5)

  const asking = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('1'),
      call('2'),
      call('3'),
      { type: 'approval_request', id: 'q', tool: 'Bash', input: {} },
      call('5'),
    ),
  )[0]!
  expect(collapse(asking).map((x) => (x.k === 'tool' ? x.id : x.k))).toEqual(['group', 'q', '5']) // the approval in view
})

test('a trailing answer stays outside the group when the turn ends or is interrupted', () => {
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
  // only the transcript's last entry previews closed: an answer below, or a later turn, folds it whole
  const last = (...tail: AgentEvent[]) => collapse(groupTurns(evs(...head, ...tail))[0]!, [], true)
  expect(last()).toMatchObject([{ k: 'group', tail: true }])
  expect(last(answer)).toMatchObject([{ k: 'group', tail: false }, { k: 'text' }])
  expect(collapse(groupTurns(evs(...head))[0]!)).toMatchObject([{ k: 'group', tail: false }])
})

test("a Codex approval's own row is no step", () => {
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
  expect(codex([]).map((x) => (x.k === 'tool' ? x.id : x.k))).toEqual(['q', 'b']) // one step: no fold
  const two = codex([call('c'), res('c')])
  expect(two).toMatchObject([{ k: 'group' }])
  expect(two[0]!.k === 'group' && foldHead(two[0]!.steps).count).toBe('2 tool uses')
})

test('a fold says what was done, commands with their result, and keeps its lines; ToolSearch shows nowhere and counts in no fold', () => {
  const turn = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 'ts', name: 'ToolSearch', input: { query: 'select:mcp__duckdock__feed_post' } },
      { type: 'tool_result', id: 'ts', output: '{"type":"tool_reference"}', isError: false },
      call('r1', 'Read'),
      res('r1'),
      { type: 'assistant_text', text: 'between' },
      call('r2', 'Read'),
      res('r2'),
      call('r3', 'Read'),
      res('r3'),
      { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x\ny', new_string: 'z' } },
      res('e'),
      call('b'),
      res('b'),
      { type: 'assistant_text', text: 'last' },
      { type: 'turn_end', turn: 1 },
    ),
  )[0]!
  expect(turn.items.some((i) => i.k === 'tool' && i.id === 'ts')).toBe(false)
  const [g] = collapse(turn)
  if (g?.k !== 'group') throw new Error('no fold')
  const head = () => renderToString(createElement(GroupRow, { g, open: false, toggle: () => {}, running: false }))
  expect(foldCaption(g.steps)).toBe('read 3 files, 1 edit, 1 command')
  // the head: its count, kinds and +/-; the caption only its tooltip
  const h = head().replaceAll('<!-- -->', '')
  expect(h).toContain('title="read 3 files, 1 edit, 1 command"')
  expect(h).toContain('<span>5 tool uses, 1 message</span>')
  expect(h).toContain('<span class="stat"><span class="add">+1</span> <span class="del">−2</span>')
  expect(h.split('</button>')[0]!.match(/<svg/g)).toHaveLength(4) // the chevron, then read, edit, shell once each
  setLang('ru')
  expect(foldCaption(g.steps)).toBe('прочитал 3 файла, 1 правка, 1 команда')
  // failed commands: their count and the failures
  const fails = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].flatMap((id) => [call(id), res(id, id === '9')]),
      { type: 'tool_call', id: 'g', name: 'Grep', input: { pattern: 'x' } },
      res('g'),
      { type: 'turn_end', turn: 1 },
    ),
  )[0]!
  const [f] = collapse(fails)
  expect(f?.k === 'group' && foldCaption(f.steps)).toBe('искал 1 раз, 9 команд, 1 ✕')
  // a file read three times is one file
  setLang('en')
  const read = (id: string): AgentEvent[] => [
    { type: 'tool_call', id, name: 'Read', input: { file_path: 'src/x.ts', offset: +id } },
    res(id),
  ]
  const again = groupTurns(
    evs({ type: 'turn_start', turn: 1 }, ...read('1'), ...read('2'), ...read('3'), call('b'), {
      type: 'turn_end',
      turn: 1,
    }),
  )[0]!
  const [a] = collapse(again)
  expect(a?.k === 'group' && foldCaption(a.steps)).toBe('read 1 file, 1 command')
})

test('the timer: tenths till an hour, a rounding that carries into the next unit', () => {
  setLang('ru')
  expect([4_400, 59_960, 80_300, 3_599_960, 3_725_000].map((ms) => timer(ms))).toEqual([
    '4.4с',
    '1м 0.0с',
    '1м 20.3с',
    '1ч 0м',
    '1ч 2м',
  ])
  expect([4_400, 80_600].map((ms) => timer(ms, false))).toEqual(['4с', '1м 21с'])
})

test('fmtTime: today, this week, older, another year', () => {
  const now = new Date(2026, 9, 14, 18, 0).getTime() // Wed
  const at = [
    new Date(2026, 9, 14, 14, 32),
    new Date(2026, 9, 12, 9, 5),
    new Date(2026, 9, 1, 14, 32),
    new Date(2025, 9, 14, 14, 32),
  ].map((d) => fmtTime(d.getTime(), now))
  expect(at).toEqual(['14:32', 'Mon 09:05', 'Oct 1, 14:32', 'Oct 14, 2025, 14:32'])
  setLang('ru')
  const ru = [new Date(2026, 9, 12, 9, 5), new Date(2026, 9, 1, 14, 32)].map((d) => fmtTime(d.getTime(), now))
  // The weekday's case is the ICU's: Пн on macOS, пн on Linux.
  expect(ru).toEqual([process.platform === 'linux' ? 'пн 09:05' : 'Пн 09:05', '1 окт., 14:32'])
})

test('ids are per turn: codex reuses approval id 0 in the next turn', () => {
  const ask: AgentEvent = { type: 'approval_request', id: '0', tool: 'Bash', input: { command: 'ls' } }
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      ask,
      { type: 'approval_resolved', id: '0', decision: 'allow' },
      { type: 'turn_end', turn: 1 },
      { type: 'turn_start', turn: 2 },
      ask,
    ),
  )
  expect(ts.map((x) => x.items.map((i) => i.k === 'tool' && [i.id, i.decision]))).toEqual([
    [['0', 'allow']],
    [['0', undefined]],
  ])
  expect(collapse(ts[1]!).map((i) => i.k)).toEqual(['tool'])
})

test('two pending approvals both stay cards', () => {
  const [turn] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('1'),
      call('2'),
      call('3'),
      { type: 'approval_request', id: 'p1', tool: 'Bash', input: {} },
      { type: 'approval_request', id: 'p2', tool: 'Edit', input: {} },
    ),
  )
  expect(collapse(turn!).map((x) => (x.k === 'tool' ? x.id : x.k))).toEqual(['group', 'p1', 'p2'])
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

test('a handoff after a turn is a row of its own; the next message opens a new turn', () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'done' },
      { type: 'turn_end', turn: 1 },
      { type: 'handoff', to: asSessionId('s2'), agent: 'codex' },
      { type: 'user', text: 'more' },
      { type: 'turn_start', turn: 2 },
    ),
  )
  expect(ts.map((x) => kinds(collapse(x)))).toEqual([['text'], ['handoff'], ['user']])
})

test("a fork's first message: its context is a folded card naming the source chat and its turns, the text a bubble below", () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'forked', from: asSessionId('src'), at: 2, agent: 'claude' },
      { type: 'user', text: 'check the plan', context: 'You continue a chat…' },
    ),
  )
  const u = ts.at(-1)!.items[0]!
  expect(u).toMatchObject({ k: 'user', ctx: { from: 'src', turns: 1 } })
  const html = renderToString(createElement(ItemView, { i: u, running: false, link: () => ({ title: 'schema move' }) }))
  expect(html).toContain('ctx-card')
  expect(html).toContain('Context from &quot;schema move&quot;')
  expect(html).toContain('1 turn · 1k characters')
  expect(html).toContain('check the plan')
})

test('subagent steps nest under their Agent call; an approval for one is a top-level row until answered', () => {
  const before = groupTurns(
    evs({ type: 'turn_start', turn: 1 }, call('ag', 'Agent'), { ...call('s1'), parent: 'ag' } as AgentEvent, {
      type: 'approval_request',
      id: 's1',
      tool: 'Bash',
      input: {},
    }),
  )[0]!
  expect(before.items.map((i) => [i.k, i.k === 'tool' && i.id, i.k === 'tool' && !!i.ask])).toEqual([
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
  expect(turn!.items.map((i) => [i.k, i.k === 'tool' && i.id])).toEqual([['tool', 'ag']])
  const [ag] = turn!.items as Tool[]
  expect(kinds(ag!.sub!)).toEqual(['text', 'tool'])
  const s1 = ag!.sub![1] as Tool
  expect([s1.result?.output, s1.ask?.id, s1.decision]).toEqual(['ok', 's1', 'allow'])
})

test("a background agent's end, after its placeholder result, is an entry of its own, also turns later", () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('ag', 'Agent'),
      res('ag'), // the placeholder
      { type: 'turn_end', turn: 1 },
      { type: 'tool_result', id: 'ag', output: 'all green', isError: false },
    ),
  )
  expect(ts.map((x) => kinds(collapse(x)))).toEqual([['tool'], ['done']])
  expect((ts[0]!.items[0] as Tool).result?.output).toBe('ok')
  const done = ts[1]!.items[0]!
  expect(done.k === 'done' && [done.e.output, done.call?.id]).toEqual(['all green', 'ag'])
})

test('a background command\'s end, turns later, is an entry of its own named by its call, not a "?" row', () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('b', 'Bash'),
      res('b'), // "Command running in background"
      { type: 'turn_end', turn: 1 },
      { type: 'tool_result', id: 'b', output: 'Background command finished', isError: false },
    ),
  )
  expect(ts.map((x) => kinds(collapse(x)))).toEqual([['tool'], ['done']])
  expect((ts[0]!.items[0] as Tool).result?.output).toBe('ok')
  const b = ts[1]!.items[0]!
  expect(b.k === 'done' && [b.call?.name, b.e.output]).toEqual(['Bash', 'Background command finished'])
})

// Every agent's background command ends with a second result: it folds among the turn's steps, its command once, and
// counts as no tool use (its call did). A subagent's end stays a row: its report is content.
test("a background command's end folds into its turn's tool group; a subagent's does not", () => {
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
  expect(shown.map((x) => x.k)).toEqual(['group', 'done'])
  const g = shown[0]!
  if (g.k !== 'group') throw new Error('no group')
  expect([g.steps.map((s) => s.preview), foldHead(g.steps).count]).toEqual([['r', 'b'], '1 tool use'])
  const html = renderToString(createElement(ItemView, { i: g.items[1]!, running: false }))
  const head = html.match(/<summary>(.*?)<\/summary>/)![1]!
  expect(head.split('>b<').length - 1).toBe(1) // the command once, no output line repeating it
  expect(head).not.toContain('completed')
})

// DD-180: the late result has no parent; its call, a subagent's, sits under the Agent row.
test("a subagent's background command's end goes under its Agent row, after the command", () => {
  const ts = groupTurns(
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
      { type: 'tool_result', id: 'sb', output: 'ok', isError: false, parent: 'ag' }, // the placeholder
      res('ag'),
      { type: 'turn_end', turn: 1 },
      { type: 'tool_result', id: 'sb', output: 'Background command finished', isError: false },
    ),
  )
  expect(ts.length).toBe(1)
  const ag = ts[0]!.items[0] as Tool
  expect(kinds(ag.sub!)).toEqual(['tool', 'done'])
  const d = ag.sub![1]!
  expect(d.k === 'done' && [d.call?.id, d.e.output]).toEqual(['sb', 'Background command finished'])
})

// Ids repeat (codex reuses them per process): a foreground sub call's id never claims a later parentless result.
test("a result reusing a subagent's foreground call id stays out of its Agent row", () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('ag', 'Agent'),
      { type: 'tool_call', id: 'c1', name: 'Bash', input: { command: 'rg' }, parent: 'ag' },
      { type: 'tool_result', id: 'c1', output: 'hit', isError: false, parent: 'ag' },
      res('ag'),
      { type: 'turn_end', turn: 1 },
      { type: 'turn_start', turn: 2 },
      { type: 'tool_result', id: 'c1', output: 'another process', isError: false }, // its call trimmed
      { type: 'turn_end', turn: 2 },
    ),
  )
  expect(kinds((ts[0]!.items[0] as Tool).sub!)).toEqual(['tool'])
  expect(kinds(ts[1]!.items)).toEqual(['done'])
})

// An answer whose request is not loaded makes no row and opens no turn: the next turn_start opens its own.
test('an approval answer without its request makes no row and no turn', () => {
  const ts = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'approval_resolved', id: 'gone', decision: 'allow' },
      { type: 'turn_start', turn: 2 },
      call('c'),
    ),
  )
  expect(ts.map((x) => [x.seq, x.n, kinds(x.items)])).toEqual([
    [1, 1, []],
    [4, 2, ['tool']],
  ])
})

// DD-180: its call trimmed out of the loaded events: a done line from its own text, never a "?" row; loaded, the full row.
test('a late result whose call is not loaded is a done line from its own text', () => {
  const late: AgentEvent = {
    type: 'tool_result',
    id: 'b',
    output: 'Background command finished\nexit 0',
    isError: false,
  }
  const html = (...es: AgentEvent[]) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(...es),
      }),
    )
  const [t] = groupTurns(evs({ type: 'turn_start', turn: 1 }, late))
  expect(t!.items.map((i) => [i.k, i.k === 'done' && i.call])).toEqual([['done', undefined]])
  const cut = html({ type: 'turn_start', turn: 1 }, late, { type: 'turn_end', turn: 1 })
  expect(cut).toContain('<span class="hint out">Background command finished</span>')
  expect(cut).not.toContain('<b>?</b>')
  const full = html({ type: 'turn_start', turn: 1 }, call('b'), res('b'), late, { type: 'turn_end', turn: 1 })
  expect(full).toContain('<b>Bash</b>')
})

test("shells: a run between turns is a turn of its own; its end joins it; the next message opens the agent's turn", () => {
  const ts = groupTurns(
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
  expect(ts.map((x) => [x.n, kinds(x.items)])).toEqual([
    [undefined, ['shell', 'shell']],
    [1, ['user']],
  ])
  expect(ts[0]!.items.map((i) => (i.k === 'shell' ? i.end?.exitCode : '?'))).toEqual([0, 1])
  expect(kinds(collapse(ts[0]!))).toEqual(['shell', 'shell'])
})

test("approval diffs: each codex change, input.diff as a fallback, claude's Edit input", () => {
  const diff = '@@ -1,2 +1,2 @@\n a\n-b\n+c'
  const cs = askChanges('Edit', {
    changes: [
      { path: 'x.ts', kind: { type: 'update' }, diff },
      { path: 'new.ts', kind: 'add', diff: 'one\ntwo\n' },
      { path: 'gone.ts', kind: 'delete', diff: 'old' },
    ],
    grantRoot: '/r',
  })
  expect(cs.map((c) => [c.path, c.add, c.del])).toEqual([
    ['x.ts', 1, 1],
    ['new.ts', 2, 0],
    ['gone.ts', 0, 1],
  ])
  expect(cs[0]!.lines.map((l) => `${l.k}${l.s}`)).toEqual([' a', '-b', '+c'])
  expect(askChanges('Edit', { changes: [{ path: 'x.ts' }], diff }).map((c) => [c.path, c.add, c.del])).toEqual([
    ['x.ts', 1, 1],
  ])
  expect(
    askChanges('Edit', { file_path: 'y.ts', old_string: 'a', new_string: 'b' }).map((c) => [c.path, c.add, c.del]),
  ).toEqual([['y.ts', 1, 1]])
  expect(askChanges('Bash', { command: 'ls' })).toEqual([])
})

test("a ticket_edit's approval: the question, the title before and after, the description's diff with unchanged ends folded", () => {
  const body = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')
  const ask = {
    type: 'approval_request',
    id: 'a',
    tool: 'mcp__duckdock__ticket_edit',
    input: { title: 'New', body: `Kind: code\n${body}` },
    before: { key: 'DD-74', title: 'Old', body, tracker: 'jira' },
    session: asSessionId('s'),
    seq: 1,
    ts: 0,
  } as const
  const html = renderToString(createElement(ApprovalStrip, { ask, approve: () => {} }))
  for (const s of [
    'Edit DD-74? title · description · Jira +1 −0',
    'Title: Old → New',
    'DD-74 description · +1 −0',
    'Kind: code',
    'line 3',
    '… 17 unchanged lines',
  ])
    expect(html).toContain(s)
  expect(html).not.toContain('line 4<') // past the context: folded
  const same = renderToString(createElement(ApprovalStrip, { ask: { ...ask, input: { body } }, approve: () => {} }))
  expect(same).toContain('DD-74: no change to its title or description')
  expect(same).toContain('Edit DD-74?<') // no field changes: no tracker name alone
  expect(
    renderToString(createElement(ApprovalStrip, { ask: { ...ask, before: undefined }, approve: () => {} })),
  ).toContain('&quot;title&quot;: &quot;New&quot;') // no read: its input
  // changed at both ends of 100 lines: the 98 between fold to their first and last 3 and a count
  const long = Array.from({ length: 100 }, (_, i) => `row ${i + 1}`),
    ends = [`ROW 1`, ...long.slice(1, 99), `ROW 100`].join('\n')
  const ed = ticketEditOf({
    tool: 'mcp__duckdock__ticket_edit',
    input: { body: ends },
    before: { key: 'DD-74', title: 'T', body: long.join('\n') },
  })!
  expect(ed.body!.lines.map((l) => `${l.k}${l.s}`)).toEqual([
    '-row 1',
    '+ROW 1',
    ' row 2',
    ' row 3',
    ' row 4',
    ' … 92 unchanged lines',
    ' row 97',
    ' row 98',
    ' row 99',
    '-row 100',
    '+ROW 100',
  ])
  expect([ed.body!.add, ed.body!.del, ed.folded]).toEqual([2, 2, 0])
})

test("an approval's change with no diff still shows its path", () => {
  const ask = {
    type: 'approval_request',
    id: 'a',
    tool: 'Edit',
    input: {
      changes: [
        { path: 'big.ts', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b' },
        { path: 'keys', kind: 'add', diff: '' },
      ],
    },
    session: asSessionId('s'),
    seq: 1,
    ts: 0,
  } as const
  expect(askChanges(ask.tool, ask.input).map((c) => c.path)).toEqual(['big.ts', 'keys'])
  expect(askChanges('Edit', { changes: [{ path: 'k2', kind: 'add', diff: '…' }] })[0]!.lines.length).toBe(1) // a file that is just "…"
  expect(renderToString(createElement(ApprovalStrip, { ask, approve: () => {} }))).toContain('its diff is not shown')
})

test('an approval cut for transport says how much is hidden', () => {
  const strip = (hidden?: number) =>
    renderToString(
      createElement(ApprovalStrip, {
        ask: {
          type: 'approval_request',
          id: 'a',
          tool: 'Bash',
          input: { command: 'ls' },
          hidden,
          session: asSessionId('s'),
          seq: 1,
          ts: 0,
        },
        approve: () => {},
      }),
    )
  expect(strip(1234)).toContain('1234 more characters of this request are not shown')
  expect(strip()).not.toContain('not shown')
})

test("a plan's approval is a message, not JSON; its strip has approve, deny and a hand-off menu", () => {
  const ask = {
    type: 'approval_request',
    id: 'p',
    tool: CODEX_PLAN,
    input: { plan: '## Steps\n\n1. **edit** it' },
  } as const
  const chat = (...more: AgentEvent[]) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'codex',
        status: 'needs-approval',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        strip: 'p',
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(
          { type: 'user', text: 'plan it' },
          { type: 'turn_start', turn: 1 },
          ask,
          { type: 'turn_end', turn: 1 },
          ...more,
        ),
      }),
    )
  expect(chat()).toContain('<strong>edit</strong>')
  expect(chat()).not.toContain('&quot;plan&quot;')
  expect(chat()).toContain('Plan · 1 step')
  expect(chat()).toMatch(/<div class="plan-block"><details open/)
  expect(chat({ type: 'approval_resolved', id: 'p', decision: 'deny' })).toContain('Plan · 1 step · denied')
  expect(chat({ type: 'approval_resolved', id: 'p', decision: 'allow' })).toMatch(
    /<details><summary><span class="chev">.*?<\/span>Plan · 1 step · approved</,
  )
  const html = renderToString(
    createElement(ApprovalStrip, {
      ask: { ...ask, session: asSessionId('s'), seq: 1, ts: 0 },
      approve: () => {},
      plan: { act: () => {}, hosts: () => ({ hosts: [] }) },
    }),
  )
  expect(html).toContain('Approve the plan?')
  for (const b of ['>Approve<', '>Deny<', '>Hand off<svg']) expect(html).toContain(b) // Hand off's chevron is an icon
  expect(html).toContain('aria-haspopup="menu"')
  expect(html).not.toContain('Steps')
})

test("a plan's three outcomes: approved, handed off (one block naming the chat that runs it), denied with the reason; the new chat mirrors it", () => {
  const ask = { type: 'approval_request', id: 'p', tool: 'ExitPlanMode', input: { plan: '1. do it' } } as const
  const link = (id: string) =>
    id === 'n' ? { title: 'Hosts archive', status: 'working' as const, open: () => {} } : { title: 'Archive review' }
  const chat = (events: SessionEvent[], from?: string) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link,
        image: () => new Promise<never>(() => {}),
        events,
        ...(from && { from: asSessionId(from) }),
      }),
    )
  const plan = (...more: AgentEvent[]) =>
    chat(evs({ type: 'user', text: 'plan it' }, { type: 'turn_start', turn: 1 }, ask, ...more))
  const handOff: AgentEvent[] = [
    { type: 'handoff', to: asSessionId('n'), agent: 'claude' },
    { type: 'approval_resolved', id: 'p', decision: 'deny', to: asSessionId('n') },
  ]
  const handed = plan(...handOff)
  expect(handed).toContain('Plan · 1 step · handed off')
  expect(handed).toMatch(/run by <button class="link">Hosts archive<\/button><span class="dim"> · working/)
  expect(handed).not.toContain('Continued in') // no row of its own
  expect(handed).not.toContain('denied')
  expect(handed).toMatch(/<details><summary>/) // folded
  expect(plan({ type: 'approval_resolved', id: 'p', decision: 'allow' })).toContain('Plan · 1 step · approved')
  const denied = plan({ type: 'approval_resolved', id: 'p', decision: 'deny', message: 'ask about the hub first' })
  expect(denied).toContain('Plan · 1 step · denied')
  expect(denied).toContain('«ask about the hub first»')
  expect(plan({ type: 'handoff', to: asSessionId('n'), agent: 'codex' })).toContain('Continued in Hosts archive') // an agent's hand-off keeps its row

  const mirror = chat(
    evs({ type: 'user', text: 'Implement this plan:\n\n1. do it', planFrom: asSessionId('s0') }),
    's0',
  )
  expect(mirror).toMatch(
    /<details><summary><span class="chev">.*?<\/span>plan from chat (<!-- -->)?«Archive review»<\/summary>/,
  ) // folded
  expect(mirror).not.toContain('Continued from')
  expect(chat(evs({ type: 'user', text: 'go on' }), 's0')).toContain('Continued from Archive review')
  setLang('ru')
  expect(plan(...handOff)).toContain('План · 1 шаг · передан')
  expect(chat(evs({ type: 'user', text: 'x', planFrom: asSessionId('s0') }), 's0')).toContain('план из чата')
})

test("steps: one row each with its kind icon, the agent's description as title, the error line, an edit's +/-, no body until opened; thinking folds to its first line", () => {
  const html = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'idle',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: evs(
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'thinking', text: 'I should check the rules first.\nThen edit.' },
        { type: 'turn_end', turn: 1 }, // a turn each: back-to-back steps would fold
        { type: 'turn_start', turn: 2 },
        {
          type: 'tool_call',
          id: 'b',
          name: 'Bash',
          input: { command: 'gh stack --help', description: 'Check gh-stack' },
        },
        { type: 'tool_result', id: 'b', output: 'Exit code 128\nStacked PRs let you', isError: true },
        { type: 'turn_end', turn: 2 },
        { type: 'turn_start', turn: 3 },
        { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts', old_string: 'x', new_string: 'y\nz' } },
        { type: 'tool_result', id: 'e', output: 'ok', isError: false },
        { type: 'assistant_text', text: 'done' },
        { type: 'turn_end', turn: 3 },
      ),
    }),
  )
  const rows = [...html.matchAll(/<details class="tool[^"]*"><summary(?: title="[^"]*")?>(.*?)<\/summary>/g)].map((m) =>
    m[1]!.replace(/<!-- -->/g, ''),
  )
  // icons by a path of theirs: brain, x (a failed step), pencil
  const icon = (r: string, d: string) => r.startsWith('<svg') && r.slice(0, r.indexOf('</svg>')).includes(`d="${d}`)
  expect([icon(rows[0]!, 'M12 18V5'), icon(rows[1]!, 'M18 6 6 18'), icon(rows[2]!, 'M21.174')]).toEqual([
    true,
    true,
    true,
  ])
  const text = rows.map((r) => r.replace(/<svg.*?<\/svg>/, ''))
  expect(text).toEqual([
    '<b>Thought</b><span class="sum">I should check the rules first.</span>',
    '<b>Check gh-stack</b><span class="sum">gh stack --help</span><span class="run-end err">✕ exit 128 · 1.0s</span>',
    '<b>Update</b><span class="sum">a.ts</span><span class="stat" title="a.ts"><span class="add">+2</span> <span class="del">−1</span></span>',
  ])
  expect(html).toContain('<summary title="1.0s">') // a step's duration, call to result
  expect(html).toContain('<div class="think-body">')
  // A closed step holds no body: its input, output or diff render once it opens (a hundred closed edits: none of them).
  expect(html).not.toContain('<pre class="log')
})

test('a turn an error ended says failed, not interrupted; a cut turn still says interrupted', () => {
  const html = (events: SessionEvent[], status: 'idle' | 'error' = 'error') =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status,
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events,
      }),
    )
  const failed = html(
    evs(
      { type: 'user', text: 'go' },
      { type: 'error', message: 'agent start failed: claude executable not found on PATH' },
    ),
  )
  expect(failed).toContain('>failed<!-- --> · ')
  expect(failed).not.toContain('interrupted')
  const cut = html(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'a' },
      { type: 'user', text: 'next' },
      { type: 'turn_start', turn: 2 },
    ),
    'idle',
  )
  expect(cut).toContain('<div class="foot muted">interrupted<!-- --> · ') // muted, not red: the user stopped it
})

test('a failed last turn leads with Retry (y), which resends its message; a later message, a turn_end or a relay: none', () => {
  const go = evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, { type: 'error', message: 'boom' })
  expect(retryOf(go)).toMatchObject({ type: 'user', text: 'go' })
  expect(
    retryOf(evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, { type: 'turn_end', turn: 1 })),
  ).toBeUndefined()
  expect(
    retryOf(evs({ type: 'user', text: 'go' }, { type: 'error', message: 'boom' }, { type: 'user', text: 'again' })),
  ).toBeUndefined()
  expect(retryOf(evs({ type: 'user', text: 'x', relay: 'm1' }, { type: 'error', message: 'boom' }))).toBeUndefined()
  const html = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'error',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: go,
      retry: () => {},
    }),
  )
  expect(html).toContain('<div class="foot err"><button class="primary sm">Retry turn<kbd>y</kbd></button>')
})

// The human's decision (design chat-quiet, section 2): the icon says how it ended, the row has no done or failed word.
test('a step done with no output and one an interrupt cut read apart', () => {
  const grep = { type: 'tool_call', id: 'g', name: 'Grep', input: { pattern: 'x' } } as const
  const row = (...more: AgentEvent[]) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, grep, ...more, {
          type: 'turn_end',
          turn: 1,
        }),
      }),
    ).match(/<details class="tool[^"]*"><summary[^>]*>(.*?)<\/summary>/)![1]!
  expect(row({ type: 'tool_result', id: 'g', output: '', isError: false })).not.toContain('interrupted')
  expect(row()).toContain('<span class="hint">interrupted</span>')
})

test("a background task's end: the chat's background mark or x, a title of its own, no done or failed word; never a dot", () => {
  const html = (isError: boolean) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(
          { type: 'user', text: 'go' },
          { type: 'turn_start', turn: 1 },
          call('b'),
          res('b'),
          { type: 'turn_end', turn: 1 },
          { type: 'tool_result', id: 'b', output: 'bye', isError },
        ),
      }),
    )
  const row = (h: string) => h.match(/<details class="tool done[^"]*"[^>]*><summary>(.*?)<\/summary>/)![1]!
  expect(row(html(false))).toMatch(/^<span class="glyph">◑<\/span><b>Background task<\/b>/) // MARK_LOOK.bg
  expect(row(html(true))).toMatch(/^<svg[^>]*><path d="M18 6 6 18".*<b>Background task<\/b>/)
  for (const h of [html(false), html(true)]) expect(row(h)).not.toMatch(/>(done|failed)</)
  expect(html(false)).not.toContain('class="dot')
})

// The human's decision (design chat-quiet, section 2): a step row stays quiet. A turn for each step: no fold.
test('a step row: a refusal says so, an allow goes to its tooltip; its output on hover only; an agent row has no done word', () => {
  const html = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'idle',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: evs(
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'a' } },
        call('a'),
        { type: 'approval_resolved', id: 'a', decision: 'allow' },
        res('a'),
        { type: 'turn_end', turn: 1 },
        { type: 'turn_start', turn: 2 },
        { type: 'approval_request', id: 'n', tool: 'Bash', input: { command: 'n' } },
        { type: 'approval_resolved', id: 'n', decision: 'never' },
        { type: 'turn_end', turn: 2 },
        { type: 'turn_start', turn: 3 },
        call('ag', 'Agent'),
        res('ag'),
        { type: 'turn_end', turn: 3 },
      ),
    }),
  )
  const rows = [
    ...html.matchAll(/<details class="tool[^"]*"[^>]*><summary(?: title="([^"]*)")?>(.*?)<\/summary>/g),
  ].map((m) => [m[1], m[2]!.replace(/<!-- -->/g, '').replace(/<svg.*?<\/svg>/, '')])
  expect(rows[0]).toEqual([expect.stringMatching(/^allowed · /), expect.not.stringContaining('allowed')])
  expect(rows[0]![1]).toContain('<span class="hint out">ok</span>') // the first output line: on hover or focus
  expect(rows[1]![1]).toContain('<span class="err">never allowed this session</span>')
  expect(rows[2]![1]).toMatch(/^<b>Subagent<\/b>/)
  expect(rows[2]![1]).not.toMatch(/\bdone\b/)
  expect(rows[2]![1]).toContain('<span class="out"> · ok</span>') // a success's report: on hover or focus
})

test("an opened step reads its allow; a background task's failure is in err; a late result keeps its title", () => {
  const [t1] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      { type: 'approval_request', id: 'a', tool: 'Bash', input: { command: 'a' } },
      call('a'),
      { type: 'approval_resolved', id: 'a', decision: 'always' },
      res('a'),
      { type: 'tool_result', id: 'gone', output: 'connection refused', isError: true },
      { type: 'tool_result', id: 'late', output: 'finished', isError: false },
    ),
  )
  const html = (i: Item) =>
    renderToString(
      createElement(
        Opens.Provider,
        { value: { isOpen: () => true, toggle: () => {} } },
        createElement(ItemView, { i, running: false }),
      ),
    ).replace(/<!-- -->/g, '')
  const [step, failed, late] = t1!.items
  expect(html(step!)).toContain('<div class="decided">always allowed</div>')
  expect(html(failed!)).toContain('<span class="err">connection refused</span>')
  expect(html(late!)).toContain('<b>Background task</b>')
})

test('a subagent outliving its turn (a codex child) keeps its steps, results and progress under its Agent call', () => {
  const ts = groupTurns(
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
  expect(ts.map((x) => kinds(x.items))).toEqual([['user', 'tool'], ['user']])
  const ag = ts[0]!.items[1] as Tool
  expect(kinds(ag.sub!)).toEqual(['tool', 'text'])
  expect((ag.sub![0] as Tool).result?.output).toBe('hit')
  expect(ag.step).toMatchObject({ text: 'WebSearch', tools: 4 })
})

test('a step or message with a part not shown has a line to open it, which opens that event', () => {
  const events = evs(
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'e', name: 'Edit', input: { file_path: 'a.ts' } },
    { type: 'tool_result', id: 'e', output: 'ok', isError: false },
    { type: 'assistant_text', text: '[text too large to show]' },
    { type: 'turn_end', turn: 1 },
  ).map((e) =>
    e.seq === 3 ? { ...e, omitted: 'patch (6.0 MB)' } : e.seq === 4 ? { ...e, omitted: 'text (5.1 MB)' } : e,
  )
  const chat = createElement(Chat, {
    k: 'h/s',
    agent: 'claude',
    status: 'idle',
    ws: 'w',
    dir: '/w',
    approve: () => {},
    changes: () => {},
    link: () => ({ title: '' }),
    image: () => new Promise<never>(() => {}),
    events,
  })
  const html = renderToString(createElement(OpenEvent.Provider, { value: () => {} }, chat)).replace(/<!-- -->/g, '') // main.tsx's: the host's pager
  expect(html).toMatch(/<\/details><button class="link small omitted">⋯ patch \(6\.0 MB\) not shown — open<\/button>/)
  expect(html).toContain('⋯ text (5.1 MB) not shown — open')
  // none (a paired device: no terminal to page it in): only that it is not shown
  expect(renderToString(chat).replace(/<!-- -->/g, '')).toContain(
    '<span class="dim small omitted">⋯ patch (6.0 MB) not shown</span>',
  )
  const opened: number[] = []
  const [b] = Omitted({ evs: [events[2]!], open: (seq) => opened.push(seq) }) as { props: { onClick: () => void } }[]
  b!.props.onClick()
  expect(opened).toEqual([3])
})

test('/clear: what came before the last cleared marker folds behind one line; a later clear folds again', () => {
  const html = (events: SessionEvent[]) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events,
      }),
    )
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
  const out = html(evs(...before, ...clear, { type: 'user', text: 'new ask' }))
  expect(out).toContain('6 earlier events — show')
  expect(out).toContain('Context cleared')
  expect(out).toContain('new ask')
  expect(out).not.toContain('old ask')
  const again = html(evs(...before, ...clear, { type: 'user', text: 'mid ask' }, ...clear))
  expect(again).toContain('11 earlier events — show')
  expect(again).not.toContain('mid ask')
  expect(html(evs(...before))).toContain('old ask') // no clear: nothing folds
})

test('held messages: only the one y / n answer shows the keys', () => {
  const msg = (id: string): AgentEvent => ({
    type: 'message',
    id,
    from: asSessionId('o'),
    fromTitle: 'Other',
    workspace: 'w',
    text: id,
  })
  const html = renderToString(
    createElement(
      Deliver.Provider,
      { value: { keyed: 'm2', act: () => {} } },
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(msg('m1'), msg('m2')),
      }),
    ),
  )
  expect(html.match(/<kbd>y<\/kbd>/g)?.length).toBe(1)
  expect(html.indexOf('<kbd>y</kbd>')).toBeGreaterThan(html.indexOf('>m2<'))
})

test('a running command: its age and live lines, named by its row alone; ended, its duration and exit code', () => {
  const html = (events: SessionEvent[], status: 'working' | 'idle') =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status,
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events,
      }),
    )
  state.outputs.set('h/s#t', 'PASS a.test\nPASS b.test\n')
  state.outputs.set('h/s#sh', 'building\n')
  try {
    const run = html(
      evs(
        { type: 'shell', id: 'sh', command: 'make' },
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm test' } },
      ),
      'working',
    )
    expect(run).toContain('<pre class="log live">PASS a.test\nPASS b.test</pre>')
    expect(run).toContain('<pre class="log live">building</pre>')
    // the row names the running command; the working line does not repeat it, nor shows a tip
    expect(run).not.toContain('working-step')
    expect(run).not.toContain('working-tip')
    const done = html(
      evs(
        { type: 'shell', id: 'sh', command: 'make' },
        { type: 'shell_end', id: 'sh', output: 'boom', exitCode: 2 },
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm test' } },
        { type: 'tool_result', id: 't', output: 'PASS', isError: false },
        { type: 'turn_end', turn: 1 },
      ),
      'idle',
    )
    expect(done).not.toContain('log live')
    expect(done).toContain('<span class="run-end err">✕ exit 2 · 1.0s</span>')
    expect(done).toContain('<span class="run-end">1.0s</span>')
  } finally {
    state.outputs.clear()
  }
})

// A codex sub-agent's spawn and a codex terminal end after their turn: a running background task (BgTask.tool) keeps
// them running, with their age and output, not "interrupted".
test('a call a running background task carries on runs past its turn', () => {
  const html = () =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'codex',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(
          { type: 'user', text: 'go' },
          { type: 'turn_start', turn: 1 },
          { type: 'tool_call', id: 'a', name: 'Agent', input: { description: 'look' }, kind: 'agent' },
          { type: 'turn_end', turn: 1 }, // a turn each: two calls would fold
          { type: 'turn_start', turn: 2 },
          { type: 'tool_call', id: 't', name: 'Bash', input: { command: 'npm run dev' } },
          { type: 'turn_end', turn: 2 },
        ),
      }),
    )
  const task = (id: string, kind: BgTask['kind']): BgTask => ({
    id,
    kind,
    description: id,
    tool: id,
    status: 'running',
    startedAt: 1,
  })
  state.outputs.set('h/s#t', 'listening on 3000\n')
  try {
    expect(html()).not.toContain('listening on 3000') // no task: the turn's end ended them
    expect(html()).toContain('interrupted')
    state.hosts = [
      {
        name: 'h',
        sessions: [{ id: asSessionId('s'), tasks: [task('a', 'agent'), task('t', 'bash')] }],
      } as unknown as HostState,
    ]
    const on = html()
    expect(on).toContain('<pre class="log live">listening on 3000</pre>')
    expect(on).not.toContain('interrupted')
  } finally {
    state.outputs.clear()
    state.hosts = []
  }
})

test("review: only the chat's latest card shows, its latest round in full and the ones before as a line", () => {
  const round = (n: number, pass: boolean | null, state: 'open' | 'fixed' = 'open') => ({
    round: n,
    sha: `${n}234567890`,
    reviewer: asSessionId(`r${n}`),
    agent: 'codex' as const,
    pass,
    notes: '',
    since: n > 1 ? '1 commit(s), 1 file(s)' : null,
    ts: 1,
    criteria: [{ id: 'c1', text: 'the task is done', pass: !!pass, evidence: 'read it' }],
    findings: [
      {
        id: `r${n}f1`,
        file: 'src/a.ts',
        line: 7,
        text: 'off by one',
        state,
        ...(state === 'fixed' && { sha: '9a0e3b1c' }),
      },
    ],
  })
  const card = (...rounds: ReturnType<typeof round>[]): AgentEvent => ({
    type: 'review',
    review: { session: asSessionId('s'), workspace: asWorkspaceId('w'), rounds },
  })
  const events = evs(
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    card(round(1, null)),
    { type: 'turn_end', turn: 1 },
    card(round(1, false, 'fixed'), round(2, true)),
  )
  const ts = groupTurns(events)
  expect(
    ts
      .flatMap((x) => x.items)
      .filter((i) => i.k === 'review')
      .map((i) => i.seq),
  ).toEqual([5])
  const html = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'idle',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events,
    }),
  ).replaceAll('<!-- -->', '')
  expect(html).toContain('APPROVE')
  expect(html).toContain('src/a.ts:7')
  expect(html).toContain('fixed by 9a0e3b1')
  expect(html).toContain('1 commit(s), 1 file(s) since r1')
  expect(html).toContain('r1 · 1234567 · REJECT · 1 finding')
})

test("a chat retry resends the failed send's rid and makes one user message", async () => {
  const mock = createMockClient(),
    host = mock.hosts()[0]!
  const s = host.sessions.find((x) => x.id === 'l001')! // its turn failed: codex exited
  const events = () => mock.call(host.name, 'session.events', { session: s.id, since: 0 })
  await until(async () => (await events()).some((e) => e.type === 'error') || null, 5000, 'the failed turn')
  const failed = retryOf(await events())!
  expect(failed.text).toBe('port the build to node 22')
  const rids: unknown[] = []
  const call: typeof mock.call = (h, m, p) => (
    m === 'session.send' && rids.push('rid' in p && p.rid),
    mock.call(h, m, p)
  )
  // Retry pressed twice, then once more after an answer it lost: one send of the failed message, by its rid.
  await Promise.all([retrySend(call, host.name, failed), retrySend(call, host.name, failed)])
  await retrySend(call, host.name, failed) // the mock's send is synchronous: each call is done here
  expect(new Set(rids).size).toBe(1)
  const again = (await events()).filter((e) => e.type === 'user' && e.seq > failed.seq)
  expect(again.map((e) => e.type === 'user' && e.text)).toEqual(['port the build to node 22'])
})

// A delivered message renders nothing (its relay shows the words): the model drops it, so it splits no fold.
test('a delivered message leaves the model; the tools around it fold as one', () => {
  const [turn] = groupTurns(
    evs(
      { type: 'turn_start', turn: 1 },
      call('1'),
      res('1'),
      call('2'),
      res('2'),
      { type: 'message', id: 'm', from: asSessionId('o'), fromTitle: 'other', workspace: 'w', text: 'hi' },
      call('3'),
      res('3'),
      { type: 'message_resolved', id: 'm', delivered: true },
      { type: 'assistant_text', text: 'last' },
      { type: 'turn_end', turn: 1 },
    ),
  )
  expect(kinds(turn!.items)).toEqual(['tool', 'tool', 'tool', 'text'])
  expect(kinds(collapse(turn!))).toEqual(['group', 'text'])
})

test('read steps: empty output hides the line count; skills and instructions show their own titles', () => {
  setLang('en')
  const render = (c: Extract<AgentEvent, { type: 'tool_call' }>, output = '') => {
    const [t1] = groupTurns(
      evs(
        { type: 'turn_start', turn: 1 },
        c,
        { type: 'tool_result', id: c.id, output, isError: false },
        { type: 'turn_end', turn: 1 },
      ),
    )
    return renderToString(createElement(ItemView, { i: t1!.items[0]!, running: false })).replace(/<!-- -->/g, '')
  }
  const emptyRead = render({
    type: 'tool_call',
    id: 'r1',
    name: 'read_file',
    input: { Path: '/repo/a.ts' },
    locations: [{ path: '/repo/a.ts' }],
  })
  expect(emptyRead).toContain('<b>Read</b>')
  expect(emptyRead).not.toContain('Read 0 lines')
  expect(emptyRead).not.toContain('class="hint')

  const fullRead = render(
    {
      type: 'tool_call',
      id: 'r2',
      name: 'Read',
      input: { file_path: '/repo/a.ts' },
      locations: [{ path: '/repo/a.ts' }],
    },
    '     1→one\n     2→two\n',
  )
  expect(fullRead).toContain('<span class="hint">Read 2 lines</span>')

  const skill = render({
    type: 'tool_call',
    id: 's1',
    name: 'read_file',
    input: { Path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' },
    locations: [{ path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' }],
  })
  expect(skill).toContain('<b>caveman-help</b>')
  expect(skill).not.toContain('Read 0 lines')

  const claudeSkillRead = render(
    {
      type: 'tool_call',
      id: 's2',
      name: 'Read',
      input: { file_path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' },
      locations: [{ path: '/Users/vk/.agents/skills/caveman-help/SKILL.md' }],
    },
    '     1→---\n     2→name: caveman-help\n',
  )
  expect(claudeSkillRead).toContain('<b>caveman-help</b>')
  expect(claudeSkillRead).toContain('<span class="hint">Read 2 lines</span>')
  expect(claudeSkillRead).not.toContain('1→---')

  const inst = render({
    type: 'tool_call',
    id: 'i1',
    name: 'read_file',
    input: { Path: '/repo/.agents/rules/frontends.md' },
    locations: [{ path: '/repo/.agents/rules/frontends.md' }],
  })
  expect(inst).toContain('<b>Instruction</b>')
  expect(inst).toContain('frontends.md')
  expect(inst).not.toContain('Read 0 lines')
})

test('PendingBubble shows determinate upload progress and indeterminate sending state; Chat hides it once user arrives', () => {
  setLang('en')
  const uploading = renderToString(
    createElement(PendingBubble, {
      p: {
        text: 'check screenshot',
        atts: [
          { name: 'a.png', mime: 'image/png', bytes: 2048, data: 'AAAA', n: 1, url: 'data:image/png;base64,AAAA' },
        ],
        baseSeq: 2,
        progress: { done: 50, total: 100 },
      },
    }),
  ).replace(/<!-- -->/g, '')
  expect(uploading).toContain('msg-user pending msg-in')
  expect(uploading).toContain('Uploading…')
  expect(uploading).toContain('50%')
  expect(uploading).toContain('width:50%')
  expect(uploading).not.toContain('send-prog indet')

  const sending = renderToString(
    createElement(PendingBubble, {
      p: { text: 'hello agy', atts: [], baseSeq: 2, progress: null },
    }),
  ).replace(/<!-- -->/g, '')
  expect(sending).toContain('send-prog indet')
  expect(sending).toContain('Sending…')

  const baseProps = {
    k: 'h/s',
    agent: 'antigravity' as const,
    status: 'idle' as const,
    ws: 'w',
    dir: '/d',
    approve: () => {},
    changes: () => {},
    link: () => ({ title: '' }),
    image: async () => ({ mime: 'image/png', data: '' }),
    pendingSend: { text: 'hello agy', atts: [], baseSeq: 1, progress: null },
  }
  const before = renderToString(
    createElement(Chat, { ...baseProps, events: evs({ type: 'user', text: 'earlier' }) }),
  ).replace(/<!-- -->/g, '')
  expect(before).toContain('msg-user pending msg-in')
  expect(before).toContain('hello agy')
  // Foreign user event (another client or board relay) never hides our pending bubble
  const foreign = renderToString(
    createElement(Chat, {
      ...baseProps,
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'from another client' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(foreign).toContain('msg-user pending msg-in')
  expect(foreign).toContain('hello agy')
  // Even a matching text does not hide an attachment upload still in progress
  const stillUploading = renderToString(
    createElement(Chat, {
      ...baseProps,
      pendingSend: {
        text: 'hello agy',
        atts: [{ name: 'a.png', mime: 'image/png', bytes: 3, data: 'AAAA', n: 1, url: '' }],
        baseSeq: 1,
        progress: { done: 50, total: 100 },
      },
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'hello agy' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(stillUploading).toContain('msg-user pending msg-in')
  expect(stillUploading).toContain('50%')
  const after = renderToString(
    createElement(Chat, {
      ...baseProps,
      events: evs({ type: 'user', text: 'earlier' }, { type: 'user', text: 'hello agy' }),
    }),
  ).replace(/<!-- -->/g, '')
  expect(after).not.toContain('msg-user pending')
  expect(after.match(/hello agy/g)?.length).toBe(1)
})
