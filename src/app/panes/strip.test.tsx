import { afterAll, expect, setSystemTime, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { subagentOf } from '../../client/chat/subagents.ts'
import { key, state } from '../../client/store.ts'
import type { AgentEvent, Session, SessionEvent } from '../../protocol.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { RunningStrip } from '../chat/running.tsx'
import { fakeDocument } from '../fake-dom.ts'
import { LogView } from '../term/term.tsx'
import { Confirm } from '../ui/ui.tsx'
import { childHead, NativeBody } from './sub.tsx'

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
    // a child: the children chip has it, not the strip
    { id: 'a1', kind: 'agent', description: 'Check handlers', status: 'running', startedAt: Date.now() - 90_000 },
  ],
} as Session

function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}

test("the running line opens the tasks, no children; a row shows its command's output", async () => {
  let el: ReactNode
  function Host() {
    el = RunningStrip({ client, host: 'local', connected: true, session })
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
  await press((e) => e.props.className === 'run-line')
  await frame()
  expect(html()).toContain('role="dialog"')
  expect(html()).toContain('dev server')
  expect(html()).not.toContain('Check handlers')
  await press((e) => e.props.className === 'btn ghost run-task' && renderToStaticMarkup(e).includes('dev server'))
  await frame()
  expect(calls).toContain('session.taskOutput')
  expect(html()).toContain('$ bun run dev')
  expect(all(el).find((e) => e.type === LogView)!.props.text).toContain('listening on :3000')
  s.renderer.destroy()
})

// Built-in subagents: a built-in subagent opens beside the chat as a subchat does, read-only: its own steps, no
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
          { call: () => new Promise(none), setDialog: none, close: none, back: none, detach: none, pin: none },
        )}
        {NativeBody({
          k,
          parent,
          call: 'ag1',
          n,
          stop: async (x) => void stopped.push(x),
          scope: { call: () => new Promise(none), host: 'local', ws: asWorkspaceId('w'), openFile: none },
        })}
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
  expect(html).toContain('src/**/*.ts') // its own step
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
