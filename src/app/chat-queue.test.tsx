/** @jsxImportSource react */
import { afterEach, expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { setLang } from '../i18n/index.ts'
import { asSessionId } from '../ids.ts'
import type { QueuedMessage, SessionEvent } from '../protocol.ts'
import { QueueStrip } from './chat-queue.tsx'
import { Chat } from './chat.tsx'

afterEach(() => setLang('en'))

const q = (id: string, text: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id,
  text,
  at: 1000,
  ...extra,
})

const renderQueue = (props: Parameters<typeof QueueStrip>[0]) =>
  renderToString(createElement(QueueStrip, props)).replaceAll('<!-- -->', '')

test('QueueStrip: returns null when empty, uses isolated .qm-* classes, shows hints, attachments, and steer button', () => {
  const noop = () => {}
  expect(renderQueue({ items: [], canSteer: true, disabled: false, onAct: noop })).toBe('')

  const html = renderQueue({
    items: [
      q('1', 'Run check next', { attachments: [{ name: 'shot.png', kind: 'image' }] }),
      q('2', 'A'.repeat(120), { truncated: true }),
    ],
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(html).toContain('class="queue"')
  expect(html).toContain('Queued')
  expect(html).toContain('<span class="qm-count">2</span>')
  expect(html).toContain('sends after turn')
  expect(html).toContain('shot.png')
  expect(html).toContain('Show all')
  expect(html).toContain('aria-label="Send now"')
  expect(html).toContain('aria-label="Move to composer"')
  expect(html).toContain('aria-label="Remove from queue"')
  // Never reuse question UI classes (.q-mark, .q-body, .q-text)
  expect(html).not.toContain('class="q-mark')
  expect(html).not.toContain('class="q-body')
  expect(html).not.toContain('class="q-text')

  // Antigravity mid-turn (canSteer: false): hides Send now, keeps Edit and Delete
  const agy = renderQueue({
    items: [q('1', 'After turn')],
    canSteer: false,
    disabled: false,
    onAct: noop,
  })
  expect(agy).not.toContain('aria-label="Send now"')
  expect(agy).toContain('aria-label="Move to composer"')
  expect(agy).toContain('aria-label="Remove from queue"')

  // Paused while idle: canSteer=true (via canSteerQueued) shows Send now and important hint
  const paused = renderQueue({
    items: [q('1', 'Paused item')],
    paused: true,
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(paused).toContain('qm-hint trunc important')
  expect(paused).toContain('paused')
  expect(paused).toContain('aria-label="Send now"')

  // Usage limit active: shows waits for limit as important hint
  const limited = renderQueue({
    items: [q('1', 'After limit')],
    limited: true,
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(limited).toContain('qm-hint trunc important')
  expect(limited).toContain('waits for limit')
})

test('QueueStrip: sending state disables actions; pending hides once real row arrives; Chat omits queued PendingBubble', () => {
  const noop = () => {}
  const sending = renderQueue({
    items: [q('1', 'Steered now', { sending: true })],
    pending: {
      text: 'Uploading file',
      atts: [{ name: 'spec.md', bytes: 100, data: 'AA==', n: 1 }],
      baseSeq: 1,
      progress: { done: 45, total: 100 },
      queued: true,
      rid: 'r2',
    },
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(sending).toContain('<span class="qm-count">2</span>')
  expect(sending).toContain('delivering to agent…')
  expect(sending).toContain('sending…')
  expect(sending).toContain('Uploading… 45%')
  expect(sending).toContain('spec.md')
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
  expect(arrived).toContain('<span class="qm-count">1</span>')
  expect(arrived).not.toContain('role="status"')

  // Chat does not render PendingBubble when pendingSend.queued is true, and never renders .untaken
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
      approve: noop,
      changes: noop,
      link: () => ({ title: '' }),
      image: async () => ({ mime: 'image/png', data: '' }),
      pendingSend: { text: 'Queued draft', atts: [], baseSeq: 2, progress: null, queued: true, rid: 'r0' },
    }),
  )
  expect(chatHtml).not.toContain('Queued draft')
  expect(chatHtml).not.toContain('untaken')

  setLang('ru')
  const ru = renderQueue({
    items: [q('1', 'Следующий шаг')],
    canSteer: true,
    disabled: false,
    onAct: noop,
  })
  expect(ru).toContain('В очереди')
  expect(ru).toContain('уйдёт после хода')
})
