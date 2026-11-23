// The phone (DD-50) at 390 px, a screen group per test: the tab bar, Work, the ticket page, the factory, chats,
// settings and pairing; the remote surface (asRemote) never renders what serve --remote refuses. As work.test: hooks in
// OpenTUI's test renderer, the tree read and pressed without a DOM. The layout itself, in a browser: phone-layout.test.
import { afterEach, expect, test } from 'bun:test'

import { act, createElement, type ReactElement, type ReactNode } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { t } from '../i18n/index.ts'
import { asSessionId } from '../ids.ts'
import { fileItems } from './changes.tsx'
import { ApprovalStrip, QuestionCard } from './chat-composer.tsx'
import { Omitted } from './chat-rows.tsx'
import { Dock, Side } from './dock.tsx'
import { all, mount } from './factory-harness.tsx'
import { useDrawers } from './hooks/use-drawers.ts'
import { useLinkAsks } from './hooks/use-link-asks.ts'
import { linkVia } from './modals.tsx'
import { setLinks, syncLoadout } from './models.tsx'
import { Pair } from './pair.tsx'
import { board, host, html, text, noDock, width } from './phone-harness.tsx'
import { cut, type CutEvent, focusOnOpen, isPhone, KB0, kbNext, type KbEvent, phoneDoc, PhoneTabs } from './phone.tsx'
import { prefs, setPrefs } from './prefs.ts'
import { Settings } from './settings.tsx'
import { Sidebar } from './side.tsx'
import { asRemote } from './tauri.ts'
import { ctrled } from './term.tsx'
import type { MenuItems } from './ui/menu.tsx'
import { TicketActs } from './work-ticket.tsx'

afterEach(() => (width(1280), asRemote(false)))

test('the tab bar: under 600 px; the factory first with what waits for you, only with its lab', () => {
  width(390)
  expect(isPhone()).toBe(true)
  width(600)
  expect(isPhone()).toBe(false)
  const went: string[] = []
  const bar = PhoneTabs({ on: 'work', go: (x) => void went.push(x), needs: 3, factory: true })
  const tabs = all(bar).filter((e) => e.type === 'button')
  expect(tabs.map((b) => text(b.props.children))).toEqual([
    `${t('phone.tab.factory')}3`,
    t('phone.tab.work'),
    t('phone.tab.chats'),
  ])
  expect(tabs.map((b) => b.props['aria-current'])).toEqual([undefined, 'page', undefined])
  tabs[2]!.props.onClick()
  expect(went).toEqual(['chats'])
  expect(
    all(PhoneTabs({ on: 'chats', go() {}, needs: 0, factory: false }))
      .filter((e) => e.type === 'button')
      .map((b) => text(b.props.children)),
  ).toEqual([t('phone.tab.work'), t('phone.tab.chats')])
})

test('Work at 390 px: the columns become chips, Needs you first; one column at a time; the desktop keeps its five', async () => {
  width(390)
  const w = await board()
  const cols = () => w.find((e) => e.props['data-col']).map((c) => c.props['data-col'])
  const chips = () => w.find((e) => e.props.className?.startsWith?.('chip'))
  expect(chips().map((c) => c.props.className)).toEqual(['chip need', 'chip', 'chip', 'chip', 'chip'])
  expect(chips().map((c) => text(c.props.children).replace(/ \d+$/, ''))).toEqual(
    ['needs', 'progress', 'review', 'backlog', 'merged'].map((c) => t(`work.col.${c}` as never)),
  )
  expect(cols()).toEqual(['needs'])
  expect(w.find((e) => e.props['data-key']).map((e) => e.props['data-key'])).toEqual(['API-91'])
  // each chip shows its column alone, its count its cards
  for (const [i, col] of (['needs', 'progress', 'review', 'backlog', 'merged'] as const).entries()) {
    await act(async () => chips()[i]!.props.onClick())
    await w.settle()
    expect([cols(), chips()[i]!.props['aria-pressed']]).toEqual([[col], true])
    expect(text(chips()[i]!.props.children)).toEndWith(
      ` ${w.find((e) => e.props['data-key'] && e.type === 'article').length}`,
    )
  }
  await act(async () => chips()[3]!.props.onClick()) // Backlog: its card's Start work
  await w.settle()
  expect(html(w.el())).toContain(t('work.start'))
  w.done()

  width(1280)
  const d = await board()
  expect(d.find((e) => e.props['data-col']).length).toBe(5)
  expect(d.find((e) => e.props.className === 'work-chips')).toEqual([])
  d.done()
})

test("the ticket page at 390 px: the item's page with its acts, in one column (the rail first: style.css)", async () => {
  width(390)
  const w = await board('ENG-142')
  expect(w.find((e) => e.props['data-item']).map((e) => e.props['data-item'])).toEqual(['ENG-142'])
  expect(html(w.el())).toContain(t('work.startAnother'))
  expect(w.find((e) => e.props.className === 'work-chips')).toEqual([]) // the board's chips only
  w.done()
})

test('the ticket page at 390 px on a paired phone: comment, move to a tracker status, create (title, body, parent), the page read again', async () => {
  ;(width(390), asRemote(true))
  const page = await board('ENG-142')
  const el = page.find((e) => e.type === TicketActs)[0]!
  expect(el.props.k).toBe('ENG-142')
  expect(html(page.el())).toContain('data-ticket-acts') // in the one column, under the task
  page.done()
  const calls: unknown[][] = []
  const spy =
    (op: string, r: unknown) =>
    async (...a: unknown[]) => (calls.push([op, ...a]), r)
  const client = {
    tickets: {
      ...mockTickets(),
      comment: spy('comment', { id: 'c' }),
      move: spy('move', { state: 'Done' }),
      create: spy('create', { ref: 'new', key: 'ENG-300', url: 'u' }),
    },
  } as never
  let reads = 0,
    opened = ''
  const w = await host(() =>
    TicketActs({ client, k: 'ENG-142', at: 'In Progress', done: () => reads++, open: (k) => void (opened = k) }),
  )
  const select = () => w.find((e) => e.type === 'select' && e.props['aria-label'] === t('ticket.moveTo'))[0]!
  const opts = w.find((e) => e.type === 'option').map((e) => text(e.props.children))
  expect(opts).toEqual(['In Progress', 'Todo', 'Done']) // the current one first, not offered again
  const done = w.find((e) => e.type === 'option' && text(e.props.children) === 'Done')[0]!
  await act(async () => select().props.onChange({ target: { value: done.props.value } }))
  await w.settle()
  const area = () => w.find((e) => e.type === 'textarea' && e.props['aria-label'] === t('ticket.comment'))[0]!
  const button = (label: string) => w.find((e) => e.type === 'button' && text(e.props.children) === label)[0]!
  expect(button(t('ticket.comment')).props.disabled).toBe(true) // nothing typed
  await act(async () => area().props.onChange({ target: { value: 'looks good' } }))
  await w.settle()
  await act(async () => button(t('ticket.comment')).props.onClick())
  await w.settle()
  expect(area().props.value).toBe('')
  await act(async () => button(t('ticket.new')).props.onClick())
  await w.settle()
  const field = (label: string) =>
    w.find((e) => (e.type === 'input' || e.type === 'textarea') && e.props['aria-label'] === label)[0]!
  expect(field(t('ticket.parent')).props.value).toBe('ENG-142') // this ticket, unless changed
  expect(button(t('ticket.create')).props.disabled).toBe(true) // no title yet
  await act(async () => field(t('ticket.newTitle')).props.onChange({ target: { value: 'Follow-up' } }))
  await act(async () => field(t('ticket.newBody')).props.onChange({ target: { value: 'the rest' } }))
  await w.settle()
  await act(async () => button(t('ticket.create')).props.onClick())
  await w.settle()
  expect(calls).toEqual([
    ['move', 'ENG-142', done.props.value, undefined],
    ['comment', 'ENG-142', 'looks good', undefined],
    ['create', { title: 'Follow-up', body: 'the rest', parent: 'ENG-142' }, undefined],
  ])
  expect([reads, opened]).toEqual([2, 'ENG-300']) // read again after the move and the comment; the new one opened
  expect(w.find((e) => e.props['data-ticket-new'])).toEqual([])
  w.done()
})

test('the factory at 390 px on a paired phone: no line settings, no set up, no evaluate again; Halt all stays', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  // Line settings: in each project's submenu of the Line's menu
  const gear = async (m: Awaited<ReturnType<typeof mount>>) => {
    const items: MenuItems = await m.lineMenu()
    return items.flatMap((x) => x?.sub ?? []).filter((x) => x?.label === t('factory.settings')).length
  }
  const desk = await mount(client)
  expect(await gear(desk)).toBeGreaterThan(0)
  desk.done()
  ;(width(390), asRemote(true))
  const m = await mount(client)
  expect(await gear(m)).toBe(0)
  const out = html(m.v.el)
  for (const k of ['factory.settings', 'factory.evalAgain'] as const) expect(out).not.toContain(`>${t(k)}<`)
  expect((await m.lineMenu()).map((x) => x?.label)).toContain(t('factory.haltAll'))
  m.done()
})

test("chats at 390 px on a paired phone: the sidebar adds no project; its chat's right column has no dock (terminals, scripts)", async () => {
  width(390)
  const a = new Proxy(
    {
      wsAt: () => [],
      factory: { on: false, fv: 'floor', n: { needs: 0, gate: 0 }, open() {} },
      work: { n: 0, on: false, open() {} },
      report: { on: false, open() {} },
    } as any,
    { get: (o, k) => o[k] ?? (() => undefined) },
  )
  const side = () =>
    Sidebar({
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
    } as any)
  const addProject = (el: ReactNode) =>
    all(el).filter((e) => typeof e.props.label === 'string' && e.props.label.startsWith(t('side.addProjectTip'))).length
  const d = await host(side)
  expect(addProject(d.el())).toBeGreaterThan(0)
  d.done()
  asRemote(true)
  const r = await host(side)
  expect(addProject(r.el())).toBe(0)
  r.done()

  const ws = createMockClient().hosts()[0]!.workspaces[0]!
  const docks = (remote: boolean) => (
    asRemote(remote),
    all(Side({ client: {} as never, d: {} as never, host: 'local', ws, tick: 0, panel: <div>panel</div> })).filter(
      (e) => e.type === Dock,
    ).length
  )
  expect([docks(false), docks(true)]).toEqual([1, 0])
})

test("settings on a paired phone: its own pages only; no host's (ssh, secrets, trust, agents) and no Add host", async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const settings = () =>
    Settings({
      client: { call: mock.call, ...noDock } as never,
      tickets: mockTickets() as never,
      init: { tab: 'agents', host: 'local' },
      close() {},
      login() {},
      logout() {},
      install() {},
      addHost() {},
      reconnect() {},
      openFile() {},
      fileItems: () => [],
    })
  const nav = (el: ReactNode) =>
    all(el)
      .filter((e) => e.props.className?.startsWith?.('ghost nav-item'))
      .map((e) => text(e.props.children))
  const d = await host(settings)
  expect(nav(d.el())).toContain(t('cmd.addHost'))
  d.done()
  ;(width(390), asRemote(true))
  const off = await host(settings)
  expect(nav(off.el())).not.toContain(t('settings.page.env')) // its vault alone: only with the vault lab
  off.done()
  setLinks({ labs: ['vault'] })
  const r = await host(settings)
  expect(nav(r.el())).toEqual([
    t('settings.page.general'),
    t('settings.page.appearance'),
    t('settings.page.notifications'),
    t('settings.page.env'), // its vault part alone, read only
    t('settings.page.kits') + t('settings.beta'), // read only there
  ])
  expect(text(all(r.el()).find((e) => e.type === 'h2')!.props.children)).toBe(t('settings.page.general')) // a host page asked for: General
  r.done()
  setLinks({ labs: [] })
  const ap = await host(() =>
    Settings({
      client: { call: mock.call, ...noDock } as never,
      tickets: mockTickets() as never,
      init: { tab: 'appearance' },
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
  const page = () => html(ap.el())
  expect(page()).toContain(t('settings.app.theme'))
  expect(page()).not.toContain('term-preview') // no terminal here: its font and scrollback neither
  ap.done()
  // Push to this device: on the phone's Notifications only; no push manager here (Safari, not added to the Home Screen).
  const notif = () =>
    Settings({
      client: { call: mock.call, ...noDock, push: {} } as never,
      tickets: mockTickets() as never,
      init: { tab: 'notifications' },
      close() {},
      login() {},
      logout() {},
      install() {},
      addHost() {},
      reconnect() {},
      openFile() {},
      fileItems: () => [],
    })
  const n = await host(notif)
  expect(html(n.el())).toMatch(/<input(?=[^>]*name="push")(?=[^>]*disabled)/)
  expect(html(n.el())).toContain(t('settings.app.pushInstall'))
  n.done()
  asRemote(false)
  const nd = await host(notif)
  expect(html(nd.el())).not.toContain('name="push"')
  nd.done()
})

test('pairing at 390 px: the code cells, the Mac and the login, Pair at the bottom', async () => {
  width(390)
  const p = await host(() =>
    Pair({
      who: { node: 'mac', login: 'me@x', owner: true, paired: false },
      init: 'code',
      post: async () => new Response(null, { status: 403 }),
      open() {},
    }),
  )
  expect(p.find((e) => e.props.name === 'pair-code').length).toBe(1)
  const dock = p.find((e) => e.props.className === 'pair-dock')[0]!
  expect(
    all(dock)
      .filter((e) => e.type === 'button')
      .map((b) => text(b.props.children)),
  ).toEqual([t('pair.pair')])
  p.done()
})

test('the factory at 390 px: its views as tabs, the YOU strip on top; the board a column at a time', async () => {
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const client = { tickets: mockTickets(), call: mock.call } as never
  ;(width(390), asRemote(true))
  const m = await mount(client)
  const tabs = () =>
    all(m.find((e) => e.props.className === 'tabs'))
      .filter((e) => e.props.role === 'tab')
      .map((e) => [text(e.props.children), e.props['aria-selected']])
  expect(tabs()).toEqual([
    [t('factory.tab.floor'), true],
    [t('factory.tab.board'), false],
  ])
  expect(all(m.v.el).some((e) => e.props['data-you'])).toBe(true)
  await m.press(t('factory.tab.board'))
  expect(m.find((e) => e.props.className === 'bgrid')!.props['data-col']).toBe('QUEUE') // the phone's column
  await act(async () =>
    all(m.find((e) => e.props.className === 'ptabs'))
      .find((e) => e.type === 'button' && e.props.children[0] === 'WORK')!
      .props.onClick(),
  )
  await m.settle()
  expect(m.find((e) => e.props.className === 'bgrid')!.props['data-col']).toBe('WORK')
  m.done()
})

test("an escaped defect: a held row's own action (a kept one's window is over), a reason required; the row escapes", async () => {
  const mock = createMockClient(),
    sent: unknown[] = []
  state.hosts = mock.hosts()
  const client = {
    tickets: mockTickets(),
    call: (h: string, k: string, p: any) => (k === 'factory.escape' && sent.push(p), (mock.call as any)(h, k, p)),
  } as never
  ;(width(390), asRemote(true))
  const m = await mount(client)
  const action = async (k: string) => (await m.menu(k)).includes(t('factory.escape'))
  await m.view('board') // the kept one at its end
  expect([m.stateOf('ENG-158'), await action('ENG-158'), m.stateOf('ENG-157'), await action('ENG-157')]).toEqual([
    'merged',
    true,
    'kept',
    false,
  ])
  await m.menu('ENG-158', t('factory.escape'))
  const send = () => m.find((e) => e.type === 'button' && e.props.children === t('factory.escapeSend'))!
  expect(send().props.disabled).toBe(true)
  await act(async () =>
    m
      .find((e) => e.type === 'input' && e.props['aria-label'] === t('factory.escapeWhy'))!
      .props.onChange({ target: { value: 'the redirect loops again' } }),
  )
  await m.settle()
  await act(async () => send().props.onClick())
  await m.settle()
  expect(sent).toEqual([{ project: 'p1', key: 'ENG-158', reason: 'the redirect loops again' }])
  expect(m.stateOf('ENG-158')).toBe('escaped')
  m.done()
})

test("a chat's approval, plan and question at 390 px on a paired phone: their answers, the plan's hand-off too", () => {
  const plan = {
    type: 'approval_request',
    id: 'p',
    tool: 'ExitPlanMode',
    input: { plan: '1. edit' },
    session: asSessionId('s'),
    seq: 1,
    ts: 0,
  } as const
  const strip = () => html(createElement(ApprovalStrip, { ask: plan, approve: () => {}, plan: () => {} }))
  ;(width(390), asRemote(true))
  for (const b of [t('ap.approve'), t('ap.deny'), t('ap.handoff')]) expect(strip()).toContain(b)
  const bash = html(
    createElement(ApprovalStrip, {
      ask: {
        type: 'approval_request',
        id: 'a',
        tool: 'Bash',
        input: { command: 'ls' },
        always: 'Bash',
        session: asSessionId('s'),
        seq: 1,
        ts: 0,
      },
      approve: () => {},
    }),
  )
  for (const b of [t('ev.allowBtn'), t('ev.denyBtn'), t('ev.neverBtn')]) expect(bash).toContain(b)
  const q = html(
    createElement(QuestionCard, {
      q: {
        type: 'question',
        id: 'q',
        session: asSessionId('s'),
        seq: 2,
        ts: 0,
        questions: [{ header: 'Target', text: 'Which build?', options: [{ label: 'debug' }, { label: 'release' }] }],
      },
      answer: () => {},
    }),
  )
  for (const x of ['Which build?', 'debug', 'release']) expect(q).toContain(x)
})

test("a paired device: an event's part not shown says so, with no open (session.dump, a terminal); a file has no editor or discard", () => {
  const e = {
    type: 'assistant_text',
    text: 'x',
    omitted: 'text (2 MB)',
    session: asSessionId('s'),
    seq: 4,
    ts: 0,
  } as never
  expect(html(createElement(Omitted, { evs: [e], open: () => {} }))).toContain('<button')
  asRemote(true)
  const remote = html(createElement(Omitted, { evs: [e] }))
  expect(remote).not.toContain('<button')
  expect(remote).toContain(t('ev.notShown', { what: 'text (2 MB)' }))
  const items = fileItems({
    path: 'a.ts',
    abs: '/w/a.ts',
    view() {},
    editors: [{ label: 'VS Code', act() {} }],
    discard: { on: true, run() {} },
  })
  expect(items.flatMap((x) => (x ? [x.label] : []))).toEqual([
    t('diff.view'),
    t('menu.copyPath'),
    t('diff.copyRelPath'),
  ])
})

test('a phone either way up: the media query decides, the width alone without matchMedia', () => {
  const asked: string[] = []
  ;(globalThis as any).matchMedia = (q: string) => (
    asked.push(q),
    { matches: true, addEventListener() {}, removeEventListener() {} }
  )
  try {
    width(844) // a phone on its side: wider than PHONE, the query still matches
    expect([isPhone(), asked.length]).toEqual([true, 1])
  } finally {
    delete (globalThis as any).matchMedia
  }
  expect(isPhone()).toBe(false)
})

// iOS 26 standalone's web view cut a status bar short of the bottom (WebKit 313800): the screenshot's 797 of 844.
test('the cut web view: standalone, keyboard down, short of the screen by more than 20, either way up', () => {
  const at = (e: Partial<CutEvent>) =>
    cut({ standalone: true, kb: false, width: 390, inner: 797, screen: [390, 844], ...e })
  expect(at({})).toBe(true)
  expect(at({ inner: 844 })).toBe(false) // edge to edge
  expect(at({ standalone: false })).toBe(false) // a browser tab: its toolbars
  expect(at({ kb: true, inner: 450 })).toBe(false) // the keyboard
  expect(at({ width: 844, inner: 343 })).toBe(true) // on its side: the short side the full height
  expect(at({ width: 844, inner: 390 })).toBe(false)
})

// The keyboard told from the visual viewport's events (kbNext): each a sequence a device goes through, and html.kb after each.
test('the keyboard: up only with an editable focused; a resize, a turn, Android Back and a pinch', () => {
  const run = (...es: Partial<KbEvent>[]) => {
    let s = KB0
    return es.map(
      (e) => (s = kbNext(s, { width: 390, height: 844, inner: 844, zoom: false, editable: false, ...e })).kb,
    )
  }
  // a window resize, Split View, Stage Manager: shorter with nothing focused, then a field focused there
  expect(run({}, { height: 500, inner: 500 }, { height: 500, inner: 500, editable: true })).toEqual([
    false,
    false,
    false,
  ])
  // the keyboard up on a focus, down on the blur
  expect(run({}, { editable: true }, { height: 464, editable: true }, { editable: false })).toEqual([
    false,
    false,
    true,
    false,
  ])
  // iOS 26 standalone: innerHeight shrinks with it
  expect(run({ editable: true }, { height: 464, inner: 464, editable: true })).toEqual([false, true])
  // turned with the keyboard up: kept while the new width's height moves less than 100 px, until the blur
  expect(
    run(
      { editable: true },
      { height: 464, editable: true },
      { width: 844, height: 200, inner: 390, editable: true },
      { width: 844, height: 280, inner: 390, editable: true },
      { width: 844, height: 280, inner: 390 },
    ),
  ).toEqual([false, true, true, true, false])
  // turned with the keyboard up, the turn's event at the new width's full height before the keyboard's resize, then
  // Android's Back: back to the full height, 100 px over the lowest while held
  expect(
    run(
      { editable: true },
      { height: 464, editable: true },
      { width: 844, height: 390, inner: 390, editable: true },
      { width: 844, height: 200, inner: 390, editable: true },
      { width: 844, height: 390, inner: 390, editable: true },
    ),
  ).toEqual([false, true, true, true, false])
  // the same, the turn's event after the keyboard's resize
  // (the focus stays, the viewport grows past 100 px over the held one)
  expect(
    run(
      { editable: true },
      { height: 464, editable: true },
      { width: 844, height: 200, inner: 390, editable: true },
      { width: 844, height: 390, inner: 390, editable: true },
      { width: 844, height: 200, inner: 390, editable: true },
    ),
  ).toEqual([false, true, true, false, true])
  // turned with the keyboard down, then it comes up at the new width
  expect(
    run(
      { editable: true },
      { width: 844, height: 390, inner: 390, editable: true },
      { width: 844, height: 200, inner: 390, editable: true },
    ),
  ).toEqual([false, false, true])
  // Android's Back: the keyboard goes, the focus stays
  expect(run({ editable: true }, { height: 464, editable: true }, { editable: true })).toEqual([false, true, false])
  // a pinch: the viewport shrinks, no keyboard, focused or not
  expect(run({ editable: true }, { height: 400, zoom: true, editable: true }, { height: 400, zoom: true })).toEqual([
    false,
    false,
    false,
  ])
})

test("phoneDoc: html.phone for the stylesheet; the keyboard's height as --vvh, html.kb while it is up; all undone", () => {
  const cls = new Set<string>(),
    vars = new Map<string, string>(),
    on = new Map<string, () => void>()
  const doc = (globalThis as any).document,
    was = (globalThis as any).visualViewport
  const vv = {
    height: 844,
    addEventListener: (k: string, f: () => void) => on.set(k, f),
    removeEventListener: (k: string) => on.delete(k),
  }
  ;(globalThis as any).document = {
    ...doc,
    activeElement: { matches: () => true }, // the composer focused
    documentElement: {
      classList: {
        toggle: (c: string, v: boolean) => (v ? cls.add(c) : cls.delete(c)),
        remove: (...c: string[]) => c.forEach((x) => cls.delete(x)),
      },
      style: { setProperty: (k: string, v: string) => vars.set(k, v), removeProperty: (k: string) => vars.delete(k) },
    },
  }
  const size = [(globalThis as any).innerWidth, (globalThis as any).innerHeight]
  ;(((globalThis as any).visualViewport = vv),
    ((globalThis as any).innerWidth = 390),
    ((globalThis as any).innerHeight = 844))
  try {
    const undo = phoneDoc('phone')
    expect([[...cls], vars.get('--vvh')]).toEqual([['phone'], '844px'])
    ;((vv.height = 500), on.get('resize')!())
    expect([[...cls], vars.get('--vvh')]).toEqual([['phone', 'kb'], '500px'])
    ;(((globalThis as any).innerHeight = 500), on.get('resize')!()) // iOS 26 standalone: innerHeight shrinks with it
    expect([...cls]).toEqual(['phone', 'kb'])
    ;((vv.height = 844), ((globalThis as any).innerHeight = 844), on.get('resize')!()) // the keyboard goes, focus or not
    expect([...cls]).toEqual(['phone'])
    ;(((globalThis as any).innerWidth = 844),
      (vv.height = 390),
      ((globalThis as any).innerHeight = 390),
      on.get('resize')!()) // turned on its side
    expect([...cls]).toEqual(['phone'])
    ;((vv.height = 200), ((globalThis as any).innerHeight = 200), on.get('resize')!())
    expect([...cls]).toEqual(['phone', 'kb'])
    undo()
    expect([[...cls], vars.size, on.size]).toEqual([[], 0, 0])
    phoneDoc('desktop')
    expect([[...cls], on.size]).toEqual([[], 0]) // the desktop: no class, no listener
  } finally {
    ;(((globalThis as any).document = doc),
      ((globalThis as any).visualViewport = was),
      ([(globalThis as any).innerWidth, (globalThis as any).innerHeight] = size))
  }
})

test("the right column a phone's pane: shown whatever open, its head over the panel, no stored width", () => {
  const d = { tab: 'run', mine: [], terms: [], show() {} } as any,
    ws = { id: 'w1', dir: '/w1', projectId: 'p', name: 'w1', mode: 'worktree' } as any
  const client = { call: () => new Promise(() => {}), on: () => () => {} } as never
  const side = (head?: ReactElement) =>
    html(
      createElement(Side, {
        client,
        d,
        host: 'local',
        ws,
        tick: 0,
        open: false,
        panel: createElement('div', { className: 'panel' }),
        head,
      }),
    )
  expect(side()).toContain('display:none')
  const shown = side(createElement('div', { className: 'bar phone-side-bar' }))
  expect(shown).toContain('display:flex')
  expect(shown).not.toContain('width:')
  expect(shown.indexOf('phone-side-bar')).toBeLessThan(shown.indexOf('class="panel"'))
})

test("the sidebar is shown by default (⌘B hides it); a phone's terminal Ctrl makes the next letter its control code", () => {
  expect(prefs().leftOpen).toBe(true)
  expect([ctrled('c'), ctrled('C'), ctrled('['), ctrled('1'), ctrled('ab')]).toEqual([
    '\x03',
    '\x03',
    '\x1b',
    '1',
    'ab',
  ])
})

test('a paired device opens nothing on the Mac or a host: no About › Open file, no link through a host; the link options stay', async () => {
  let push = (_: any) => {}
  syncLoadout({ on: (f: any) => ((push = f), () => {}), setLoadout: async () => ({}) })
  push({
    type: 'loadout',
    loadout: [],
    openLinks: 'ask',
    browsers: [{ id: 'chrome', name: 'Chrome' }],
    prefsFile: '/Users/me/.config/duckdock/prefs.json',
  })
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const general = () =>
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
    })
  const d = await host(general)
  expect(html(d.el())).toContain(t('settings.openFile'))
  expect(linkVia('server-1')).toBe('server-1')
  d.done()
  ;(width(390), asRemote(true))
  const r = await host(general)
  expect(html(r.el())).not.toContain(t('settings.openFile'))
  for (const name of ['openLinks', 'hostBrowser', 'browserProfile']) expect(html(r.el())).toContain(`name="${name}"`)
  expect([linkVia('server-1'), linkVia('local')]).toEqual([undefined, undefined]) // OpenAsk offers no "via host"
  r.done()
})

test('the composer takes the focus on a touch device only in a new chat; a mouse always', () => {
  expect([true, false].map((c) => focusOnOpen(true, c))).toEqual([true, false])
  expect([true, false].map((c) => focusOnOpen(false, c))).toEqual([true, true])
})

// The tablet's drawers (hooks/use-drawers.ts): its sidebar at 1024 px and over, a left drawer below; the right column a
// drawer at any width; one at a time.
test('a tablet: the sidebar stays when wide whatever ⌘B left; narrower a drawer that a scrim tap, a pick or a turn closes', async () => {
  let d!: ReturnType<typeof useDrawers>
  const step = async (f?: () => void) => (f?.(), await r.settle())
  const doc = (globalThis as any).document
  ;(globalThis as any).document = { ...doc, documentElement: { dataset: {} } } // setPrefs applies its theme there
  setPrefs({ leftOpen: false })
  width(1180) // on its side
  let overlaid = false
  const r = await host(() => ((d = useDrawers('tablet', overlaid)), null))
  try {
    expect([d.leftOpen, d.scrim]).toEqual([true, false]) // leftOpen false in prefs: shown anyway
    await step(() => width(820)) // upright
    expect(d.leftOpen).toBe(false)
    await step(d.toggleLeft) // the bar's button
    expect([d.leftOpen, d.scrim]).toEqual([true, true])
    await step(d.close) // the scrim
    expect([d.leftOpen, d.scrim]).toEqual([false, false])
    await step(d.toggleLeft)
    await step(d.picked) // a chat picked, the selected one too
    expect(d.leftOpen).toBe(false)
    await step(d.toggleRight)
    await step(d.toggleLeft) // one drawer at a time: the left closes the right
    expect([d.leftOpen, d.right]).toEqual([true, false])
    await step(() => width(1180)) // turned: the sidebar a column, the drawer's state gone
    await step(() => width(820))
    expect(d.leftOpen).toBe(false)
    await step(d.toggleRight) // the panel button, pressed again
    await step(d.toggleRight)
    expect(d.right).toBe(false)
    await step(d.toggleLeft) // a screen opened (Settings by the drawer's gear, a board, the palette): both drawers shut
    await step(() => (overlaid = true))
    expect([d.leftOpen, d.scrim]).toEqual([false, false])
    await step(() => (overlaid = false))
    await step(d.toggleRight)
    await step(() => (overlaid = true))
    expect(d.right).toBe(false)
  } finally {
    r.done()
    width(1280)
  }
  // elsewhere the sidebar is ⌘B's (prefs leftOpen), the hook's toggle flips it; a phone has none
  const other = async (device: 'phone' | 'desktop') => {
    const h = await host(() => ((d = useDrawers(device, false)), null))
    h.done()
    return [d.leftOpen, d.right, d.scrim]
  }
  setPrefs({ leftOpen: true })
  expect([await other('desktop'), await other('phone')]).toEqual([
    [true, false, false],
    [false, false, false],
  ])
  d.toggleLeft()
  expect([prefs().leftOpen, (await other('desktop'))[0]]).toEqual([false, false])
  setPrefs({ leftOpen: true })
  ;(globalThis as any).document = doc
})

// On a touch screen the composer takes the focus only in a new chat (focusComposer), whatever gives it back: here a link
// ask closed with nothing focused (hooks/use-link-asks.ts).
test('a link ask closed on a touch screen leaves the composer unfocused outside a new chat', async () => {
  const doc = (globalThis as any).document,
    mm = (globalThis as any).matchMedia,
    body = {}
  ;(globalThis as any).document = { ...doc, body, activeElement: body }
  ;(globalThis as any).matchMedia = (q: string) => ({
    matches: q === '(pointer: coarse)',
    addEventListener() {},
    removeEventListener() {},
  })
  try {
    const focused: number[] = []
    for (const composing of [false, true])
      focused.push(
        await (async () => {
          let n = 0,
            a!: ReturnType<typeof useLinkAsks>
          const input = { current: { focus: () => n++ } as never }
          const r = await host(
            () => (
              (a = useLinkAsks({
                client: { on: () => () => {} } as never,
                view: 'chat',
                overlay: null,
                input,
                composing,
                wsRow: undefined,
              })),
              null
            ),
          )
          n = 0 // the first render's
          await act(async () => a.setAsks([{ url: 'https://x' }]))
          await act(async () => a.setAsks([]))
          r.done()
          return n
        })(),
      )
    expect(focused).toEqual([0, 1])
  } finally {
    ;(globalThis as any).document = doc
    ;(globalThis as any).matchMedia = mm
  }
})
