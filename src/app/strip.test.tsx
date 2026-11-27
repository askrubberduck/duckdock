import { afterAll, expect, setSystemTime, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import type { AgentEvent, Session, SessionEvent } from '../protocol.ts'
import { fakeDocument } from './fake-dom.ts'
import { RunningStrip } from './running.tsx'
import { Elapsed } from './ui/elapsed.tsx'

// The strip's hooks run in OpenTUI's test renderer (as dock.test's); its tree is read, and its lines pressed, without
// a DOM. document: the popover's outside-press listener only.
fakeDocument()
// The strip's ages read Date.now at render: a stopped clock, else a second's lag after this file loads (a busy worker,
// another file first) shows the task as 1m 1s. Given back for the worker's next file.
setSystemTime(new Date('2026-11-23T00:00:00Z'))
afterAll(() => void setSystemTime())

test('reduced motion uses whole seconds for live clocks and keeps the finished duration', () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value: () => ({ matches: true }) })
  try {
    const from = Date.now() - 1300
    expect(renderToStaticMarkup(<Elapsed from={from} />)).toBe('<span class="clock">1s</span>')
    expect(
      renderToStaticMarkup(
        <Elapsed
          from={from}
          to={from + 700}
        />,
      ),
    ).toBe('<span class="clock">0.7s</span>')
  } finally {
    if (before) Object.defineProperty(globalThis, 'matchMedia', before)
    else Reflect.deleteProperty(globalThis, 'matchMedia')
  }
})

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

test('the running strip lists what runs in the chat above the composer, no run scripts; a line opens the tasks popover at it', async () => {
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
  expect(html()).toContain('dev server · <span class="clock">1m 0.0s</span>')
  expect(html()).not.toMatch(/[◐⧗▶]/) // the kind is an icon or a spinner
  expect(html()).toContain('<span class="spin"></span></span><span class="run-glyph"><svg') // running: the spinner, then the kind icon
  expect(html()).toContain('</svg></span><span class="run-text">Check handlers · 2 tool uses · Grep fetch')
  expect(html()).not.toContain('dev</span>') // run scripts are the dock's and the status bar's, never the chat's
  expect(html()).toContain('click to view')
  expect(html()).not.toContain('role="dialog"')

  await act(async () =>
    all(el)
      .find((e) => e.props.className === 'ghost run-line bash')!
      .props.onClick(),
  )
  await frame()
  expect(html()).toContain('role="dialog"')
  expect(html()).toContain('Background tasks')
  expect(calls).toContain('session.taskOutput')
  expect(html()).toContain('$ bun run dev') // the command, as the row keeps the description
  expect(html()).toContain('<span class="run-glyph"><span class="spin"></span></span><span class="ok">running</span>') // running is --ok, never orange
  expect(html()).not.toContain('accent')
  s.renderer.destroy()
})

// A subagent's line and row name it: its Agent call's name, else its task's (a background one, a teammate).
test('the strip and the popover name each agent', async () => {
  let el: ReactNode
  const named = (
    [
      {
        type: 'tool_call',
        id: 'ag2',
        name: 'Agent',
        input: { description: 'Fix app freeze', name: 'freeze', subagent_type: 'oh-my-claudecode:executor' },
      },
    ] as AgentEvent[]
  ).map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: Date.now() }) as SessionEvent)
  const tasks = [
    {
      id: 't1',
      kind: 'agent',
      description: 'Review the diff',
      name: 'critic',
      status: 'running',
      startedAt: Date.now() - 1000,
    },
  ] as Session['tasks']
  function Host() {
    el = RunningStrip({ client, host: 'local', connected: true, session: { ...session, tasks }, events: named })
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
  expect(html()).toContain('freeze · Fix app freeze')
  expect(html()).toContain('critic · Review the diff · <span class="clock">1.0s</span>')
  await act(async () =>
    all(el)
      .find((e) => e.props.className === 'ghost run-line agent')!
      .props.onClick(),
  )
  await frame()
  expect(html()).toContain('<span class="agent-name">critic · </span>Review the diff')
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

// Agents running in the turn have no background task: the popover lists them too, and a click lands on the one clicked.
test('a subagent of the turn is in the popover; its line and +N more open at the clicked one', async () => {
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
  const pressed = () =>
    all(el)
      .filter((e) => e.props['aria-pressed'] === true)
      .map((e) => renderToStaticMarkup(e))
  expect(html()).toContain('+1 more') // newest three agents, then the first
  await act(async () =>
    all(el)
      .find((e) => e.props.className === 'ghost run-line agent' && renderToStaticMarkup(e).includes('Agent two'))!
      .props.onClick(),
  )
  await frame()
  expect(html()).not.toContain('No background tasks')
  expect(pressed()).toEqual([expect.stringContaining('Agent two · 0 tool uses')])
  await act(async () =>
    all(el)
      .find((e) => e.props.className === 'ghost run-line dim')!
      .props.onClick(),
  ) // +1 more: the first agent
  await frame()
  expect(pressed()).toEqual([expect.stringContaining('Agent one')])
  s.renderer.destroy()
})
