/** @jsxImportSource react */
// Messages a chat gets that are not its user's words: the factory's, another chat's once delivered; and its own to
// another chat.
import { expect, test } from 'bun:test'

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import type { Link } from './chat-rows.tsx'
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
const opens = () => linked((id) => ({ title: id, open: () => {} }), ...origins)
const origins: AgentEvent[] = [
  {
    type: 'user',
    text: 'duckdock factory: do the task below in this worktree.\n\n---\nENG-1: fix it\n---',
    origin: {
      kind: 'factory',
      note: 'task',
      ticket: 'ENG-1',
      body: 'do the task below in this worktree.\n\n---\nENG-1: fix it\n---',
    },
  },
  {
    type: 'user',
    text: 'duckdock factory: the review failed: c3 does not retry on 429.',
    origin: {
      kind: 'factory',
      note: 'rework',
      ticket: 'ENG-1',
      bad: true,
      body: 'the review failed: c3 does not retry on 429.',
    },
  },
  {
    type: 'user',
    text: 'Post on the project board by chat "Other", relayed by duckdock.\n\n<duckdock-message from="Other" post="p1">\n@s FYI orgPeople\n</duckdock-message>',
    origin: {
      kind: 'board',
      post: 'p1',
      why: 'tag',
      author: { kind: 'chat', id: other, title: 'Other' },
      body: '@s FYI orgPeople',
    },
  },
  {
    type: 'user',
    text: 'duckdock factory: reminder: no answer yet.',
    origin: { kind: 'factory', note: 'remind', ticket: 'ENG-1', body: 'reminder: no answer yet.' },
  },
  {
    type: 'user',
    text: 'Task from chat "Release" …\n\n<duckdock-message from="Release">\nbuild 0.2.118\n</duckdock-message>',
    origin: { kind: 'chat', from: other, title: 'Release', workspace: 'main', task: true, body: 'build 0.2.118' },
  },
  {
    type: 'user',
    text: 'duckdock factory: the provider was out (claude). Carry on with the task.',
    origin: { kind: 'factory', note: 'notice', body: 'the provider was out (claude). Carry on with the task.' },
  },
]
// the strips' and the lines' colours (look.ts FROM_LOOK's tones)
const strips = (h: string) => [...h.matchAll(/class="recv" style="--c:var\(--([\w-]+)\)"/g)].map((m) => m[1])
const lines = (h: string) => [...h.matchAll(/class="tool recv-line" style="--c:var\(--([\w-]+)\)"/g)].map((m) => m[1])

test('from: a factory task, a failing rework, a board post tagging the chat, a task from another chat: strips; a reminder, a notice: one line', () => {
  const h = opens()
  expect(strips(h)).toEqual(['accent', 'err', 'tag-1', 'tag-2'])
  expect(lines(h)).toEqual(['accent', 'accent'])
  expect(h).not.toContain('bubble') // none is the human's
  expect(h.replace(/<pre class="log">[^<]*<\/pre>/g, '')).not.toContain('duckdock factory:') // shown without the frame…
  expect(h).not.toContain('&lt;duckdock-message')
  expect(h.match(/as the agent got it/g)?.length).toBe(4) // …which each strip opens
  expect(h).toContain('reminded: no answer yet') // the reminder's line, its framed text under it
  expect(h).toContain('<pre class="log">duckdock factory: reminder: no answer yet.</pre>')
})

test("from: the head names the source, the sender chat as a link, the factory's ticket", () => {
  const h = opens()
  expect(h).toContain('task')
  expect(h).toContain('back to work')
  expect(h).toContain('task</span>ENG-1') // the ticket (TicketText: a link once its tracker is known)
  expect(h).toContain('<b>board</b>·<button class="link">Other</button><span>tagged you</span>') // its author, why it woke
  expect(h).toContain('<b>task from chat</b><button class="link">Release</button>·<span>main</span>') // a link, its workspace
  expect(h).toContain('build 0.2.118')
})

test('a delivered message: its From alone once its agent took it, its pending row till then; a discarded one: its line', () => {
  const msg: AgentEvent = {
    type: 'message',
    id: 'm1',
    from: other,
    fromTitle: 'Other',
    workspace: 'app',
    text: 'rebase on main',
  }
  const relay: AgentEvent = {
    type: 'user',
    text: 'Message from chat "Other" …\n\n<duckdock-message from="Other" workspace="app">\nrebase on main\n</duckdock-message>',
    relay: 'm1',
    origin: { kind: 'chat', from: other, title: 'Other', workspace: 'app', body: 'rebase on main' },
  }
  const h = chat(msg, relay, { type: 'message_resolved', id: 'm1', delivered: true })
  expect(strips(h)).toEqual(['tag-2'])
  expect(h).toContain('from chat')
  expect(h.split('rebase on main').length - 1).toBe(1) // once: the message row gives way to its relay
  const p = chat(msg, relay) // delivered, not taken yet: its pending row alone, no From and no framed text
  expect(strips(p)).toEqual([])
  expect(p.split('rebase on main').length - 1).toBe(1)
  expect(p).not.toContain('as the agent got it')
  const d = chat(msg, { type: 'message_resolved', id: 'm1', delivered: false })
  expect(d).toContain('discarded')
  expect(strips(d)).toEqual([])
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

test('from: a board post by the human or the factory tagging this chat: one phrase, no sender', () => {
  const board = (author: { kind: 'human' } | { kind: 'factory' }, post: string): AgentEvent => ({
    type: 'user',
    text: 'Post on the project board …',
    origin: { kind: 'board', post, why: 'tag', author, body: '@s wait' },
  })
  const h = chat(board({ kind: 'human' }, 'p1'), board({ kind: 'factory' }, 'p2'))
  expect(h).toContain('<b>board</b>·<span>you tagged this chat</span>')
  expect(h).toContain('<b>board</b>·<span>the factory tagged this chat</span>')
})
