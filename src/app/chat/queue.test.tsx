/** @jsxImportSource react */
import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import type { QueuedMessage, SessionEvent } from '../../protocol.ts'
import { asSessionId } from '../../protocol/ids.ts'
import { Chat } from './chat.tsx'
import { QueueStrip } from './queue.tsx'

const q = (id: string, text: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id,
  text,
  at: 1000,
  ...extra,
})

const renderQueue = (props: Parameters<typeof QueueStrip>[0]) =>
  renderToString(createElement(QueueStrip, props)).replaceAll('<!-- -->', '')

test('QueueStrip: nothing while empty; Send now where the agent can steer, else Interrupt and send; edit and remove always', () => {
  const noop = () => {}
  expect(renderQueue({ items: [], canSteer: true, disabled: false, onAct: noop })).toBe('')

  const html = renderQueue({
    items: [q('1', 'Run check next')],
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(html).toContain('aria-label="Send now"')
  expect(html).toContain('aria-label="Move to composer"')
  expect(html).toContain('aria-label="Remove from queue"')

  // Antigravity mid-turn (canSteer: false): the button says that it stops the turn
  const agy = renderQueue({
    items: [q('1', 'After turn')],
    canSteer: false,
    disabled: false,
    onAct: noop,
  })
  expect(agy).not.toContain('aria-label="Send now"')
  expect(agy).toContain('aria-label="Interrupt and send"')
  expect(agy).toContain('aria-label="Move to composer"')
  expect(agy).toContain('aria-label="Remove from queue"')

  // Paused while idle: canSteer=true (via canSteerQueued) shows Send now
  const paused = renderQueue({
    items: [q('1', 'Paused item')],
    paused: true,
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(paused).toContain('aria-label="Send now"')
})

test('QueueStrip: sending state disables actions; pending hides once real row arrives; Chat omits queued PendingBubble', () => {
  const noop = () => {}
  const sending = renderQueue({
    items: [q('1', 'Steered now', { sending: true })],
    pending: {
      text: 'Uploading file',
      atts: [],
      baseSeq: 1,
      progress: null,
      queued: true,
      rid: 'r2',
    },
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(sending).toContain('<b>Queued · 2</b>')
  expect(sending).toContain('disabled=""')

  // Its row arrives (by rid): the pending row goes on that frame, counted once, though another row went meanwhile
  const arrived = renderQueue({
    items: [q('2', 'Uploading file', { rid: 'r2' })],
    pending: {
      text: 'Uploading file',
      atts: [],
      baseSeq: 1,
      progress: null,
      queued: true,
      rid: 'r2',
    },
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(arrived).toContain('<b>Queued · 1</b>')
  expect(arrived).not.toContain('role="status"')

  // Chat does not render PendingBubble when pendingSend.queued is true
  const events: SessionEvent[] = [
    { type: 'user', session: asSessionId('s'), seq: 1, ts: 1000, text: 'hi' },
    { type: 'turn_start', session: asSessionId('s'), seq: 2, ts: 2000, turn: 1 },
  ]
  const chatHtml = renderToString(
    createElement(Chat, {
      k: 'h/s',
      events,
      agent: 'claude',
      status: 'working',
      ws: 'w',
      dir: '/tmp',
      changes: noop,
      link: () => ({ title: '' }),
      image: async () => ({ mime: 'image/png', data: '' }),
      pendingSend: { text: 'Queued draft', atts: [], baseSeq: 2, progress: null, queued: true, rid: 'r0' },
    }),
  )
  expect(chatHtml).not.toContain('Queued draft')
})
