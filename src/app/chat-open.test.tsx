/** @jsxImportSource react */
// A chat's rows open through its one state (chat.tsx's open map, by openKey): Show in chat sets it, a rerender keeps it.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ContextType, type ReactNode, useState } from 'react'

import { rowKey } from '../client/transcript.ts'
import { asSessionId } from '../ids.ts'
import type { AgentEvent, BgTask, SessionEvent } from '../protocol.ts'
import { Opens } from './chat-rows.tsx'
import { Chat, openTool } from './chat.tsx'
import { all, html } from './factory-harness.tsx'

const evs = (es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const call = (id: string, name = 'Bash'): AgentEvent => ({ type: 'tool_call', id, name, input: { command: id } })
const res = (id: string, output = 'ok'): AgentEvent => ({ type: 'tool_result', id, output, isError: false })
const turn: AgentEvent[] = [
  { type: 'user', text: 'go' },
  { type: 'turn_start', turn: 1 },
  call('x'),
  res('x', 'x said\nits body'),
  call('ag', 'Agent'),
  res('ag', 'agent report'),
  call('y'),
  res('y'),
  { type: 'turn_end', turn: 1 },
]

// Chat's hooks in OpenTUI's test renderer, its tree read without a DOM (chat-rewound.test.tsx's way); more: new events.
const done: (() => void)[] = []
afterEach(() => {
  done.splice(0).forEach((f) => f())
  delete (globalThis as { document?: unknown }).document
})
async function mount(events: AgentEvent[], k = 'h/s') {
  let el: ReactNode = null,
    more: (es: AgentEvent[]) => void = () => {}
  Object.assign(globalThis, {
    document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
  })
  function Host() {
    const [es, setEs] = useState(events)
    more = (x) => setEs((s) => [...s, ...x])
    el = Chat({
      k,
      agent: 'claude',
      status: 'idle',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: evs(es),
    })
    return <text>chat</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const draw = () => act(async () => void (await s.renderOnce()))
  await draw()
  done.push(() => s.renderer.destroy())
  return {
    text: () => html(el),
    opens: () => all(el).find((e) => e.type === Opens.Provider)!.props.value as ContextType<typeof Opens>,
    act: async (f: () => unknown) => (await act(async () => void f()), await draw()),
    more: async (es: AgentEvent[]) => {
      await act(async () => more(es))
      await draw()
    },
  }
}

test("Show in chat opens a subagent's card in a closed fold by state, the fold with it", async () => {
  const c = await mount(turn)
  expect(c.text()).not.toContain('data-tool="ag"') // the fold is closed: no body
  let shown = false
  await c.act(() => (shown = openTool('h/s', { tool: 'ag' } as BgTask)))
  expect(shown).toBe(true)
  expect(c.text()).toMatch(/<details class="tool" data-tool="ag" open="">/)
  expect(openTool('h/s', { tool: 'none' } as BgTask)).toBe(false)
})

test('a row the human opened stays open as new events come', async () => {
  const c = await mount(turn.slice(0, 4)) // one step: its own row, closed, no body
  expect(c.text()).not.toContain('its body')
  await c.act(() => c.opens().toggle(rowKey(3), false)) // the Bash row's openKey: its call's seq
  expect(c.text()).toContain('its body')
  await c.more([{ type: 'assistant_text', text: 'later' }])
  expect(c.text()).toContain('later')
  expect(c.text()).toContain('its body')
})

test('a group restores both previews after closing and leaves the answer below', async () => {
  const c = await mount([
    { type: 'turn_start', turn: 1 },
    call('read-config'),
    res('read-config'),
    { type: 'assistant_text', text: 'Checking the fix.\nHere are the details.' },
    call('run-checks'),
  ])
  const expectPreview = () => {
    expect(c.text()).toMatch(/fold-preview.*Checking the fix\..*run-checks/)
    expect(c.text()).not.toContain('Here are the details.')
  }
  expectPreview()
  await c.act(() => c.opens().toggle('g:2', false))
  expect(c.text()).toContain('Here are the details.')
  await c.more([res('run-checks'), { type: 'assistant_text', text: 'The checks passed.' }])
  expect(c.text()).toContain('aria-expanded="true"')
  await c.act(() => c.opens().toggle('g:2', true))
  expectPreview()
  expect(c.text()).toMatch(/fold-preview.*Checking the fix\..*The checks passed\./)
  await c.more([{ type: 'turn_end', turn: 1 }])
  expectPreview()
  expect(c.text()).toMatch(/fold-preview.*Checking the fix\..*The checks passed\./)
})

// Regression: the running strip's Show in chat of a background command, its row still its only card.
test('Show in chat of a running background command opens the fold that holds its row', async () => {
  const c = await mount([
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    call('x'),
    res('x'),
    { type: 'tool_call', id: 'bg', name: 'Bash', input: { command: 'bg', run_in_background: true } },
    res('bg', 'started'),
    call('latest'),
    res('latest'),
    { type: 'turn_end', turn: 1 },
  ])
  expect(c.text()).not.toContain('<span class="sum">bg</span>') // the fold is closed
  let shown = false
  await c.act(() => (shown = openTool('h/s', { tool: 'bg' } as BgTask)))
  expect(shown).toBe(true)
  expect(c.text()).toContain('<span class="sum">bg</span>')
})

// A board run's first member's text as the agent got it opens apart from the run: their keys once were one number.
const wake = (post: string, body: string): AgentEvent => ({
  type: 'user',
  text: `Post on the project feed by chat "Other" … ${body}`,
  origin: { kind: 'board', post, author: { kind: 'chat', id: asSessionId('o'), title: 'Other' }, why: 'reply', body },
})
const THREAD: AgentEvent[] = [
  wake('p1', 'Does your plan touch hub.ts?'),
  { type: 'turn_start', turn: 1 },
  {
    type: 'tool_call',
    id: 'a',
    name: 'mcp__duckdock__feed_post',
    input: { text: 'Ours do not overlap', parent: 'p1' },
  },
  { type: 'tool_result', id: 'a', output: 'Posted x.', isError: false },
  { type: 'turn_end', turn: 1 },
  wake('p2', 'Accepted'),
]

test("a thread and its first message's text as the agent got it open apart", async () => {
  const c = await mount(THREAD),
    raw = 'class="log">Post on the project feed by chat &quot;Other&quot; … Does your plan'
  await c.act(() => c.opens().toggle('t:1', false)) // the thread: its first member's seq
  expect(c.text()).toContain('Ours do not overlap')
  expect(c.text()).not.toContain(raw)
  await c.act(() => c.opens().toggle('c:1', false)) // its first member's as-got text
  expect(c.text()).toContain(raw)
  expect(c.text()).toContain('Ours do not overlap')
})

test('Show in chat opens the card in the chat it was asked for, not in a subchat with the same tool ids', async () => {
  const parent = await mount(turn, 'h/p'),
    sub = await mount(turn, 'h/sub')
  await parent.more([{ type: 'assistant_text', text: 'later' }]) // the parent's finder registered again, last
  await parent.act(() => openTool('h/p', { tool: 'ag' } as BgTask))
  expect(parent.text()).toContain('data-tool="ag" open=""')
  expect(sub.text()).not.toContain('data-tool="ag"')
})
