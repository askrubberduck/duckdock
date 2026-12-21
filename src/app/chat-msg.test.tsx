/** @jsxImportSource react */
// Messages a chat gets that are not its user's words: the factory's, another chat's once delivered; and its own to
// another chat.
import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { type Link } from './chat-rows.tsx'
import { Chat } from './chat.tsx'

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const linked = (link: Link, ...es: AgentEvent[]) =>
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
      events: evs(...es),
    }),
  )
const chat = (...es: AgentEvent[]) => linked(() => ({ title: '' }), ...es)

// DD-168: every message not from the human is one From, by its origin: a strip (it asks for work) or one line (it
// reminds); its head names the source, the sender chat (a link) and the ticket; the framed text is one click away.
const other = asSessionId('o')

// DD-227: a subchat's answer returned to its parent waits as a card named so, with Deliver, Edit and Discard; a subchat's
// finished turn offers Return to chat in its footer.
test("a returned subchat answer: its card with Edit; a subchat's turn: Return to chat", () => {
  const h = chat({
    type: 'message',
    id: 'm1',
    from: other,
    fromTitle: 'why step 2',
    workspace: 'app',
    text: 'batches of 10k',
    returned: true,
  })
  expect(h).toContain('>Deliver')
  expect(h).toContain('>Edit<')
  expect(h).toContain('>Discard')
  const turn: AgentEvent[] = [
    { type: 'user', text: 'why?' },
    { type: 'turn_start', turn: 1 },
    { type: 'assistant_text', text: 'locks' },
    { type: 'turn_end', turn: 1 },
  ]
  const fork = (back?: (seq: number) => void) =>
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
        events: evs(...turn),
        fork: { to: () => {}, at: () => {}, hosts: () => ({ hosts: [] }), planTo: () => {}, ...(back && { back }) },
      }),
    )
  expect(fork(() => {})).toContain('Return to chat')
  expect(fork()).not.toContain('Return to chat')
})
