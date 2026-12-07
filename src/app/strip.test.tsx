import { afterAll, expect, setSystemTime, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { key, state } from '../client/store.ts'
import { subagentOf } from '../client/subagents.ts'
import type { AgentEvent, Session, SessionEvent } from '../protocol.ts'
import { fakeDocument } from './fake-dom.ts'
import { childHead, NativeBody } from './panes/sub.tsx'
import { RunningStrip } from './running.tsx'
import { LogView } from './term.tsx'
import { Confirm } from './ui/ui.tsx'

// The strip's hooks run in OpenTUI's test renderer (as dock.test's); its tree is read, and its lines pressed, without
// a DOM. document: the popover's outside-press listener only.
fakeDocument()
// The strip's ages read Date.now at render: a stopped clock, else a second's lag after this file loads (a busy worker,
// another file first) shows the task as 1m 1s. Given back for the worker's next file.
setSystemTime(new Date('2026-11-23T00:00:00Z'))
afterAll(() => void setSystemTime())

const calls: string[] = []
const client = {
  call: async (_h: string, m: string) => (
    calls.push(m),
    m === 'session.taskOutput' ? { text: 'listening on :3000' } : {}
  ),
} as never
const es = (
  [
    { type: 'tool_call', id: 'ag1', name: 'Agent', input: { description: 'Check handlers' } },
    { type: 'progress', text: 'Grep fetch', tools: 2, parent: 'ag1' },
  ] as AgentEvent[]
).map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: Date.now() }) as SessionEvent)
const session = {
  id: 's',
  status: 'working',
  tasks: [
    {
      id: 'b1',
      kind: 'bash',
      description: 'dev server',
      command: 'bun run dev',
      status: 'running',
      startedAt: Date.now() - 60_000,
    },
  ],
} as Session

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

test('the running line counts what runs in the chat, no run scripts; it opens the tasks popover, a row its output under it', async () => {
  let el: ReactNode
  function Host() {
    el = RunningStrip({ client, host: 'local', connected: true, session, events: es })
    return <text>strip</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await frame()
  const html = () => renderToStaticMarkup(el as ReactElement)
  const press = (f: (e: ReactElement<any>) => boolean) => act(async () => all(el).find(f)!.props.onClick())
  // one line, always: the kinds counted, the oldest one's time
  expect(html()).toContain(
    '<span class="run-text run-kinds trunc">1 agent · 1 command running</span><span class="run-text run-total trunc">2 tasks running</span><span class="run-time"><span class="clock">1m 0.0s</span></span><span class="run-chev">›</span>',
  )
  expect(html()).not.toMatch(/[◐⧗▶]/)
  expect(html()).not.toContain('role="dialog"')

  await press((e) => e.props.className === 'ghost run-line')
  await frame()
  expect(html()).toContain('role="dialog"')
  expect(html()).toContain('<b>Background tasks</b><span class="dim">1 agent · 1 command</span>')
  expect(html()).toMatch(
    /Agents<\/div>.*Check handlers<span class="dim"> · 2 tool uses · Grep fetch.*Commands<\/div>.*dev server/,
  )
  expect(html()).not.toContain('$ bun run dev') // nothing opened yet
  await press((e) => e.props.className === 'ghost task-row' && renderToStaticMarkup(e).includes('dev server'))
  await frame()
  expect(calls).toContain('session.taskOutput')
  expect(html()).toMatch(
    /dev server.*<div class="task-detail"><div class="task-cmd mono dim trunc".*\$ bun run dev.*class="log term-log"/,
  ) // under its row
  expect(all(el).find((e) => e.type === LogView)!.props.text).toContain('listening on :3000')
  expect(html()).toContain('Copy output')
  expect(html()).not.toContain('accent')
  s.renderer.destroy()
})

test('nothing runs: no strip', async () => {
  let el: ReactNode = 'unset'
  function Host() {
    el = RunningStrip({
      client,
      host: 'local',
      connected: true,
      session: { ...session, status: 'idle', tasks: [] },
      events: [],
    })
    return <text>strip</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(0)
    await s.renderOnce()
  })
  expect(el).toBeNull()
  s.renderer.destroy()
})

// Agents running in the turn have no background task: the popover lists them too, newest first, and a click opens
// the one clicked to its step and Show in chat.
test('a subagent of the turn is in the popover; a click opens it in place, a second folds it', async () => {
  const turn = (
    [
      { type: 'turn_start', turn: 1 },
      ...['one', 'two', 'three', 'four'].map((d) => ({
        type: 'tool_call',
        id: d,
        name: 'Agent',
        input: { description: `Agent ${d}` },
      })),
    ] as AgentEvent[]
  ).map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: Date.now() + i }) as SessionEvent)
  let el: ReactNode
  function Host() {
    el = RunningStrip({ client, host: 'local', connected: true, session: { ...session, tasks: [] }, events: turn })
    return <text>strip</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const frame = () =>
    act(async () => {
      await Bun.sleep(0)
      await s.renderOnce()
    })
  await frame()
  const html = () => renderToStaticMarkup(el as ReactElement)
  const two = () =>
    all(el).find((e) => e.props.className === 'ghost task-row' && renderToStaticMarkup(e).includes('Agent two'))!
  expect(html()).toContain('4 agents running')
  await act(async () =>
    all(el)
      .find((e) => e.props.className === 'ghost run-line')!
      .props.onClick(),
  )
  await frame()
  expect(html()).not.toContain('No background tasks')
  expect(html()).toMatch(/Agent four.*Agent three.*Agent two.*Agent one/)
  await act(async () => two().props.onClick())
  await frame()
  expect(two().props['aria-pressed']).toBe(true)
  expect(html()).toMatch(/Agent two.*<div class="task-detail">.*Show in chat.*Agent one/)
  await act(async () => two().props.onClick())
  await frame()
  expect(html()).not.toContain('task-detail')
  s.renderer.destroy()
})

// Labs' subagents: a built-in subagent opens beside the chat as a subchat does, read-only: its own steps, no
// composer, and Stop where its task can stop.
test('a built-in subagent opens in the side pane read-only, with its steps and Stop', async () => {
  const k = key('local', 's')
  state.events.set(
    k,
    (
      [
        { type: 'turn_start', turn: 1 },
        {
          type: 'tool_call',
          id: 'ag1',
          name: 'Agent',
          input: { description: 'Check handlers', subagent_type: 'Explore', model: 'haiku' },
        },
        { type: 'tool_call', id: 'g1', name: 'Glob', input: { pattern: 'src/**/*.ts' }, parent: 'ag1' },
        { type: 'tool_result', id: 'g1', output: 'src/app.ts', isError: false, parent: 'ag1' },
      ] as AgentEvent[]
    ).map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: Date.now() }) as SessionEvent),
  )
  const parent = {
    ...session,
    title: 'add logging',
    model: 'claude-opus-5-5',
    tasks: [
      { id: 't1', kind: 'agent', description: 'Check handlers', tool: 'ag1', status: 'running', startedAt: Date.now() },
    ],
  } as Session
  const stopped: string[] = []
  let el: ReactNode
  const none = () => {}
  function Host() {
    const n = subagentOf(parent, state.events.get(k) ?? [], 'ag1', 'local')
    el = (
      <>
        {childHead(
          {
            s: parent,
            host: { name: 'local', connected: true },
            parent,
            call: 'ag1',
            what: [n?.who, n?.what].filter((x): x is string => !!x),
            slot: true,
          },
          { call: () => new Promise(none), setOverlay: none, close: none, detach: none, pin: none },
        )}
        {NativeBody({ k, parent, call: 'ag1', n, stop: async (x) => void stopped.push(x) })}
      </>
    )
    return <text>pane</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  await act(async () => {
    await Bun.sleep(0)
    await s.renderOnce()
  })
  const html = renderToStaticMarkup(el as ReactElement)
  expect(html).toContain('⑂ <b>Subagent</b> · Explore · Check handlers')
  expect(html).toContain('title="The chat&#x27;s agent started it. duckdock shows its steps.">built-in</span>')
  expect(html).toContain('haiku · started by opus 5.5 · 1 tool use')
  expect(html).toContain('src/**/*.ts') // its own step
  expect(html).toContain('Built-in subagent. Only its chat writes to it.')
  expect(html).not.toMatch(/<textarea|contenteditable/)
  await act(async () =>
    all(el)
      .find((e) => e.type === Confirm)!
      .props.act(),
  )
  expect(stopped).toEqual(['t1'])
  state.events.delete(k)
  s.renderer.destroy()
})
