/** @jsxImportSource react */
// The phone's layout (DD-50), measured: each screen group rendered (the components' own markup, the remote surface) and
// laid out at 390×844 (phone-harness layout). Nothing may scroll sideways; each screen's own checks below.
import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { act, createElement, type ReactNode } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { rows, state } from '../client/store.ts'
import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { ApprovalStrip, QuestionCard } from './chat-composer.tsx'
import { Chat } from './chat.tsx'
import { Composer } from './composer.tsx'
import { Side } from './dock.tsx'
import { mount } from './factory-harness.tsx'
import { Pair } from './pair.tsx'
import { mainBar } from './panes/bar.tsx'
import { statusBar } from './panes/footer.tsx'
import {
  board,
  FULL_SCREEN,
  host,
  html,
  layout,
  misfits,
  PHONES,
  TABLETS,
  unreachable,
  width,
  noDock,
  type Device,
} from './phone-harness.tsx'
import { PhoneTabs, WIDE } from './phone.tsx'
import { Settings } from './settings.tsx'
import { Sidebar } from './side.tsx'
import { asRemote } from './tauri.ts'
import { Popover } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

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
  '.ff-stn',
  '.ff-stn .ff-col',
  '.ff-needs .need',
  '.bcell',
  '.settings-nav',
  '.settings-main',
  'aside.right',
  '.panel',
  '.dock',
  '.pair-dock button',
  '.ask.strip:not(.q-card) .ask-foot .actions > *',
  '.ask.strip:not(.q-card) .ask-foot .actions > .primary',
]
afterAll(() => (asRemote(false), width(1280)))

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
const tabs = (on: 'factory' | 'work' | 'chats') => html(PhoneTabs({ on, go() {}, needs: 3, factory: true }))
// As main.tsx composes it: the sidebar, the main column, the overlays, then the status bar (its tabs on a phone), all
// in .app.
const shell = (cls: string, side: string, main: string, over = '', tab = '', device = 'phone') =>
  `<div class="app ${device} ${cls}">${side || '<aside class="side"></aside>'}<main class="main">${main}</main>${over}${tab}</div>`

// Each screen group's markup, rendered once at the phone's width for the tests below.
let made: ReturnType<typeof render> | undefined
const markup = () => (made ??= render())
async function render() {
  ;(width(390), asRemote(true))
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never

  const a = new Proxy(
    {
      wsAt: () => [],
      factory: { on: false, fv: 'floor', n: { needs: 0, gate: 0 }, open() {} },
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
  const composerOf = (popup: ReactNode) =>
    html(
      createElement(Composer, {
        slash: { popup, onKey: () => false } as never,
        att: { atts: [], tags: [], add() {}, onPaste() {}, byTag() {}, over: false } as never,
        quotes: { tags: [], byTag() {} } as never,
        input: { current: null },
        text: popup ? '/' : '',
        setText() {},
        send() {},
        sendOff: true,
        rows: 1,
        placeholder: 'What to do?',
        chips: null,
        model: undefined,
      }),
    )
  const composer = composerOf(null)
  // the slash list open over the composer (slash.tsx): a popover up from the composer's box, as wide as it
  // a menu opened down from the composer, its room under it short: it goes up (menu.tsx place)
  const menu = composerOf(
    <Popover
      side="down"
      focus={false}
      anchor={{ x: 0, y: 0 }}
      close={() => {}}
      className="menu"
      role="menu"
      data-side="down"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <div
          key={i}
          role="menuitem"
          className="mi"
        >
          item {i}
        </div>
      ))}
    </Popover>,
  )
  const slash = composerOf(
    <Popover
      side="up"
      stretch
      focus={false}
      anchor={{ x: 0, y: 0 }}
      close={() => {}}
      className="menu slash"
      role="listbox"
      data-side="up" // the harness places it from these
      data-stretch="1"
    >
      {Array.from({ length: 16 }, (_, i) => (
        <div
          key={i}
          role="option"
          className="mi"
        >
          <span className="mono">/command-{i}</span>
          <span className="mi-label dim">what it does</span>
        </div>
      ))}
    </Popover>,
  )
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
    floor = html(f.v.el)
  await f.view('board')
  const boardView = html(f.v.el)
  f.done()
  const fm = await mount(client) // the numbers open (⚙): a popover above 1100 px, a drawer below, the screen on a phone
  await act(async () => fm.find((e) => e.props['data-met-open'])!.props.onClick())
  await fm.settle()
  const metrics = html(fm.v.el)
  fm.done()
  const fd = await mount(client)
  await fd.open('ENG-161') // a ticket's card, the drawer
  const doc = globalThis.document
  ;(globalThis as any).document = undefined // the drawer's portal (factory-card's Layer) inline, as no document has it
  const drawer = html(fd.v.el)
  ;(globalThis as any).document = doc
  fd.done()
  const s = await host(() =>
    Settings({
      client: { call: mock.call, ...noDock } as never,
      tickets: mockTickets() as never,
      init: { tab: 'general' },
      close() {},
      login() {},
      logout() {},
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
  // the main bar as main.tsx builds it: a workspace with a long name, its chats' tabs, the panel's button pressed
  const h0 = state.hosts[0]!,
    chats = rows().filter((r) => r.host === h0),
    ws0 = h0.workspaces.find((w) => w.id === chats[0]!.session.workspace.id)!
  const barOf = (phone: boolean) =>
    html(
      mainBar(
        {
          view: 'chat',
          allOpen: false,
          renaming: null,
          phone,
          leftOpen: false,
          rightOpen: true,
          wsKey: `${h0.name}/${ws0.id}`,
          wsRow: { host: h0, ws: { ...ws0, name: 'dd-212-a-workspace-whose-name-runs-on-and-on-past-the-bar' } },
          project: h0.projects.find((p) => p.id === ws0.projectId),
          chats,
          dragChat: null,
          cur: chats[0],
          composing: false,
          changes: { count: 3 } as never,
          wsTabs: [],
          activeTab: undefined,
          chatsView: false,
          thePr: undefined,
        },
        new Proxy({} as never, {
          get: (_, k) =>
            k === 'menuOn'
              ? () => ({})
              : k === 'cmd'
                ? () => ({ run() {} })
                : () => (k === 'pinnedChat' ? false : undefined),
        }),
      ),
    )
  const [barPhone, barTablet] = [barOf(true), barOf(false)]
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
  const rightOpen = html(
    createElement(Side, {
      client: { call: () => new Promise(() => {}), on: () => () => {} } as never,
      d,
      host: 'local',
      ws,
      tick: 0,
      open: true,
      panel: createElement('div', { className: 'panel' }),
    }),
  )
  const status = html(
    statusBar(
      { facN: { needs: 0, gate: 0 }, phone: false, curHost: 'local', behind: false, phoneTab: 'chats' },
      { setCtx() {}, cmd: () => ({ run() {} }) as never, statusItems: () => [], goTab() {}, selfUpdate() {} },
    ),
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
  const modal = html(
    <Dialog>
      <h3>Rename</h3>
      <input defaultValue="w1" />
      <div className="actions">
        <button>Cancel</button>
        <button className="primary">Save</button>
      </div>
    </Dialog>,
  )
  return {
    side,
    chat,
    question,
    strip,
    composer,
    slash,
    menu,
    metrics,
    barPhone,
    barTablet,
    workHtml,
    itemHtml,
    itemLong,
    floor,
    boardView,
    settings,
    right,
    rightOpen,
    status,
    pair,
    drawer,
    modal,
  }
}

test("every screen group at 390×844: one column, nothing wider than the phone, the design's controls in reach", async () => {
  const {
    side,
    chat,
    question,
    strip,
    composer,
    barPhone,
    workHtml,
    itemHtml,
    itemLong,
    floor,
    boardView,
    settings,
    right,
    pair,
  } = await markup()
  const L = await layout(SELECTORS, {
    chats: shell('pane-list', side, '', '', tabs('chats')),
    chat: shell('pane-main', '', `${barPhone}${chat}${strip}${question}${composer}`, '', tabs('chats')),
    work: shell('on-work', '', '', workHtml, tabs('work')),
    ticket: shell('on-work', '', '', itemHtml, tabs('work')),
    ticketLong: shell('on-work', '', '', itemLong, tabs('work')),
    floor: shell('on-work', '', '', floor, tabs('factory')),
    board: shell('on-work', '', '', boardView, tabs('factory')),
    settings: shell('pane-list', side, '', settings, tabs('chats')),
    side: shell('pane-side', side, '<div class="bar"></div>', right, tabs('chats')),
    pair,
    pairKb: pair,
    settingsKb: shell('pane-list', side, '', settings, tabs('chats')),
  })
  const b = (k: string, sel: string) => L[k]!.boxes[sel]!.filter((x) => x.display !== 'none') // display: none, as hidden
  // what the checks below measure is there to measure
  for (const [k, sel] of [
    ['floor', '.ff-stn'],
    ['floor', '.ff-needs .need'],
    ['board', '.bcell'],
    ['work', '.wcard'],
    ['ticket', '.wi-grid > *'],
  ] as const)
    expect([k, sel, L[k]!.boxes[sel]!.length > 0]).toEqual([k, sel, true])
  for (const [k, x] of Object.entries(L)) expect([k, x.iw, x.sw]).toEqual([k, 390, 390]) // the phone's width, nothing scrolls sideways
  for (const k of ['ticket', 'ticketLong']) expect(misfits(k, L[k]!)).toEqual([])

  // the tab bar: full width at the very bottom
  for (const k of ['chats', 'chat', 'work', 'floor', 'settings'])
    expect(b(k, '.tabbar').map((x) => [x.w, x.y + x.h])).toEqual([[390, 844]])
  // chats: the list alone, full width; a chat: the chat alone, its approval's main answer full width at the bottom
  expect([b('chats', '.side').map((x) => x.w), b('chats', '.main').length]).toEqual([[390], 0])
  expect([b('chat', '.side').length, b('chat', '.main').map((x) => x.w)]).toEqual([0, [390]])
  const answers = b('chat', '.ask.strip:not(.q-card) .ask-foot .actions > *'),
    allow = b('chat', '.ask.strip:not(.q-card) .ask-foot .actions > .primary')[0]!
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
  // the floor: the line runs down, a station a row across the phone, its chips readable; the YOU strip's entries
  // across it; the board one column at a time
  for (const c of b('floor', '.ff-stn')) expect(c.w).toBeGreaterThan(340)
  for (const c of b('floor', '.ff-stn .ff-col')) expect(c.w).toBeGreaterThan(200)
  for (const c of b('floor', '.ff-needs .need')) expect(c.w).toBeGreaterThan(340)
  expect(new Set(b('board', '.bcell').map((c) => c.x)).size).toBe(1)
  for (const c of b('board', '.bcell')) expect(c.w).toBeGreaterThan(340)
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

// The notch contract: env(safe-area-inset-*) read once, into :root's --safe-t/r/b/l; every other rule reads those (the
// layout harness sets them on a frame's <html> to stand a notch in).
const CSS = ['style.css', 'ui/ui.css', 'ui/tokens.css'].map((f) => ({
  f,
  css: readFileSync(join(import.meta.dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
}))
// each innermost rule: its selectors (a comma inside :is() kept) and its declarations
const rules = (css: string) =>
  [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map((m) => ({
    sel: m[1]!
      .trim()
      .split(/,(?![^(]*\))/)
      .map((x) => x.trim()),
    body: m[2]!,
  }))

test('env(safe-area-inset-*) only in the :root rule that defines --safe-t/r/b/l', () => {
  const out: string[] = []
  let root = false
  for (const { f, css } of CSS)
    for (const r of rules(css)) {
      const defines = ['t', 'r', 'b', 'l'].every((s) =>
        new RegExp(`--safe-${s}:\\s*env\\(safe-area-inset-`).test(r.body),
      )
      if (r.sel.join() === ':root' && defines) root = true
      else if (r.body.includes('env(safe-area')) out.push(`${f}: ${r.sel.join(', ')}`)
    }
  expect([root, out]).toEqual([true, []])
})

// The frame block (style.css, "The frame" to "The frame ends") alone reads the insets and the viewport's height: a layer's
// child sizes to the layer, never to the screen.
test('the insets and the viewport height read in the frame block only', () => {
  const out: string[] = []
  for (const f of ['style.css', 'ui/ui.css', 'ui/tokens.css']) {
    const raw = readFileSync(join(import.meta.dir, f), 'utf8'),
      [a, frame, b] = raw.split(/\/\* The frame(?: ends)?\b[^]*?\*\//)
    if (f === 'style.css') expect(frame && b !== undefined).toBeTruthy()
    const rest = (frame === undefined ? a! : a! + b!).replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of rest.matchAll(/env\(|--safe-|--inset-b|--band\b|--vv[ht]|100d?vh/g)) out.push(`${f}: ${m[0]}`)
  }
  expect(out).toEqual([])
})

// Fixed to an edge, not the whole screen: what each pads of the insets is its own.
const PINNED: Record<string, string> = {
  '.statusbar': "the desktop's bar on the bottom edge",
  '.tabbar': "the phone's bar on the bottom edge, the home bar inside it",
  '.pop': 'a popover at its anchor (top: 0 until measured)',
  '.toasts': 'a stack under the top edge, its own top past the notch',
  'html.phone': 'the document itself pinned (phone.tsx phoneDoc)',
  body: 'the document itself pinned (phone.tsx phoneDoc)',
}
test('every full-screen layer (position: fixed from the top) is one of FULL_SCREEN', () => {
  const fixed = new Set<string>(),
    top = new Set<string>()
  for (const { css } of CSS)
    for (const r of rules(css))
      for (const s of r.sel) {
        const subject = s.split(/\s+(?![^(]*\))/).at(-1)! // ponytail: by the last compound, the rules here name one class
        if (/(^|;)\s*position:\s*fixed/.test(r.body)) fixed.add(subject)
        if (/(^|;)\s*(inset|top):\s*0(px)?\s*(;|$)/.test(r.body)) top.add(subject)
      }
  const full = [...fixed].filter((s) => top.has(s) && !PINNED[s])
  expect(full.filter((s) => !FULL_SCREEN.includes(s))).toEqual([])
})

// A tablet's screens: the sidebar and the chat, the status bar at the foot; below WIDE the sidebar a drawer, open over a
// scrim; the right drawer open.
const tablet = (m: Awaited<ReturnType<typeof render>>, w: number): Record<string, string> => {
  const bar = m.barTablet,
    chat = `${bar}${m.chat}${m.strip}${m.composer}`,
    pad = (cls: string, main: string, over = '') => shell(cls, m.side, main, over, m.status, 'tablet')
  return {
    chat: pad('', chat),
    ...(w < WIDE && { left: pad('l-open', chat, '<div class="drawer-scrim"></div>') }),
    right: pad('', chat, m.rightOpen),
    slash: pad('', `${bar}${m.chat}${m.slash}`),
    menu: pad('', `${bar}${m.chat}${m.menu}`),
    metrics: pad('on-work', '', m.metrics),
    work: pad('on-work', '', m.workHtml),
    factory: pad('on-work', '', m.floor),
    drawer: pad('on-work', '', m.drawer),
    settings: pad('', '', m.settings),
    // Settings over a left drawer left open: the screen on top, the drawer under it (z), whatever the state says
    ...(w < WIDE && { settingsOver: pad('l-open', chat, `<div class="drawer-scrim"></div>${m.settings}`) }),
    modal: pad('', chat, m.modal),
    pair: m.pair,
  }
}
// Every screen group on each device, the notch and home bar stood in by --safe-*: no control out of reach.
// A control kept at the bottom: the composer (a tablet's with the right drawer open too), the pairing dock. The other
// screens end where their content ends (lists, settings, a sheet hanging from the top): no gap there is an inset's.
const DOCKED = new Set(['chat', 'slash', 'menu', 'right', 'pair'])
async function reach(devices: Record<string, Device>) {
  const m = await markup()
  const groups: Record<string, string> = {
    chats: shell('pane-list', m.side, '', '', tabs('chats')),
    chat: shell('pane-main', '', `${m.barPhone}${m.chat}${m.strip}${m.composer}`, '', tabs('chats')),
    slash: shell('pane-main', '', `${m.barPhone}${m.chat}${m.slash}`, '', tabs('chats')),
    menu: shell('pane-main', '', `${m.barPhone}${m.chat}${m.menu}`, '', tabs('chats')),
    metrics: shell('on-work', '', '', m.metrics, tabs('factory')),
    work: shell('on-work', '', '', m.workHtml, tabs('work')),
    factory: shell('on-work', '', '', m.floor, tabs('factory')),
    drawer: shell('on-work', '', '', m.drawer, tabs('factory')),
    settings: shell('pane-list', m.side, '', m.settings, tabs('chats')),
    modal: shell('pane-list', m.side, '', m.modal, tabs('chats')),
    pair: m.pair,
  }
  const screens = Object.fromEntries(
    Object.entries(devices).flatMap(([d, dev]) =>
      Object.entries(dev.tablet ? tablet(m, dev.w) : groups).map(([g, body]) => [`${g} ${d}`, { ...dev, body }]),
    ),
  )
  const L = await layout([], screens) // one Chrome for the whole matrix
  return Object.entries(L).flatMap(([k, f]) => {
    const [g, d] = k.split(' ')
    return unreachable(k, f, devices[d!]!.safe!, DOCKED.has(g!))
  })
}
test('phones: every control within the safe frame, uncovered, docked without a double gap', async () => {
  expect(await reach(PHONES)).toEqual([])
}, 120_000)
// Each check pinned by a screen that breaks it: a control under the notch, one under a transparent layer that takes its
// taps, a scroller's last control under the home bar once scrolled to its end, a docked control over a double gap.
test('unreachable() reports each way a control is out of reach', async () => {
  const d = PHONES['390x844']!,
    fixed = (css: string, inner = 'x') => `<button style="position: fixed; left: 100px; ${css}">${inner}</button>`
  const screens = {
    notch: fixed('top: 10px'),
    island: `${fixed('top: 300px')}<div class="modal-bg" style="opacity: 0"></div>`,
    scroller: `<div style="position: fixed; inset: 100px 0 0; overflow: auto"><div style="height: 2000px"></div><button>x</button></div>`,
    gap: shell(
      'pane-main',
      '',
      '<div style="flex: 1"></div><button style="margin-bottom: 60px">x</button>',
      '',
      tabs('chats'),
    ),
    small: `<div style="position: fixed; top: 300px; left: 100px"><span role="button" style="display: block; width: 24px; height: 24px; min-width: 0 !important; min-height: 0 !important"></span></div>`,
    clipped: `<div style="position: fixed; top: 100px; left: 0; width: 100px; overflow: hidden; white-space: nowrap"><span style="display: inline-block; width: 150px"></span><button>x</button></div>`,
    // a button across .main's clipped bottom, its lower half past it under the tab bar
    banded: shell(
      'pane-main',
      '',
      '<div style="flex: none; height: 670px"></div><button style="flex: none; height: 40px; min-height: 0">x</button>',
      '',
      tabs('chats'),
    ).replace('<main class="main">', '<main class="main" style="overflow: hidden">'),
  }
  const L = await layout([], Object.fromEntries(Object.entries(screens).map(([k, body]) => [k, { ...d, body }])))
  const found = (k: keyof typeof screens) => unreachable(k, L[k]!, d.safe!, k === 'gap').join('\n')
  expect(found('notch')).toContain('under the notch')
  expect(found('island')).toContain('covered by invisible div.modal-bg')
  expect(found('scroller')).toContain('under the bottom band')
  expect(found('gap')).toContain('px under its last control')
  expect(found('clipped')).toContain('clipped out by div')
  expect(found('notch')).not.toContain('smaller than') // a bare button: the touch floor (style.css) holds it at 44
  expect(found('small')).toContain('smaller than 44×44 (24×24)')
  expect(found('banded')).toContain('under the bottom band')
}, 30_000)
test('tablets: every control within the safe frame, uncovered, docked without a double gap', async () => {
  expect(await reach(TABLETS)).toEqual([])
}, 120_000)

// The board's widths (tablet.html): upright the sidebar a 320 px drawer, on its side a 300 px column; the right drawer
// min(480 px, 60vw) from under the 52 px main bar to the status bar, 44 px and the home bar's 20.
test("tablets: the sidebar, the drawers and the status bar at the board's sizes", async () => {
  const m = await markup()
  const at = (k: string, g: string) => ({ ...TABLETS[k]!, body: tablet(m, TABLETS[k]!.w)[g]! })
  const L = await layout(['.app > .side', 'aside.right', '.statusbar', '.main > .bar', '.main > .bar > .acts'], {
    left: at('768x1024', 'left'),
    right: at('768x1024', 'right'),
    wide: at('1180x820', 'right'),
  })
  const b = (k: string, sel: string) => L[k]!.boxes[sel]![0]!
  const r = (x: { x: number; y: number; w: number; h: number }) => [x.x, x.y, x.w, x.h].map(Math.round)
  expect(r(b('left', '.app > .side'))).toEqual([0, 24, 320, 936])
  expect(r(b('right', 'aside.right'))).toEqual([307, 76, 461, 884])
  expect(r(b('right', '.statusbar'))).toEqual([0, 960, 768, 64])
  expect(r(b('wide', '.app > .side'))).toEqual([0, 24, 300, 732])
  expect(r(b('wide', 'aside.right'))).toEqual([700, 76, 480, 680])
  expect(r(b('wide', '.main > .bar'))).toEqual([300, 24, 880, 52])
  // the real main bar, a long workspace name: one row, its actions (the panel button) whole at its right end
  for (const k of ['right', 'wide']) {
    const [bar, acts] = [b(k, '.main > .bar'), b(k, '.main > .bar > .acts')]
    expect([k, acts.w >= 24, Math.round(bar.x + bar.w - (acts.x + acts.w)) <= 8, acts.y >= bar.y]).toEqual([
      k,
      true,
      true,
      true,
    ])
  }
}, 30_000)

// A popover's cap is the screen's height, also inside a transformed ancestor (the tablet's left drawer: a popover's own
// containing block then), which a percentage would read instead.
test("a popover's cap is the screen's, not its transformed ancestor's", async () => {
  const items = Array.from({ length: 40 }, (_, i) => `<div class="mi" role="option">item ${i}</div>`).join('')
  const L = await layout(['.pop'], {
    drawer: {
      ...TABLETS['768x1024']!,
      body: `<div style="transform: translateX(0); height: 120px"><div class="pop menu" style="left: 0">${items}</div></div>`,
    },
  })
  expect(L.drawer!.boxes['.pop']![0]!.h).toBeGreaterThan(400)
}, 30_000)

// A menu down from a control low on the screen (anchor 600…640 at 390×844, the tab bar from 754): under it the band
// leaves 110 px for its 140, so it opens up. The frame read from style.css's own box (menu.tsx frameOf), in Chrome.
test('a popover low on the screen keeps above the tab bar', async () => {
  const items = Array.from({ length: 3 }, (_, i) => `<div class="mi" role="menuitem">item ${i}</div>`).join('')
  const main = `<div style="flex: none; height: 541px"></div><div style="flex: none; height: 40px"><div class="pop menu" data-side="down">${items}</div></div>`
  const d = PHONES['390x844']!
  const L = await layout([], { low: { ...d, body: shell('pane-main', '', main, '', tabs('chats')) } })
  const f = L.low!,
    pop = f.layers.find((l) => l.name.startsWith('div.pop'))!
  expect([Math.round(pop.bottom - pop.top), pop.bottom <= 600]).toEqual([140, true])
  expect(unreachable('low', f, d.safe!)).toEqual([])
}, 30_000)
