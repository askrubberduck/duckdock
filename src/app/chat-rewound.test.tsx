/** @jsxImportSource react */
// DD-88: after a reset, the rewound events' line shows them and hides them again.
import { expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ReactNode } from 'react'

import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { Chat } from './chat.tsx'
import { all, html } from './factory-harness.tsx'

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const turn = (n: number, ask: string, answer: string): AgentEvent[] => [
  { type: 'user', text: ask },
  { type: 'turn_start', turn: n },
  { type: 'assistant_text', text: answer },
  { type: 'turn_end', turn: n },
]

// Chat's hooks in OpenTUI's test renderer, its tree read and pressed without a DOM (factory-harness.tsx's way).
async function mount(events: SessionEvent[]) {
  let el: ReactNode = null
  // Chat marks itself read while the window is visible: the one bit of a DOM it needs mounted.
  Object.assign(globalThis, {
    document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
  })
  function Host() {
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
      events,
    })
    return <text>chat</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => void (await s.renderOnce()))
  const button = () => all(el).find((e) => e.type === 'button' && /rewound events/.test(html(e)))!
  return {
    line: () => html(button()),
    text: () => html(el),
    press: async () => {
      await act(async () => button().props.onClick())
      await act(async () => void (await s.renderOnce()))
    },
    done: () => (s.renderer.destroy(), delete (globalThis as { document?: unknown }).document),
  }
}

test("a reset chat: the rewound events' line shows them, then hides them again", async () => {
  const c = await mount(
    evs(
      ...turn(1, 'first ask', 'first answer'),
      { type: 'user', text: 'rewound ask' },
      { type: 'turn_start', turn: 2 },
      { type: 'cleared' }, // rewound away too: it folds nothing
      { type: 'assistant_text', text: 'rewound answer' },
      { type: 'turn_end', turn: 2 },
      { type: 'rewound', to: 4 },
    ),
  )
  expect(c.line()).toContain('5 rewound events — show')
  expect(c.text()).not.toContain('rewound answer')
  await c.press()
  expect(c.line()).toContain('5 rewound events — hide')
  expect(c.text()).toContain('rewound answer')
  expect(c.text()).toContain('first answer')
  expect(c.text()).not.toContain('earlier event')
  await c.press()
  expect(c.line()).toContain('5 rewound events — show')
  expect(c.text()).not.toContain('rewound answer')
  c.done()
})

test('a /clear after the reset folds only what came live before it: the rewound events still show and hide', async () => {
  const c = await mount(
    evs(
      ...turn(1, 'first ask', 'first answer'),
      ...turn(2, 'rewound ask', 'rewound answer'),
      { type: 'rewound', to: 4 },
      { type: 'user', text: '/clear' },
      { type: 'turn_start', turn: 3 },
      { type: 'cleared' },
      { type: 'turn_end', turn: 3 },
      ...turn(4, 'new ask', 'new answer'),
    ),
  )
  expect(c.line()).toContain('4 rewound events — show')
  expect(c.text()).not.toContain('rewound answer')
  expect(c.text()).not.toContain('first answer')
  await c.press()
  expect(c.line()).toContain('4 rewound events — hide')
  expect(c.text()).toContain('rewound answer')
  expect(c.text()).not.toContain('first answer') // still behind the clear's fold
  expect(c.text()).toContain('new answer')
  await c.press()
  expect(c.line()).toContain('4 rewound events — show')
  expect(c.text()).not.toContain('rewound answer')
  c.done()
})
