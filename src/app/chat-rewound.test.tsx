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

test("a reset chat: the rewound events' line shows them, then hides them again", async () => {
  const events = evs(
    { type: 'user', text: 'first ask' },
    { type: 'turn_start', turn: 1 },
    { type: 'assistant_text', text: 'first answer' },
    { type: 'turn_end', turn: 1 },
    { type: 'user', text: 'rewound ask' },
    { type: 'turn_start', turn: 2 },
    { type: 'cleared' }, // rewound away too: it folds nothing
    { type: 'assistant_text', text: 'rewound answer' },
    { type: 'turn_end', turn: 2 },
    { type: 'rewound', to: 4 },
  )
  let el: ReactNode = null
  // Chat marks itself read while the window is visible: the one bit of a DOM it needs mounted.
  Object.assign(globalThis, {
    document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
  })
  // Chat's hooks in OpenTUI's test renderer, its tree read and pressed without a DOM (factory-harness.tsx's way).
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
  const line = () => all(el).find((e) => e.type === 'button' && /rewound events/.test(html(e)))!
  const press = async () => {
    await act(async () => line().props.onClick())
    await act(async () => void (await s.renderOnce()))
  }
  await act(async () => void (await s.renderOnce()))
  expect(html(line())).toContain('5 rewound events — show')
  expect(html(el)).not.toContain('rewound answer')
  await press()
  expect(html(line())).toContain('5 rewound events — hide')
  expect(html(el)).toContain('rewound answer')
  expect(html(el)).toContain('first answer')
  expect(html(el)).not.toContain('earlier event')
  await press()
  expect(html(line())).toContain('5 rewound events — show')
  expect(html(el)).not.toContain('rewound answer')
  s.renderer.destroy()
  delete (globalThis as { document?: unknown }).document
})
