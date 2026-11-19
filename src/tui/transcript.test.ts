import { expect, test } from 'bun:test'

import { asSessionId, asWorkspaceId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { tree } from './transcript.tsx'

test('the transcript leaves out a todo call and its result, unless it failed; earlier lists fold; ToolSearch never shows', () => {
  const es: AgentEvent[] = [
    { type: 'tool_call', id: 'ts', name: 'ToolSearch', input: { query: 'select:mcp__duckdock__board_post' } },
    { type: 'tool_result', id: 'ts', output: '{"type":"tool_reference"}', isError: false },
    { type: 'tool_call', id: 'a', name: 'TodoWrite', input: {} },
    { type: 'tool_result', id: 'a', output: 'ok', isError: false },
    { type: 'todos', items: [{ text: 'x', status: 'pending' }] },
    { type: 'tool_call', id: 'b', name: 'TodoWrite', input: {} },
    { type: 'tool_result', id: 'b', output: 'bad', isError: true },
    { type: 'todos', items: [{ text: 'x', status: 'done' }] },
  ]
  const nodes = tree(es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: i }) as SessionEvent))
  expect(nodes.map((n) => [n.e.type, 'id' in n.e ? n.e.id : undefined, !!n.res?.isError, !!n.fold])).toEqual([
    ['todos', undefined, false, true],
    ['tool_call', 'b', true, false],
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
  const nodes = tree(
    [card(1), { type: 'assistant_text', text: 'x' }, card(2)].map(
      (e, i) => ({ ...e, session: 's', seq: i + 1, ts: i }) as SessionEvent,
    ),
  )
  expect(nodes.map((n) => [n.e.type, n.e.seq])).toEqual([
    ['assistant_text', 2],
    ['review', 3],
  ])
})
