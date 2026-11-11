// The phone's layout (DD-50), measured: each screen group rendered (the components' own markup, the remote surface) and
// laid out at 390×844 (phone-harness layout). Nothing may scroll sideways; each screen's own checks below.
import { afterAll, expect, test } from 'bun:test'

import { createElement } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { ApprovalStrip, QuestionCard } from './chat-composer.tsx'
import { Chat } from './chat.tsx'
import { Side } from './dock.tsx'
import { Decisions } from './factory-decisions.tsx'
import { mount } from './factory-harness.tsx'
import { Pair } from './pair.tsx'
import { board, host, html, layout, misfits, width } from './phone-harness.tsx'
import { PhoneTabs } from './phone.tsx'
import { Settings } from './settings.tsx'
import { Sidebar } from './side.tsx'
import { asRemote } from './tauri.ts'

const SELECTORS = [
  '.side',
  '.main',
  '.tabbar',
  '.col',
  '.wcard',
  '.work-chips',
  '.wi-grid',
  '.wi-grid > *',
  '.wi-tacts',
  '.wi-tacts textarea',
  '.wi-tacts select',
  '.fac-q .fac-row',
  '.fac-q .fac-row .meta',
  '.fac-q .fac-row .doing',
  '.fac-inbox',
  '.fac-inbox > *',
  '.fac-gatev',
  '.fac-jr',
  '.settings-nav',
  '.settings-main',
  'aside.right',
  '.panel',
  '.dock',
  '.pair-dock button',
  '#ap .ask-foot .actions > *',
  '#ap .ask-foot .actions > .primary',
]
afterAll(() => (asRemote(false), width(1280)))

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const tabs = (on: 'needs' | 'factory' | 'work' | 'chats') => html(PhoneTabs({ on, go() {}, needs: 3, factory: true }))
const shell = (cls: string, side: string, main: string, over = '') =>
  `<div class="app phone ${cls}">${side || '<aside class="side"></aside>'}<main class="main">${main}</main>${over}</div>`

test("every screen group at 390×844: one column, nothing wider than the phone, the design's controls in reach", async () => {
  ;(width(390), asRemote(true))
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never

  const a = new Proxy(
    {
      wsAt: () => [],
      factory: { on: false, fv: 'line', n: { needs: 0, gate: 0 }, open() {} },
      work: { n: 3, on: false, open() {} },
      report: { on: false, open() {} },
    } as any,
    { get: (o, k) => o[k] ?? (() => undefined) },
  )
  const side = html(
    createElement(Sidebar, {
      behind: false,
      curHost: 'local',
      otherN: 0,
      needs: [],
      others: [],
      connecting: false,
      pinned: [],
      ugs: [],
      isLive: () => true,
      side: [],
      wsKey: null,
      projSel: null,
      flash: null,
      renaming: null,
      card: null,
      a,
    } as any),
  )

  const bash = {
    type: 'approval_request',
    id: 'a',
    tool: 'Bash',
    input: { command: 'rm -rf build && make all' },
    always: 'Bash commands starting with rm',
    session: asSessionId('s'),
    seq: 9,
    ts: 0,
  } as const
  const chat = html(
    createElement(Chat, {
      k: 'h/s',
      agent: 'claude',
      status: 'needs-approval',
      ws: 'w',
      dir: '/w',
      approve: () => {},
      changes: () => {},
      link: () => ({ title: '' }),
      image: () => new Promise<never>(() => {}),
      events: evs(
        { type: 'user', text: 'clean the build dir and rebuild' },
        { type: 'turn_start', turn: 1 },
        {
          type: 'assistant_text',
          text: `I need to remove the old build output first: ${'a long line of reasoning '.repeat(12)}`,
        },
        {
          type: 'tool_call',
          id: 'b',
          name: 'Bash',
          input: { command: 'ls -la build/very/long/path/that/goes/on/and/on/and/on/for/a/while' },
        },
      ),
    }),
  )
  const strip = html(createElement(ApprovalStrip, { ask: bash, approve: () => {} }))
  const question = html(
    createElement(QuestionCard, {
      q: {
        type: 'question',
        id: 'q',
        session: asSessionId('s'),
        seq: 3,
        ts: 0,
        questions: [
          {
            header: 'Target',
            text: 'Which build to clean?',
            options: [{ label: 'debug' }, { label: 'release', description: 'the shipped one' }],
          },
        ],
      },
      answer: () => {},
    }),
  )

  const w = await board(),
    workHtml = html(w.el())
  w.done()
  const it = await board('ENG-142'),
    itemHtml = html(it.el())
  it.done()
  const il = await board('ENG-142', {}, true),
    itemLong = html(il.el()) // DD-70's long title, branch and code block
  il.done()
  const f = await mount(client),
    line = html(f.v.el)
  await f.view('needs')
  const needs = html(f.v.el)
  await f.view('gate')
  const gate = html(f.v.el)
  f.done()
  // the journal's rows (loaded after a debounce) from its own live tree, in the factory's screen
  const j = await host(() => Decisions({ client, projects: [{ host: 'local', id: 'p1', name: 'demo' }], tick: 0 }))
  for (let i = 0; i < 60 && !j.find((e) => e.props['data-journal']).length; i++) await j.settle()
  const decisions = `<section class="work factory">${html(j.el())}</section>`
  j.done()
  const s = await host(() =>
    Settings({
      client: { call: mock.call } as never,
      tickets: mockTickets() as never,
      init: { tab: 'general' },
      close() {},
      login() {},
      install() {},
      addHost() {},
      reconnect() {},
      openFile() {},
      fileItems: () => [],
    }),
  )
  const settings = html(s.el())
  s.done()
  asRemote(false) // the dock is the desktop's
  const d = { tab: 'run', mine: [], terms: [], show() {} } as any,
    ws = { id: 'w1', dir: '/w1', projectId: 'p1', name: 'w1', mode: 'worktree' } as any
  const right = html(
    createElement(Side, {
      client: { call: () => new Promise(() => {}), on: () => () => {} } as never,
      d,
      host: 'local',
      ws,
      tick: 0,
      panel: createElement('div', { className: 'panel' }),
      head: createElement(
        'div',
        { className: 'bar phone-side-bar' },
        createElement('button', { className: 'phone-back' }, '←'),
      ),
    }),
  )
  asRemote(true)
  const pair = html(
    createElement(Pair, {
      who: { node: 'mac', login: 'me@x', owner: true, paired: false },
      init: 'code',
      post: async () => new Response(null, { status: 403 }),
      open() {},
    }),
  )

  const L = await layout(SELECTORS, {
    chats: shell('pane-list', side, '') + tabs('chats'),
    chat:
      shell(
        'pane-main',
        '',
        `<div class="bar"><button class="phone-back">←</button></div>${chat}${question}<div id="ap">${strip}</div>`,
      ) + tabs('chats'),
    work: shell('on-work', '', '', workHtml) + tabs('work'),
    ticket: shell('on-work', '', '', itemHtml) + tabs('work'),
    ticketLong: shell('on-work', '', '', itemLong) + tabs('work'),
    line: shell('on-work', '', '', line) + tabs('factory'),
    needs: shell('on-work', '', '', needs) + tabs('needs'),
    gate: shell('on-work', '', '', gate) + tabs('factory'),
    decisions: shell('on-work', '', '', decisions) + tabs('factory'),
    settings: settings + tabs('chats'),
    side: shell('pane-side', side, '<div class="bar"></div>', right) + tabs('chats'),
    pair,
    pairKb: pair,
    settingsKb: settings + tabs('chats'),
  })
  const b = (k: string, sel: string) => L[k]!.boxes[sel]!.filter((x) => x.display !== 'none') // display: none, as hidden
  // what the checks below measure is there to measure
  for (const [k, sel] of [
    ['line', '.fac-q .fac-row'],
    ['needs', '.fac-inbox > *'],
    ['gate', '.fac-gatev'],
    ['decisions', '.fac-jr'],
    ['work', '.wcard'],
    ['ticket', '.wi-grid > *'],
  ] as const)
    expect([k, sel, L[k]!.boxes[sel]!.length > 0]).toEqual([k, sel, true])
  for (const [k, x] of Object.entries(L)) expect([k, x.iw, x.sw]).toEqual([k, 390, 390]) // the phone's width, nothing scrolls sideways
  for (const k of ['ticket', 'ticketLong']) expect(misfits(k, L[k]!)).toEqual([])

  // the tab bar: full width at the very bottom
  for (const k of ['chats', 'chat', 'work', 'line', 'settings'])
    expect(b(k, '.tabbar').map((x) => [x.w, x.y + x.h])).toEqual([[390, 844]])
  // chats: the list alone, full width; a chat: the chat alone, its approval's main answer full width at the bottom
  expect([b('chats', '.side').map((x) => x.w), b('chats', '.main').length]).toEqual([[390], 0])
  expect([b('chat', '.side').length, b('chat', '.main').map((x) => x.w)]).toEqual([0, [390]])
  const answers = b('chat', '#ap .ask-foot .actions > *'),
    allow = b('chat', '#ap .ask-foot .actions > .primary')[0]!
  expect(allow.w).toBeGreaterThan(300)
  expect(allow.h).toBeGreaterThanOrEqual(44)
  expect(answers.length).toBe(4) // Allow once, Deny, Always, Never
  expect(Math.max(...answers.map((x) => x.y))).toBe(allow.y) // the lowest of them
  // Work: one column of full-width cards under the chips
  expect(b('work', '.col').length).toBe(1)
  for (const c of b('work', '.wcard')) expect(c.w).toBeGreaterThan(330)
  expect(b('work', '.work-chips')[0]!.w).toBe(390)
  // the ticket page: the rail over the task, one track, the long fixtures too
  for (const k of ['ticket', 'ticketLong']) expect(b(k, '.wi-grid')[0]!.cols.split(' ').length).toBe(1)
  // its acts (DD-62): the move and the comment box across the column, inside the phone
  const [ta, box, sel] = [
    b('ticket', '.wi-tacts')[0]!,
    b('ticket', '.wi-tacts textarea')[0]!,
    b('ticket', '.wi-tacts select')[0]!,
  ]
  expect([box.w > 300, box.x + box.w <= 390, sel.x + sel.w <= 390, Math.abs(box.w - ta.w) < 1]).toEqual([
    true,
    true,
    true,
    true,
  ])
  // the line: each card's task and what it does readable, not squeezed to nothing
  for (const sel of ['.fac-q .fac-row .meta', '.fac-q .fac-row .doing'])
    for (const c of b('line', sel)) expect(c.w).toBeGreaterThan(200)
  // Needs you and the gate: list over detail; decisions: one track
  for (const [k, sel] of [
    ['needs', '.fac-inbox'],
    ['gate', '.fac-gatev'],
    ['decisions', '.fac-jr'],
  ] as const)
    for (const c of b(k, sel)) expect([k, c.cols.split(' ').length]).toEqual([k, 1])
  for (const c of b('needs', '.fac-inbox > *')) expect(c.w).toBe(390)
  // settings: the nav over the page
  const [nav, page] = [b('settings', '.settings-nav')[0]!, b('settings', '.settings-main')[0]!]
  expect([nav.w, page.w, nav.y + nav.h <= page.y]).toEqual([390, 390, true])
  // the right column's pane: alone, full width, the panel over the dock sharing the height
  expect([b('side', '.side').length, b('side', '.main').length, b('side', 'aside.right').map((x) => x.w)]).toEqual([
    0,
    0,
    [390],
  ])
  const [panel, dock] = [b('side', '.panel')[0]!, b('side', '.dock')[0]!]
  expect([panel.w, dock.w, panel.y + panel.h <= dock.y, Math.abs(panel.h - dock.h) < 2]).toEqual([390, 390, true, true])
  // pairing: Pair a full-width 44 px target
  const pb = b('pair', '.pair-dock button')[0]!
  expect(pb.h).toBeGreaterThanOrEqual(44)
  expect(pb.w).toBeGreaterThan(340)
  // the keyboard up: Pair and the settings page end above it, no tab bar
  expect(b('pairKb', '.pair-dock button')[0]!).toSatisfy((x) => x.y + x.h <= 380)
  expect(b('settingsKb', '.settings-main')[0]!).toSatisfy((x) => x.y + x.h <= 380)
  expect(b('settingsKb', '.tabbar').length).toBe(0)
}, 30_000)
