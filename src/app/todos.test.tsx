import { expect, test } from 'bun:test'

import { createElement, isValidElement } from 'react'
import { renderToString } from 'react-dom/server'

import type { AgentEvent, SessionEvent, TodoItem } from '../protocol.ts'
import { TodoStrip } from './chat-composer.tsx'
import { Chat } from './chat.tsx'

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const list = (done: number): TodoItem[] =>
  ['Read the handler', 'Fix the guard', 'Run the tests'].map((text, i) => ({
    text,
    status: i < done ? 'done' : i === done ? 'active' : 'pending',
  }))
const html = (events: SessionEvent[]) =>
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
    }),
  )

test('transcript: the last list a checklist, an earlier one a row, no TodoWrite row; after a clear none is the last', () => {
  const todo = (done: number): AgentEvent[] => [
    { type: 'tool_call', id: `t${done}`, name: 'TodoWrite', input: { todos: [] } },
    { type: 'todos', items: list(done) },
    { type: 'tool_result', id: `t${done}`, output: 'Todos have been modified', isError: false },
  ]
  const out = html(
    evs({ type: 'user', text: 'go' }, { type: 'turn_start', turn: 1 }, ...todo(0), ...todo(1), {
      type: 'turn_end',
      turn: 1,
    }),
  )
  expect(out).not.toContain('TodoWrite')
  expect(out.match(/Tasks updated/g)?.length).toBe(1)
  expect(out).toContain('0/3')
  expect(out).toContain('<div class="todo done"><span class="g">✓</span><span class="t">Read the handler</span>')
  expect(out).toContain('<div class="todo active"><span class="g">◐</span><span class="t">Fix the guard</span>')
  expect(out).toContain('<div class="todo pending"><span class="g">☐</span>')
})

test("an earlier list's row stays out of a folded tool group", () => {
  const bash = (id: string): AgentEvent[] => [
    { type: 'tool_call', id, name: 'Bash', input: { command: id } },
    { type: 'tool_result', id, output: 'ok', isError: false },
  ]
  const out = html(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      ...bash('b1'),
      { type: 'todos', items: list(0) },
      ...bash('b2'),
      ...bash('b3'),
      ...bash('b4'),
      { type: 'todos', items: list(1) },
      { type: 'turn_end', turn: 1 },
    ),
  )
  expect(out.match(/Tasks updated/g)?.length).toBe(1)
  expect(out).toContain('title="3 commands"') // b2..b4 folded
})

test('a failed TodoWrite is an ordinary failed step row', () => {
  const out = html(
    evs(
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'tool_call', id: 't9', name: 'TodoWrite', input: { todos: 'x' } },
      { type: 'tool_result', id: 't9', output: 'InputValidationError: todos', isError: true },
      { type: 'turn_end', turn: 1 },
    ),
  )
  expect(out).toContain('class="tool bad"')
  expect(out).toContain('InputValidationError: todos')
})

test('composer strip: collapsed, the active item (else the next pending) and the count', () => {
  const strip = renderToString(createElement(TodoStrip, { items: list(1) }))
  expect(strip).toContain('◐</span>Fix the guard')
  expect(strip).toContain('1/3')
  expect(strip).not.toContain('class="todos"') // the list opens on a click
  expect(
    renderToString(
      createElement(TodoStrip, {
        items: list(1).map((x) => ({ ...x, status: x.status === 'active' ? ('pending' as const) : x.status })),
      }),
    ),
  ).toContain('☐</span>Fix the guard')
})

test("sidebar: a workspace row carries its chat's count while something is left", async () => {
  const { testRender } = await import('@opentui/react/test-utils')
  const { Sidebar } = await import('./side.tsx')
  const badge = async (todos?: TodoItem[]) => {
    const w = { id: 'w9', label: 'w9', branch: 'b', mode: 'worktree' }
    const h = {
      name: 'local',
      connected: true,
      sessions: [{ id: 's9', status: 'idle', workspace: w, ...(todos && { todos }) }],
      workspaces: [w],
    } as any
    const a = new Proxy(
      { wsAt: () => [{ h, p: { id: 'p', name: 'p' }, w }], factory: { on: false, open: () => {} } } as any,
      { get: (o, k) => o[k] ?? (() => undefined) },
    )
    let el: any
    const Host = () => (
      (el = Sidebar({
        behind: false,
        curHost: 'local',
        otherN: 0,
        needs: [],
        others: [],
        connecting: false,
        pinned: [],
        ugs: [{ id: 'g', name: 'G', color: 1, members: ['local/w9'] }],
        isLive: () => true,
        side: [],
        wsKey: null,
        projSel: null,
        flash: null,
        renaming: null,
        card: null,
        a,
      } as any)),
      createElement('text', null, 'side')
    )
    const s = await testRender(createElement(Host), { width: 10, height: 1 })
    s.renderer.destroy()
    const all = (n: any, out: any[] = []): any[] => (
      Array.isArray(n)
        ? n.forEach((x) => all(x, out))
        : isValidElement(n) && (out.push(n), all((n.props as any).children, out)),
      out
    )
    return all(el).find((x) => x.props.className === 'todo-prog')?.props.children
  }
  expect(await badge(list(1))).toBe('1/3')
  expect(await badge(list(3))).toBeUndefined() // all done
  expect(await badge()).toBeUndefined()
})

test('sidebar: a workspace row is bold-classed (unread) while a chat has an unread reply, a working one too', async () => {
  const { testRender } = await import('@opentui/react/test-utils')
  const { Sidebar } = await import('./side.tsx')
  const cls = async (unread: boolean, x: object = { status: 'working' }) => {
    const w = { id: 'w8', label: 'w8', branch: 'b', mode: 'worktree' }
    const h = {
      name: 'local',
      connected: true,
      sessions: [{ id: 'u8', workspace: w, replySeq: unread ? 1 : 0, ...x }],
      workspaces: [w],
    } as any
    const a = new Proxy(
      { wsAt: () => [{ h, p: { id: 'p', name: 'p' }, w }], factory: { on: false, open: () => {} } } as any,
      { get: (o, k) => o[k] ?? (() => undefined) },
    )
    let el: any
    const Host = () => (
      (el = Sidebar({
        behind: false,
        curHost: 'local',
        otherN: 0,
        needs: [],
        others: [],
        connecting: false,
        pinned: [],
        ugs: [{ id: 'g', name: 'G', color: 1, members: ['local/w8'] }],
        isLive: () => true,
        side: [],
        wsKey: null,
        projSel: null,
        flash: null,
        renaming: null,
        card: null,
        a,
      } as any)),
      createElement('text', null, 'side')
    )
    const s = await testRender(createElement(Host), { width: 10, height: 1 })
    s.renderer.destroy()
    const all = (n: any, out: any[] = []): any[] => (
      Array.isArray(n)
        ? n.forEach((x) => all(x, out))
        : isValidElement(n) && (out.push(n), all((n.props as any).children, out)),
      out
    )
    return all(el).find((x) => String(x.props.className).startsWith('row ws'))?.props.className as string
  }
  expect(await cls(true)).toContain(' mk-working unread')
  expect(await cls(false)).not.toContain('unread')
  // an idle chat whose reply was read, but a message from another chat still waits (Session.pending): still unread
  expect(await cls(false, { status: 'idle', pending: 1 })).toContain(' mk-unread unread')
  expect(await cls(false, { status: 'idle' })).not.toContain('unread')
})
