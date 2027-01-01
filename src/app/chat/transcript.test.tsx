/** @jsxImportSource react */
// A chat's transcript mounted: its rows open through its one state (chat.tsx's open map, by openKey), Show in chat
// sets it, a rerender keeps it; the rewound line, the history menu and the retry of a failed turn; a line chat's
// factory rows and the lane's cards in the transcript.
import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, type ContextType, createElement, type ReactElement, type ReactNode, useMemo, useState } from 'react'
import { renderToString } from 'react-dom/server'

import { rowKey } from '../../client/chat/transcript.ts'
import { retryOf, retrySend } from '../../client/chat/turns.ts'
import { createMockClient } from '../../client/mock.ts'
import { keptAnswer } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { AgentEvent, BgTask, SessionEvent, Wait } from '../../protocol.ts'
import { asWorkspaceId } from '../../protocol/ids.ts'
import { until } from '../../test-hostd.ts'
import { all, html, settle } from '../factory/harness.tsx'
import { LineQuestion } from './cards.tsx'
import { QuestionCard } from './chat-composer.tsx'
import { Chat, openTool } from './chat.tsx'
import { ChatHistory } from './history.tsx'
import { LineItem } from './item.tsx'
import { Opens } from './rows.tsx'

const evs = (es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: 's', seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const call = (id: string, name = 'Bash'): AgentEvent => ({ type: 'tool_call', id, name, input: { command: id } })
const res = (id: string, output = 'ok'): AgentEvent => ({ type: 'tool_result', id, output, isError: false })
const turn: AgentEvent[] = [
  { type: 'user', text: 'go' },
  { type: 'turn_start', turn: 1 },
  call('x'),
  res('x', 'x said\nits body'),
  call('ag', 'Agent'),
  res('ag', 'agent report'),
  call('y'),
  res('y'),
  { type: 'turn_end', turn: 1 },
]
const turnOf = (n: number, ask: string, answer: string): AgentEvent[] => [
  { type: 'user', text: ask },
  { type: 'turn_start', turn: n },
  { type: 'assistant_text', text: answer },
  { type: 'turn_end', turn: n },
]

// Chat's hooks in OpenTUI's test renderer, its tree read without a DOM; more: new events.
const done: (() => void)[] = []
afterEach(() => {
  done.splice(0).forEach((f) => f())
  delete (globalThis as { document?: unknown }).document
})
async function mount(events: AgentEvent[], k = 'h/s', status: 'idle' | 'working' = 'idle') {
  let el: ReactNode = null,
    more: (es: AgentEvent[]) => void = () => {}
  Object.assign(globalThis, {
    document: { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} },
  })
  function Host() {
    const [es, setEs] = useState(events)
    more = (x) => setEs((s) => [...s, ...x])
    const shown = useMemo(() => evs(es), [es]) // stable: the rewound line keys its state by its event
    el = Chat({
      k,
      agent: 'claude',
      status,
      ws: 'w',
      dir: '/w',
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: shown,
    })
    return <text>chat</text>
  }
  const s = await testRender(<Host />, { width: 20, height: 2 })
  const draw = () => act(async () => void (await s.renderOnce()))
  await draw()
  done.push(() => s.renderer.destroy())
  return {
    text: () => html(el),
    els: () => all(el),
    opens: () => all(el).find((e) => e.type === Opens.Provider)!.props.value as ContextType<typeof Opens>,
    act: async (f: () => unknown) => (await act(async () => void f()), await draw()),
    more: async (es: AgentEvent[]) => {
      await act(async () => more(es))
      await draw()
    },
  }
}

test('a row the human opened stays open as new events come', async () => {
  const c = await mount(turn.slice(0, 4)) // one step: its own row, closed, no body
  expect(c.text()).not.toContain('its body')
  await c.act(() => c.opens().toggle(rowKey(3), false)) // the Bash row's openKey: its call's seq
  expect(c.text()).toContain('its body')
  await c.more([{ type: 'assistant_text', text: 'later' }])
  expect(c.text()).toContain('later')
  expect(c.text()).toContain('its body')
})

test("a running command's output shows in its open row alone, so a closed one keeps its height", async () => {
  state.outputs.set('h/s#x', 'building\n')
  done.push(() => state.outputs.clear())
  const c = await mount(turn.slice(0, 3), 'h/s', 'working')
  expect(c.text()).not.toContain('building')
  await c.act(() => c.opens().toggle(rowKey(3), false))
  expect(c.text()).toContain('<pre class="log live">building</pre>')
})

// Regression: the running strip's Show in chat of a background command, its row still its only card.
test('Show in chat of a running background command opens the fold that holds its row', async () => {
  const c = await mount([
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    call('x'),
    res('x'),
    { type: 'tool_call', id: 'bg', name: 'Bash', input: { command: 'bg', run_in_background: true } },
    res('bg', 'started'),
    call('latest'),
    res('latest'),
    { type: 'turn_end', turn: 1 },
  ])
  expect(c.text()).not.toContain('<b class="trunc">bg</b>') // the fold is closed
  let shown = false
  await c.act(() => (shown = openTool('h/s', { tool: 'bg' } as BgTask)))
  expect(shown).toBe(true)
  expect(c.text()).toContain('<b class="trunc">bg</b>')
})

test('Show in chat opens the card in the chat it was asked for, not in a subchat with the same tool ids', async () => {
  const parent = await mount(turn, 'h/p'),
    sub = await mount(turn, 'h/sub')
  await parent.more([{ type: 'assistant_text', text: 'later' }]) // the parent's finder registered again, last
  await parent.act(() => openTool('h/p', { tool: 'ag' } as BgTask))
  expect(parent.text()).toContain('data-tool="ag" open=""')
  expect(sub.text()).not.toContain('data-tool="ag"')
})

// DD-88: after a reset, the rewound events' line shows them and hides them again.
const rewoundLine = (c: Awaited<ReturnType<typeof mount>>) =>
  c.els().find((e) => e.type === 'button' && /rewound events/.test(html(e)))!

test('a /clear after the reset folds only what came live before it: the rewound events still show and hide', async () => {
  const c = await mount([
    ...turnOf(1, 'first ask', 'first answer'),
    ...turnOf(2, 'rewound ask', 'rewound answer'),
    { type: 'rewound', to: 4 },
    { type: 'user', text: '/clear' },
    { type: 'turn_start', turn: 3 },
    { type: 'cleared' },
    { type: 'turn_end', turn: 3 },
    ...turnOf(4, 'new ask', 'new answer'),
  ])
  expect(html(rewoundLine(c))).toContain('4 rewound events — show')
  expect(c.text()).not.toContain('rewound answer')
  expect(c.text()).not.toContain('first answer')
  await c.act(() => rewoundLine(c).props.onClick())
  expect(html(rewoundLine(c))).toContain('4 rewound events — hide')
  expect(c.text()).toContain('rewound answer')
  expect(c.text()).not.toContain('first answer') // still behind the clear's fold
  expect(c.text()).toContain('new answer')
  await c.act(() => rewoundLine(c).props.onClick())
  expect(html(rewoundLine(c))).toContain('4 rewound events — show')
  expect(c.text()).not.toContain('rewound answer')
})

// Regression: the menu waited for every agent's list, and codex's takes seconds; claude's rows show at once.
test("history: each agent's list shows as it comes, the loading row stays while one is out", async () => {
  const pending = new Map<string, (xs: unknown[]) => void>()
  const call = ((_h: string, _m: string, p: { agent: string }) =>
    new Promise((ok) => pending.set(p.agent, ok))) as never
  let el: ReactNode
  function Host() {
    el = ChatHistory({ call, host: 'h', ws: asWorkspaceId('w'), done: () => {} })
    return <text>h</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  done.push(() => r.renderer.destroy())
  await settle(r)
  const items = () => (el as ReactElement<{ items: () => { label: string }[] }>).props.items()
  const labels = () => items().map((x) => x.label)
  await act(async () => (el as ReactElement<{ onOpen: () => void }>).props.onOpen())
  await settle(r)
  expect(labels()).toEqual([t('history.loading')])
  const past = { agent: 'claude', agentSessionId: 'c1', title: 'mine', at: 2, kind: 'chat' },
    built = { agent: 'claude', agentSessionId: 'c2', title: 'built', at: 1, kind: 'builder' }
  await act(async () => pending.get('claude')!([past, built]))
  await settle(r)
  expect(labels()).toEqual(['mine', 'built', t('history.loading')])
  for (const [a, ok] of pending) if (a !== 'claude') await act(async () => ok([]))
  await settle(r)
  expect(labels()).toEqual(['mine', 'built'])
})

test('a failed last turn has Retry, which resends its message; a later message, a turn_end or a relay: none', () => {
  const go = evs([
    { type: 'user', text: 'go' },
    { type: 'turn_start', turn: 1 },
    { type: 'error', message: 'boom' },
  ])
  expect(retryOf(go)).toMatchObject({ type: 'user', text: 'go' })
  expect(
    retryOf(
      evs([
        { type: 'user', text: 'go' },
        { type: 'turn_start', turn: 1 },
        { type: 'turn_end', turn: 1 },
      ]),
    ),
  ).toBeUndefined()
  expect(
    retryOf(
      evs([
        { type: 'user', text: 'go' },
        { type: 'error', message: 'boom' },
        { type: 'user', text: 'again' },
      ]),
    ),
  ).toBeUndefined()
  expect(
    retryOf(
      evs([
        { type: 'user', text: 'x', relay: 'm1' },
        { type: 'error', message: 'boom' },
      ]),
    ),
  ).toBeUndefined()
  const html = renderToString(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'error',
      ws: 'w',
      dir: '/w',
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: go,
      retry: () => {},
    }),
  )
  expect(html).toContain('>Retry turn<')
})

test("a chat retry resends the failed send's rid and makes one user message", async () => {
  const mock = createMockClient(),
    host = mock.hosts()[0]!
  const s = host.sessions.find((x) => x.id === 'l001')! // its turn failed: codex exited
  const events = () => mock.call(host.name, 'session.events', { session: s.id, since: 0 })
  await until(async () => (await events()).some((e) => e.type === 'error') || null, 5000, 'the failed turn')
  const failed = retryOf(await events())!
  expect(failed.text).toBe('port the build to node 22')
  const rids: unknown[] = []
  const call: typeof mock.call = (h, m, p) => (
    m === 'session.send' && rids.push('rid' in p && p.rid),
    mock.call(h, m, p)
  )
  // Retry pressed twice, then once more after an answer it lost: one send of the failed message, by its rid.
  await Promise.all([retrySend(call, host.name, failed), retrySend(call, host.name, failed)])
  await retrySend(call, host.name, failed) // the mock's send is synchronous: each call is done here
  expect(new Set(rids).size).toBe(1)
  const again = (await events()).filter((e) => e.type === 'user' && e.seq > failed.seq)
  expect(again.map((e) => e.type === 'user' && e.text)).toEqual(['port the build to node 22'])
})

// A rendered chat with its line item (LineItem) and the lane's cards, as the app's chat pane gives them.
const page = (es: AgentEvent[], o: { waits?: Wait[]; cards?: [number, string][] } = {}) =>
  renderToString(
    createElement(
      LineItem.Provider,
      { value: { waits: o.waits ?? [] } },
      createElement(Chat, {
        k: 'h/s',
        agent: 'claude',
        status: 'idle',
        ws: 'w',
        dir: '/w',
        changes: () => {},
        link: () => ({ title: '' }),
        image: () => new Promise<never>(() => {}),
        events: evs(es),
        lane: {
          cards: (o.cards ?? []).map(([ts, text]) => ({ ts, key: text, node: createElement('div', null, text) })),
        },
      }),
    ),
  )

// DD-172: a dispute waits only while the chat's item has it open (cleared by a move or lost: no stuck waits); an asked factory_result keeps its approval's tool row. The lane's needs-you card
// (ts Infinity) shows once in a chat with turns; a card after an empty /compact turn shows.
test("a line chat's factory rows and the lane's cards in its transcript", () => {
  const line: AgentEvent[] = [
    { type: 'turn_start', turn: 1 },
    {
      type: 'tool_call',
      id: 'd',
      name: 'mcp__duckdock__factory_dispute',
      input: { criterion: 'c2', why: 'An owner step.' },
    },
    { type: 'tool_result', id: 'd', output: 'ok', isError: false },
    { type: 'turn_end', turn: 1 },
  ]
  const waits = page(line, {
    waits: [
      {
        kind: 'dispute',
        by: 'human',
        id: '1',
        since: 1,
        criterion: 'c2',
        text: 'x',
        why: 'An owner step.',
        evidence: '',
      },
    ],
  })
  expect(waits).toContain('waits')
  expect(page(line)).not.toContain('waits')
  const asked = page([
    { type: 'turn_start', turn: 1 },
    { type: 'tool_call', id: 'r', name: 'mcp__duckdock__factory_result', input: { text: '# T\nbody' } },
    { type: 'approval_request', id: 'r', tool: 'mcp__duckdock__factory_result', input: { text: '# T\nbody' } },
  ])
  expect(asked).not.toContain('class="note"')
  expect(asked).toContain('<span class="trunc">to the factory</span>')

  const turned = page(
    [
      { type: 'user', text: 'go' },
      { type: 'turn_start', turn: 1 },
      { type: 'assistant_text', text: 'done' },
      { type: 'turn_end', turn: 1 },
    ],
    {
      cards: [
        [500, 'EARLY'],
        [Infinity, 'NEED-CARD'],
      ],
    },
  )
  expect([turned.split('NEED-CARD').length, turned.split('EARLY').length]).toEqual([2, 2]) // each once
  const compact = page(
    [
      { type: 'user', text: '/compact' },
      { type: 'turn_start', turn: 1 },
      { type: 'turn_end', turn: 1 },
    ],
    { cards: [[7000, 'MERGED-CARD']] },
  )
  expect(compact).toContain('MERGED-CARD')
})

// Regression: a path's link in the card opened a file over the chat, and the answer in progress was gone.
test('a question card off screen keeps its unsent answer; a sent one leaves nothing; a draft cleared stays so', async () => {
  let el: ReactNode = null
  const kept = () => !!keptAnswer('s/q-kept')
  const show = async () => {
    function Host() {
      el = QuestionCard({ q, answer: () => {} })
      return <text>card</text>
    }
    const r = await testRender(<Host />, { width: 20, height: 2 })
    return () => act(() => r.renderer.destroy())
  }
  const q = {
    ...evs([
      {
        type: 'question',
        id: 'q-kept',
        questions: [{ header: 'h', text: 'Which?', options: [{ label: 'a' }, { label: 'b' }] }],
      },
    ])[0]!,
  } as Extract<SessionEvent, { type: 'question' }>
  const opts = () => all(el).filter((e) => /^q-opt( on)?$/.test(e.props.className))
  const checked = () => opts().map((e) => e.props['aria-checked'])
  let gone = await show()
  await act(() => opts()[1]!.props.onClick())
  expect(checked()).toEqual([false, true])
  gone()
  await until(() => kept() === true, 5_000, 'the kept answer')
  gone = await show()
  expect(checked()).toEqual([false, true])
  const key = (k: string) => ({
    key: k,
    nativeEvent: {},
    target: { tagName: 'DIV', classList: { contains: () => false } },
    preventDefault() {},
  })
  await act(() => (el as { props: { onKeyDown: (e: unknown) => void } }).props.onKeyDown(key('Escape')))
  gone()
  await until(() => !kept(), 5_000, 'nothing kept')
  gone = await show()
  expect(checked()).toEqual([false, false])
  gone()
  // the foreman's draft, cleared by the human: the card drawn again does not bring it back
  const line = async () => {
    function Host() {
      el = LineQuestion({ question: 'Kept?', options: [], live: true, answer: () => {}, draft: 'Yes.' })
      return <text>card</text>
    }
    const r = await testRender(<Host />, { width: 20, height: 2 })
    return () => act(() => r.renderer.destroy())
  }
  const field = () => all(el).find((e) => e.type === 'textarea')!.props
  gone = await line()
  expect(field().value).toBe('Yes.')
  await act(() => field().onChange({ target: { value: '' } }))
  gone()
  await until(() => !!keptAnswer('Kept?'), 5_000, 'the cleared field')
  gone = await line()
  expect(field().value).toBe('')
  gone()
})
