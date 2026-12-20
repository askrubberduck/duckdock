/** @jsxImportSource react */
// The phone's layout (DD-50), measured: each screen group rendered (the components' own markup, the remote surface) and
// laid out at 390×844 (phone-harness layout). Nothing may scroll sideways; each screen's own checks below.
import { afterAll, expect, test } from 'bun:test'

import { act, createElement, type ReactNode } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { readHost, readSettings } from '../client/scope.ts'
import { rows, state } from '../client/store.ts'
import { asSessionId } from '../ids.ts'
import type { AgentEvent, SessionEvent } from '../protocol.ts'
import { ApprovalStrip, QuestionCard } from './chat-composer.tsx'
import { Chat } from './chat.tsx'
import { Composer } from './composer.tsx'
import { mount } from './factory-harness.tsx'
import { Pair } from './pair.tsx'
import { mainBar } from './panes/bar.tsx'
import { windowBanners } from './panes/chat.tsx'
import { statusBar } from './panes/footer.tsx'
import { sidePane } from './panes/side.tsx'
import {
  board,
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
import { WIDE } from './phone.tsx'
import { Settings } from './settings.tsx'
import { Sidebar } from './side.tsx'
import { asRemote } from './tauri.ts'
import { Popover } from './ui/menu.tsx'
import { Dialog } from './ui/ui.tsx'

const SELECTORS = [
  '.side',
  '.main',
  '.col',
  '.work .card',
  '.work-chips',
  '.wi-grid',
  '.wi-grid > *',
  '.wi-tacts',
  '.wi-tacts textarea',
  '.wi-tacts .dd-sel',
  '.stn',
  '.floor-wrap .decision',
  '.bcell',
  '.settings-nav',
  '.settings-main',
  '.ls-row',
  '.ls-row > *',
  'aside.right',
  '.panel',
  '.dock',
  '.pair-dock button',
  '.decision.strip:not(.q-card) .decision-actions > *',
  '.decision.strip:not(.q-card) .decision-actions > .accent',
]
afterAll(() => (asRemote(false), width(1280)))

const evs = (...es: AgentEvent[]) =>
  es.map((e, i) => ({ ...e, session: asSessionId('s'), seq: i + 1, ts: 1000 * (i + 1) }) as SessionEvent)
// As main.tsx composes it: the sidebar, the main column, the overlays, then the status bar (tablet/desktop), all in .app.
const shell = (cls: string, side: string, main: string, over = '', bar = '', device = 'phone') =>
  `<div class="app ${device} ${cls}">${side || '<aside class="side"></aside>'}<main class="main">${main}</main>${over}${bar}</div>`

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
      accounts: { on: false, open() {} },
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
          <span className="mi-label muted">what it does</span>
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
  // a host's tab Environment on the phone: an own variable with a long value, an own secret with its two buttons
  await mock.call('local', 'settings.setHost', {
    patch: { env: { DATABASE_URL_FOR_THE_STAGING_REPLICA: 'postgres://app:${secret:DB_PASS}@db.example.com/app' } },
  })
  await mock.call('local', 'secret.set', { name: 'DB_PASS', value: 'p' })
  await Promise.all([readSettings(mock.call, 'local'), readHost(mock.call, 'local', 'secrets')])
  const page = async (init: Parameters<typeof Settings>[0]['init']) => {
    const p = await host(() =>
      Settings({
        client: { call: mock.call, ...noDock } as never,
        tickets: mockTickets() as never,
        init,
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
    const out = html(p.el())
    p.done()
    return out
  }
  const hostEnv = await page({ tab: 'host', host: 'local', sec: 'env' })
  // the hosts' groups: a list of four columns on the desktop
  await Promise.all((['kitLib', 'groups'] as const).map((k) => readHost(mock.call, 'local', k)))
  const groups = await page({ tab: 'groups' })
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
          renaming: null,
          phone,
          nav: null,
          rightOpen: true,
          wsKey: `${h0.name}/${ws0.id}`,
          wsRow: { host: h0, ws: { ...ws0, name: 'dd-212-a-workspace-whose-name-runs-on-and-on-past-the-bar' } },
          project: h0.projects.find((p) => p.id === ws0.projectId),
          chats,
          cur: chats[0],
          composing: false,
          changes: { count: 3, sum: () => 0 } as never,
          wsTabs: [],
          activeTab: undefined,
          chatsView: false,
          thePr: undefined,
        },
        new Proxy({} as never, {
          get: (_, k) => (k === 'menuOn' ? () => ({}) : () => (k === 'pinnedChat' ? false : undefined)),
        }),
      ),
    )
  const [barPhone, barTablet] = [barOf(true), barOf(false)]
  const offline = html(
    windowBanners(
      { client: { connected: () => true } as never, wsRow: { host: h0, ws: ws0 }, hostDown: true },
      { restoreWs: async () => {} },
    ),
  )
  const d = { tab: 'run', mine: [], terms: [], show() {} } as any,
    ws = { id: 'w1', dir: '/w1', projectId: 'p1', name: 'w1', mode: 'worktree' } as any
  const sideOf = (phone: boolean) =>
    html(
      sidePane(
        {
          client: { call: () => new Promise(() => {}), on: () => () => {} } as never,
          columnShown: true,
          phone,
          tick: 0,
          ports: [],
          wsKey: null,
          wsRow: { host: { name: 'local' }, ws } as never,
          project: undefined,
          dock: d,
          dockFolded: false,
          behind: false,
          column: createElement('div', { className: 'panel' }),
          strip: false,
          width: undefined,
        },
        { closeSide() {}, size() {}, foldDock() {} },
      ),
    )
  const [right, rightOpen] = [sideOf(true), sideOf(false)]
  const status = html(
    statusBar(
      { curHost: 'local', behind: false, card: null },
      { setCard() {}, hostCard: {} as never, selfUpdate() {} },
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
    <Dialog onClose={() => {}}>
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
    offline,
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
    hostEnv,
    groups,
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
    hostEnv,
    groups,
    right,
    pair,
  } = await markup()
  const L = await layout(SELECTORS, {
    chat: shell('', side, `${barPhone}${chat}${strip}${question}${composer}`),
    left: shell('l-open', side, `${barPhone}${chat}${composer}`, '<div class="drawer-scrim"></div>'),
    work: shell('on-work', side, '', workHtml),
    ticket: shell('on-work', side, '', itemHtml),
    ticketLong: shell('on-work', side, '', itemLong),
    floor: shell('on-work', side, '', floor),
    board: shell('on-work', side, '', boardView),
    settings: shell('', side, `${barPhone}${chat}${composer}`, settings),
    hostEnv: shell('', side, `${barPhone}${chat}${composer}`, hostEnv),
    groups: shell('', side, `${barPhone}${chat}${composer}`, groups),
    side: shell('pane-side', side, '<div class="bar"></div>', right),
    pair,
    pairKb: pair,
    settingsKb: shell('', side, `${barPhone}${chat}${composer}`, settings),
  })
  const b = (k: string, sel: string) => L[k]!.boxes[sel]!.filter((x) => x.display !== 'none') // display: none, as hidden
  // what the checks below measure is there to measure
  for (const [k, sel] of [
    ['floor', '.stn'],
    ['floor', '.floor-wrap .decision'],
    ['board', '.bcell'],
    ['work', '.work .card'],
    ['ticket', '.wi-grid > *'],
    ['hostEnv', '.ls-row'],
    ['groups', '.ls-row'],
  ] as const)
    expect([k, sel, L[k]!.boxes[sel]!.length > 0]).toEqual([k, sel, true])
  for (const [k, x] of Object.entries(L)) expect([k, x.iw, x.sw]).toEqual([k, 390, 390]) // the phone's width, nothing scrolls sideways
  for (const k of ['ticket', 'ticketLong']) expect(misfits(k, L[k]!)).toEqual([])

  // chat is the primary screen at full width (the left drawer off-screen); opening the menu slides the 320 px drawer in
  expect([b('chat', '.main').map((x) => x.w), b('chat', '.side')[0]!.x < 0]).toEqual([[390], true])
  expect([b('left', '.side')[0]!.x, b('left', '.side')[0]!.w]).toEqual([0, 320])
  const answers = b('chat', '.decision.strip:not(.q-card) .decision-actions > *'),
    allow = b('chat', '.decision.strip:not(.q-card) .decision-actions > .accent')[0]!
  expect(allow.w).toBeGreaterThan(300)
  expect(allow.h).toBeGreaterThanOrEqual(44)
  expect(answers.length).toBe(4) // Allow once, Deny, Deny and stop, ⋯ (Always, Never)
  expect(Math.max(...answers.map((x) => x.y))).toBe(allow.y) // the lowest of them
  // Work: one column of full-width cards under the chips
  expect(b('work', '.col').length).toBe(1)
  for (const c of b('work', '.work .card')) expect(c.w).toBeGreaterThan(330)
  expect(b('work', '.work-chips')[0]!.w).toBe(390)
  // the ticket page: the rail over the task, one track, the long fixtures too
  for (const k of ['ticket', 'ticketLong']) expect(b(k, '.wi-grid')[0]!.cols.split(' ').length).toBe(1)
  // its acts (DD-62): the move and the comment box across the column, inside the phone
  const [ta, box, sel] = [
    b('ticket', '.wi-tacts')[0]!,
    b('ticket', '.wi-tacts textarea')[0]!,
    b('ticket', '.wi-tacts .dd-sel')[0]!,
  ]
  expect([box.w > 300, box.x + box.w <= 390, sel.x + sel.w <= 390, Math.abs(box.w - ta.w) < 1]).toEqual([
    true,
    true,
    true,
    true,
  ])
  // the floor: the line runs down, a station a row across the phone, its chips readable; the YOU strip's entries
  // across it; the board one column at a time
  for (const c of b('floor', '.stn')) expect(c.w).toBeGreaterThan(340)
  for (const c of b('floor', '.floor-wrap .decision')) expect(c.w).toBeGreaterThan(340)
  expect(new Set(b('board', '.bcell').map((c) => c.x)).size).toBe(1)
  for (const c of b('board', '.bcell')) expect(c.w).toBeGreaterThan(340)
  // settings: the nav list fills the phone; a pick shows its page alone (the back in its head returns)
  expect([b('settings', '.settings-nav').map((x) => x.w), b('settings', '.settings-main')]).toEqual([[390], []])
  // a host's tab Environment: each row and its action inside the phone, nothing cut off at the right
  for (const sel of ['.ls-row', '.ls-row > *'])
    for (const x of b('hostEnv', sel)) expect(x.x + x.w).toBeLessThanOrEqual(390)
  expect(L.groups!.wide).toEqual([]) // nor does the page scroll sideways under a list of more columns
  // the right column's pane: alone, full width, the panel over the dock sharing the height
  expect([b('side', '.main').length, b('side', 'aside.right').map((x) => x.w)]).toEqual([0, [390]])
  const [panel, dock] = [b('side', '.panel')[0]!, b('side', '.dock')[0]!]
  expect([panel.w, dock.w, panel.y + panel.h <= dock.y, Math.abs(panel.h - dock.h) < 2]).toEqual([390, 390, true, true])
  // pairing: Pair a full-width 44 px target
  const pb = b('pair', '.pair-dock button')[0]!
  expect(pb.h).toBeGreaterThanOrEqual(44)
  expect(pb.w).toBeGreaterThan(340)
  // the keyboard up: Pair and the settings list end above it
  expect(b('pairKb', '.pair-dock button')[0]!).toSatisfy((x) => x.y + x.h <= 380)
  expect(b('settingsKb', '.settings-nav')[0]!).toSatisfy((x) => x.y + x.h <= 380)
}, 30_000)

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
  const chat = `${m.barPhone}${m.chat}${m.composer}` // a page over the chat hides it, still mounted
  const groups: Record<string, string> = {
    chat: shell('', m.side, `${m.barPhone}${m.chat}${m.strip}${m.composer}`),
    offline: shell('', m.side, `${m.barPhone}${m.offline}${m.chat}${m.strip}${m.composer}`),
    left: shell('l-open', m.side, `${m.barPhone}${m.chat}${m.composer}`, '<div class="drawer-scrim"></div>'),
    side: shell('pane-side', m.side, '<div class="bar"></div>', m.right),
    slash: shell('', m.side, `${m.barPhone}${m.chat}${m.slash}`),
    menu: shell('', m.side, `${m.barPhone}${m.chat}${m.menu}`),
    metrics: shell('on-work', m.side, chat, m.metrics),
    work: shell('on-work', m.side, chat, m.workHtml),
    factory: shell('on-work', m.side, chat, m.floor),
    drawer: shell('on-work', m.side, chat, m.drawer),
    settings: shell('', m.side, `${m.barPhone}${m.chat}${m.composer}`, m.settings),
    settingsOver: shell(
      'l-open',
      m.side,
      `${m.barPhone}${m.chat}${m.composer}`,
      `<div class="drawer-scrim"></div>${m.settings}`,
    ),
    modal: shell('', m.side, `${m.barPhone}${m.chat}${m.composer}`, m.modal),
    pair: m.pair,
  }
  const screens = Object.fromEntries(
    Object.entries(devices).flatMap(([d, dev]) =>
      Object.entries(dev.tablet ? tablet(m, dev.w) : groups).map(([g, body]) => [`${g} ${d}`, { ...dev, body }]),
    ),
  )
  const FOLD = '.decision.strip .fold-box',
    COMMAND = `${FOLD} > *`,
    STRIP = '.decision.strip',
    ANSWERS = `${STRIP} > .decision-actions`
  const L = await layout([FOLD, COMMAND, STRIP, ANSWERS], screens) // one Chrome for the whole matrix
  return Object.entries(L).flatMap(([k, f]) => {
    const [g, d] = k.split(' '),
      [box, command, strip, answers] = [FOLD, COMMAND, STRIP, ANSWERS].map((x) => f.boxes[x]![0]),
      dev = devices[d!]!
    return [
      ...unreachable(k, f, dev.safe!, DOCKED.has(g!)),
      // the human must read what they allow: a short screen scrolls the approval, never squeezes its command
      ...(box && box.h < command!.h - 0.5 ? [`${k}: the approval cuts its command (${box.h} < ${command!.h})`] : []),
      // an upright phone without its keyboard has room for the answers too, a notice above the chat or not
      ...(strip && dev.phone && !dev.kb && dev.h > dev.w && answers!.y + answers!.h > strip.y + strip.h + 0.5
        ? [`${k}: the approval's answers need a scroll (${answers!.y + answers!.h} > ${strip.y + strip.h})`]
        : []),
    ]
  })
}
test('phones: every control within the safe frame, uncovered, an approval with its command whole, docked without a double gap', async () => {
  expect(await reach(PHONES)).toEqual([])
}, 120_000)
// The detector's self-test: a broken unreachable() would pass the matrices above vacuously.
// Each check pinned by a screen that breaks it: a control under the notch, one under a transparent layer that takes its
// taps, a scroller's last control under the home bar once scrolled to its end, a docked control over a double gap.
test('unreachable() reports each way a control is out of reach', async () => {
  const d = PHONES['390x844']!,
    fixed = (css: string, inner = 'x') => `<button style="position: fixed; left: 100px; ${css}">${inner}</button>`
  const screens = {
    notch: fixed('top: 10px'),
    island: `${fixed('top: 300px')}<div class="modal-bg" style="opacity: 0"></div>`,
    scroller: `<div style="position: fixed; inset: 100px 0 0; overflow: auto"><div style="height: 2000px"></div><button>x</button></div>`,
    gap: shell('', '', '<div style="flex: 1"></div><button style="margin-bottom: 60px">x</button>'),
    small: `<div style="position: fixed; top: 300px; left: 100px"><span role="button" style="display: block; width: 24px; height: 24px; min-width: 0 !important; min-height: 0 !important"></span></div>`,
    clipped: `<div style="position: fixed; top: 100px; left: 0; width: 100px; overflow: hidden; white-space: nowrap"><span style="display: inline-block; width: 150px"></span><button>x</button></div>`,
    // a button extending past the home bar safe inset (bottom > 844 - 34)
    banded: shell(
      '',
      '',
      '<div style="flex: none; height: 730px"></div><button style="flex: none; height: 40px; min-height: 0">x</button>',
    ),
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
  const L = await layout(
    ['.app > .side', 'aside.right', '.statusbar', '.main > .topbar', '.main > .topbar > :last-child'],
    {
      left: at('768x1024', 'left'),
      right: at('768x1024', 'right'),
      wide: at('1180x820', 'right'),
    },
  )
  const b = (k: string, sel: string) => L[k]!.boxes[sel]![0]!
  const r = (x: { x: number; y: number; w: number; h: number }) => [x.x, x.y, x.w, x.h].map(Math.round)
  expect(r(b('left', '.app > .side'))).toEqual([0, 24, 320, 936])
  expect(r(b('right', 'aside.right'))).toEqual([307, 76, 461, 884])
  expect(r(b('right', '.statusbar'))).toEqual([0, 960, 768, 64])
  expect(r(b('wide', '.app > .side'))).toEqual([0, 24, 300, 732])
  expect(r(b('wide', 'aside.right'))).toEqual([700, 76, 480, 680])
  expect(r(b('wide', '.main > .topbar'))).toEqual([300, 24, 880, 52])
  // the real main bar, a long workspace name: one row, its actions (the panel button) whole at its right end
  for (const k of ['right', 'wide']) {
    const [bar, acts] = [b(k, '.main > .topbar'), b(k, '.main > .topbar > :last-child')]
    expect([k, acts.w >= 24, Math.round(bar.x + bar.w - (acts.x + acts.w)) <= 12, acts.y >= bar.y]).toEqual([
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

// A menu down from a control low on the screen (anchor 680…720 at 390×844, the home bar from 810): under it the inset
// leaves 90 px for its 132, so it opens up. The frame read from style.css's own box (menu.tsx frameOf), in Chrome.
test('a popover low on the screen keeps above the home bar', async () => {
  const items = Array.from({ length: 3 }, (_, i) => `<div class="mi" role="menuitem">item ${i}</div>`).join('')
  const main = `<div style="flex: none; height: 621px"></div><div style="flex: none; height: 40px"><div class="pop menu" data-side="down">${items}</div></div>`
  const d = PHONES['390x844']!
  const L = await layout([], { low: { ...d, body: shell('', '', main) } })
  const f = L.low!,
    pop = f.layers.find((l) => l.name.startsWith('div.pop'))!
  expect([Math.round(pop.bottom - pop.top), pop.bottom <= 680]).toEqual([132, true])
  expect(unreachable('low', f, d.safe!)).toEqual([])
}, 30_000)
