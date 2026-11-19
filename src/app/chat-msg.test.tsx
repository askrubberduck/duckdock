/** @jsxImportSource react */
// Messages a chat gets that are not its user's words: the factory's, another chat's once delivered; and its own to
// another chat.
import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { Chat } from './chat.tsx'

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const chat = (...es: AgentEvent[]) =>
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
      events: evs(...es),
    }),
  )

test("a factory message: its card without the prefix, not the user's bubble; a defect's card marked bad", () => {
  const h = chat({
    type: 'user',
    text: 'duckdock factory: the human keeps criterion c1: HTTPS enabled. Carry on with your task: meet it.',
    origin: { kind: 'factory', body: 'the human keeps criterion c1: HTTPS enabled. Carry on with your task: meet it.' },
  })
  expect(h).toContain('msg-sys')
  expect(h).toContain('the human keeps criterion c1')
  expect(h).not.toContain('duckdock factory:')
  expect(h).not.toContain('bubble')
  expect(h).not.toContain('msg-sys bad')
  expect(
    chat({
      type: 'user',
      text: "duckdock factory: the project's check `bun test` failed.",
      origin: { kind: 'factory', bad: true, body: "the project's check `bun test` failed." },
    }),
  ).toContain('msg-sys bad')
})

test("a board wake and a review brief: received cards with their words, not the user's bubble (DD-167)", () => {
  const h = chat(
    {
      type: 'user',
      text: 'Post on the project board by chat "Other", relayed by duckdock. …\n\n<duckdock-message from="Other" post="p1">\n@s FYI orgPeople\n</duckdock-message>',
      origin: {
        kind: 'board',
        post: 'p1',
        author: { kind: 'chat', id: asSessionId('o'), title: 'Other' },
        body: '@s FYI orgPeople',
      },
    },
    {
      type: 'user',
      text: 'duckdock review: review the work of another chat',
      origin: { kind: 'review', body: 'review the work of another chat' },
    },
  )
  expect(h).not.toContain('bubble')
  expect(h.match(/msg-sys/g)?.length).toBe(2)
  expect(h).toContain('Other')
  expect(h).toContain('@s FYI orgPeople')
  expect(h).not.toContain('duckdock-message')
  expect(h).toContain('review the work of another chat')
  expect(h).not.toContain('duckdock review:')
})

test('a delivered message: one card with its words, no frame and no resolved line; a discarded one: its line', () => {
  const msg: AgentEvent = {
    type: 'message',
    id: 'm1',
    from: asSessionId('o'),
    fromTitle: 'Other',
    workspace: 'app',
    text: 'rebase on main',
  }
  const h = chat(
    msg,
    {
      type: 'user',
      text: 'Message from chat "Other" …\n\n<duckdock-message from="Other" workspace="app">\nrebase on main\n</duckdock-message>',
      relay: 'm1',
    },
    { type: 'message_resolved', id: 'm1', delivered: true },
  )
  expect(h).toContain('msg-sys')
  expect(h).toContain('from chat')
  expect(h.split('rebase on main').length - 1).toBe(1) // once: the message row gives way to its relay
  expect(h).not.toContain('duckdock-message')
  expect(h).not.toContain('Relayed message')
  const d = chat(msg, { type: 'message_resolved', id: 'm1', delivered: false })
  expect(d).toContain('discarded')
  expect(d).not.toContain('msg-sys')
})

test('sent to another chat: its words and state on one card', () => {
  const sent: AgentEvent[] = [
    { type: 'turn_start', turn: 1 },
    { type: 'message_sent', id: 'm1', to: asSessionId('o'), toTitle: 'Other', text: 'is build/ needed?' },
  ]
  const h = chat(...sent)
  expect(h).toContain('msg-out')
  expect(h).toContain('is build/ needed?')
  expect(h).toContain('waiting for you')
  expect(chat(...sent, { type: 'message_resolved', id: 'm1', delivered: true })).toContain('pill ok')
})

test('a lane card that came during a turn sits among its items by time, not under the whole turn', () => {
  const h = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'working',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: evs(
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'assistant_text', text: 'before merge' },
        { type: 'user', text: 'steer' },
        { type: 'assistant_text', text: 'after merge' },
      ),
      lane: { cards: [{ ts: 3500, key: 'm', node: createElement('div', null, 'MERGED-CARD') }] },
    }),
  )
  expect(h.indexOf('MERGED-CARD')).toBeGreaterThan(h.indexOf('before merge'))
  expect(h.indexOf('MERGED-CARD')).toBeLessThan(h.indexOf('after merge'))
})

const withLane = (
  events: SessionEvent[],
  cards: { ts: number; key: string; node: ReturnType<typeof createElement> }[],
) =>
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
      events,
      lane: { cards },
    }),
  )
const card = (ts: number, text: string) => ({ ts, key: text, node: createElement('div', null, text) })

test('lane cards: the needs-you card (ts Infinity) shows in a chat with turns; one after a /compact turn shows; each once', () => {
  const h = withLane(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'done' },
      { type: 'turn_end', turn: 1 },
    ),
    [card(500, 'EARLY'), card(Infinity, 'NEED-CARD')],
  )
  expect(h.split('NEED-CARD').length - 1).toBe(1)
  expect(h.split('EARLY').length - 1).toBe(1)
  expect(h.indexOf('EARLY')).toBeLessThan(h.indexOf('done'))
  const c = withLane(
    evs({ type: 'user', text: '/compact' }, { type: 'turn_start', turn: 1 }, { type: 'turn_end', turn: 1 }),
    [card(7000, 'MERGED-CARD')],
  )
  expect(c).toContain('MERGED-CARD')
})

test('lane cards: a fold of tools never spans a card', () => {
  const call = (id: string): AgentEvent[] => [
    { type: 'tool_call', id, name: 'Read', input: { file_path: `/${id}` } },
    { type: 'tool_result', id, output: 'ok', isError: false },
  ]
  const es = evs(
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    ...call('a'),
    ...call('b'),
    ...call('c'),
    ...call('d'),
    ...call('e'),
    ...call('f'),
    ...call('g'),
    { type: 'assistant_text', text: 'end' },
    { type: 'turn_end', turn: 1 },
  )
  const h = withLane(es, [card(es.find((e) => e.type === 'tool_call' && e.id === 'd')!.ts - 1, 'MERGED-CARD')])
  expect(h).toContain('MERGED-CARD')
  expect(h.split('read 3 files').length - 1).toBeGreaterThanOrEqual(1) // a b c fold before it, d e f g after it
  expect(h.indexOf('MERGED-CARD')).toBeLessThan(h.lastIndexOf('read 4 files'))
})

test('lane cards: one after the turn ended goes after its footer; an approval row keeps its time once its call comes', () => {
  const ended = withLane(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'done' },
      { type: 'turn_end', turn: 1, costUsd: 0.01 },
    ),
    [card(5000, 'MERGED-CARD')],
  )
  expect(ended.indexOf('MERGED-CARD')).toBeGreaterThan(ended.indexOf('class="foot'))
  const asked = withLane(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'approval_request', id: 'x', tool: 'Bash', input: { command: 'ls' } },
      { type: 'approval_resolved', id: 'x', decision: 'allow' },
      { type: 'tool_call', id: 'x', name: 'Bash', input: { command: 'ls' } },
    ),
    [card(3500, 'MERGED-CARD')],
  )
  expect(asked.indexOf('MERGED-CARD')).toBeGreaterThan(asked.indexOf('ls'))
})

test('checks: a checker names the chat it checks, a checked chat its checkers, each a link', () => {
  const at = (checks: object) =>
    renderToString(
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        approve: () => {},
        changes: () => {},
        link: () => ({ title: 'fix it', open: () => {} }),
        image: () => new Promise<never>(() => {}),
        events: evs({ type: 'user', text: 'go' }),
        checks,
      } as never),
    )
  expect(at({ of: { id: 'a', how: 'factoryReviews' }, by: [] })).toMatch(
    /<button class="link">Reviews «fix it»<\/button>/,
  )
  const h = at({
    by: [
      { title: 'review r1', open: () => {} },
      { title: 'review r2', open: () => {} },
    ],
  })
  expect(h).toContain('Checked by:')
  expect(h).toMatch(/review r1<\/button> · <button class="link">review r2/)
})

test("lane cards: one between a turn's opening message and its turn_start goes after that message (DD-78)", () => {
  const one = withLane(
    evs({ type: 'user', text: 'OPENER' }, { type: 'turn_start', turn: 1 }, { type: 'assistant_text', text: 'done' }),
    [card(1500, 'MERGED-CARD')],
  )
  expect(one.indexOf('MERGED-CARD')).toBeGreaterThan(one.indexOf('OPENER'))
  expect(one.indexOf('MERGED-CARD')).toBeLessThan(one.indexOf('done'))
  const two = withLane(
    evs(
      { type: 'user', text: 'first' },
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
      { type: 'user', text: 'second' },
      { type: 'turn_start', turn: 2 },
      { type: 'assistant_text', text: 'reply' },
    ),
    [card(4500, 'MERGED-CARD')],
  )
  expect(two.indexOf('MERGED-CARD')).toBeGreaterThan(two.indexOf('second'))
  expect(two.indexOf('MERGED-CARD')).toBeLessThan(two.indexOf('reply'))
})

test('a chat with events not read yet: a spinner, not the new chat hero; a new chat: the hero', () => {
  const base = {
    k: 'h/s',
    agent: 'claude' as const,
    status: 'needs-approval' as const,
    ws: 'w',
    dir: '/w',
    approve: () => {},
    changes: () => {},
    link: () => ({ title: '' }),
    image: () => new Promise<never>(() => {}),
    events: [] as SessionEvent[],
  }
  const loading = renderToString(createElement(Chat, { ...base, loading: true }))
  expect(loading).toContain('chat-loading')
  expect(loading).not.toContain('empty-chat')
  expect(loading).not.toContain('waiting for approval')
  expect(renderToString(createElement(Chat, { ...base, status: 'idle' }))).toContain('empty-chat')
})
