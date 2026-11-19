/** @jsxImportSource react */
// A turn's chrome (DD-169): no agent head above it, a short footer, the working line's tip unless turned off.
import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { Chat } from './chat.tsx'
import { setPrefs } from './prefs.ts'

const chat = (status: 'idle' | 'working', ...es: AgentEvent[]) =>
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
      events: es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent),
    }),
  )
const turn = (n: number, model: string, costUsd: number): AgentEvent[] => [
  { type: 'user', text: `task ${n}` },
  { type: 'turn_start', turn: n },
  { type: 'assistant_text', text: `done ${n}` },
  { type: 'turn_end', turn: n, model, costUsd },
]
const foots = (h: string) =>
  [...h.matchAll(/<div class="foot"[^>]*>(.*?)<\/div>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, ''))

test('no agent head; the footer names the model short and only when it changes, its cost in cents', () => {
  setPrefs({ showCost: true })
  const h = chat(
    'idle',
    ...turn(1, 'claude-opus-5-5', 2.323),
    ...turn(2, 'claude-opus-5-5', 0.004),
    ...turn(3, 'claude-sonnet-4-5', 0.44),
  )
  expect(h).not.toContain('class="agent"')
  expect(h).not.toContain('agent-mark')
  const f = foots(h)
  expect(f).toHaveLength(3)
  expect(f[0]).toContain(' · opus 5.5 · $2.32')
  expect(f[1]).not.toContain('opus')
  expect(f[1]).toContain(' · &lt;$0.01')
  expect(f[2]).toContain(' · sonnet 4.5 · $0.44')
  expect(h).not.toContain('claude-opus-5-5')
})

test('the working line: a tip under it by default, none with tips off', () => {
  const working = () => chat('working', { type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 })
  setPrefs({ tips: undefined })
  expect(working()).toContain('class="working-tip"')
  setPrefs({ tips: false })
  const h = working()
  expect(h).toContain('class="working"')
  expect(h).not.toContain('working-tip')
  setPrefs({ tips: true })
  expect(working()).toContain('class="working-tip"')
})
