import { expect, test } from 'bun:test'

import { asSessionId, asWorkspaceId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { turnsOf } from './transcript.tsx'

test('the transcript leaves out a todo call and its result, unless it failed; earlier lists fold; ToolSearch never shows', () => {
  const es: AgentEvent[] = [
    { type: 'tool_call', id: 'ts', name: 'ToolSearch', input: { query: 'select:mcp__duckdock__feed_post' } },
    { type: 'tool_result', id: 'ts', output: '{"type":"tool_reference"}', isError: false },
    { type: 'tool_call', id: 'a', name: 'TodoWrite', input: {} },
    { type: 'tool_result', id: 'a', output: 'ok', isError: false },
    { type: 'todos', items: [{ text: 'x', status: 'pending' }] },
    { type: 'tool_call', id: 'b', name: 'TodoWrite', input: {} },
    { type: 'tool_result', id: 'b', output: 'bad', isError: true },
    { type: 'todos', items: [{ text: 'x', status: 'done' }] },
  ]
  const items = turnsOf(es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: i }) as SessionEvent)).flatMap(
    (x) => x.shown,
  )
  expect(
    items.map((i) => [
      i.k,
      i.k === 'tool' ? i.id : undefined,
      i.k === 'tool' && !!i.result?.isError,
      i.k === 'todos' && i.fold,
    ]),
  ).toEqual([
    ['todos', undefined, false, true],
    ['tool', 'b', true, false],
    ['todos', undefined, false, false],
  ])
})

test("the transcript keeps only a chat's latest review card", () => {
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
  const items = turnsOf(
    [card(1), { type: 'assistant_text', text: 'x' }, card(2)].map(
      (e, i) => ({ ...e, session: 's', seq: i + 1, ts: i }) as SessionEvent,
    ),
  ).flatMap((x) => x.shown)
  expect(items.map((i) => [i.k, i.seq])).toEqual([
    ['text', 2],
    ['review', 3],
  ])
})
