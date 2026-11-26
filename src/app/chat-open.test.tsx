/** @jsxImportSource react */
// A chat's rows open through its one state (chat.tsx's open map, by openKey): Show in chat sets it, a rerender keeps it.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode, useState } from 'react'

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
let done = () => {}
afterEach(() => done())
async function mount(events: AgentEvent[]) {
  let el: ReactNode = null,
    more: (es: AgentEvent[]) => void = () => {}
  Object.assign(globalThis, {
    document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
  })
  function Host() {
    const [es, setEs] = useState(events)
    more = (x) => setEs((s) => [...s, ...x])
    el = Chat({
      k: 'h/s',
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
  done = () => (s.renderer.destroy(), delete (globalThis as { document?: unknown }).document)
  return {
    text: () => html(el),
    opens: () =>
      all(el).find((e) => e.type === Opens.Provider)!.props.value as { toggle: (k: number, shown: boolean) => void },
    act: async (f: () => unknown) => (await act(async () => void f()), await draw()),
    more: (es: AgentEvent[]) => act(async () => more(es)).then(draw),
  }
}

test("Show in chat opens a subagent's card in a closed fold by state, the fold with it", async () => {
  const c = await mount(turn)
  expect(c.text()).not.toContain('data-tool="ag"') // the fold is closed: no body
  let shown = false
  await c.act(() => (shown = openTool({ tool: 'ag' } as BgTask)))
  expect(shown).toBe(true)
  expect(c.text()).toMatch(/<details class="tool" data-tool="ag" open="">/)
  expect(openTool({ tool: 'none' } as BgTask)).toBe(false)
})

test('a row the human opened stays open as new events come', async () => {
  const c = await mount(turn.slice(0, 4)) // one step: its own row, closed, no body
  expect(c.text()).not.toContain('its body')
  await c.act(() => c.opens().toggle(3, false)) // the Bash row's openKey: its call's seq
  expect(c.text()).toContain('its body')
  await c.more([{ type: 'assistant_text', text: 'later' }])
  expect(c.text()).toContain('later')
  expect(c.text()).toContain('its body')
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
    { type: 'turn_end', turn: 1 },
  ])
  expect(c.text()).not.toContain('<span class="sum">bg</span>') // the fold is closed
  let shown = false
  await c.act(() => (shown = openTool({ tool: 'bg' } as BgTask)))
  expect(shown).toBe(true)
  expect(c.text()).toContain('<span class="sum">bg</span>')
})
