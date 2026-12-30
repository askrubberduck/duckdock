// More phone screens at 390×844 (DD-64), apart from phone-layout.test so neither file is the slow one: the usage report,
// the diff view, a new chat's composer as a paired device gets it, Settings › Notifications. Nothing scrolls sideways.
import { afterAll, expect, test } from 'bun:test'

import { createElement } from 'react'

import { boardPost } from '../../client/board/fixture.ts'
import { createMockClient, mockTickets } from '../../client/mock.ts'
import { state } from '../../client/store.ts'
import { asAutomationId, asWorkspaceId } from '../../protocol/ids.ts'
import { AutomationsPage } from '../automations/automations.tsx'
import { BoardAll } from '../board/all.tsx'
import { Composer } from '../chat/composer.tsx'
import { mount } from '../factory/harness.tsx'
import { useChanges } from '../files/changes.tsx'
import ChangesView from '../files/diff.tsx'
import { Report } from '../report.tsx'
import { Settings } from '../settings/settings.tsx'
import { asRemote } from '../tauri.ts'
import { board, host, html, layout, noDock, PHONES, unreachable, width } from './harness.tsx'

afterAll(() => (asRemote(false), width(1280)))
const SELECTORS = [
  '.kpis',
  '.report-chart',
  '.diff-head',
  '.composer',
  '.composer .send-btn',
  '#sec-push',
  '#sec-notify-approval',
]

test("the usage report, the diff view, a device's new-chat composer and Settings › Notifications fit 390 px", async () => {
  ;(width(390), asRemote(true))
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const until = async (h: Awaited<ReturnType<typeof host>>, sel: string) => {
    for (let i = 0; i < 60 && !html(h.el()).includes(sel); i++) await h.settle()
    const out = html(h.el())
    h.done()
    expect([sel, out.includes(sel)]).toEqual([sel, true])
    return out
  }
  const report = await until(await host(() => Report({ client: mock as never, close() {} })), 'class="kpis"')
  const diff = await until(
    await host(() => {
      const c = useChanges({
        client: mock as never,
        at: { host: 'local', ws: asWorkspaceId('a3f9') },
        on: true,
        branch: 'main',
        tick: 0,
        bases: [],
        confirm: () => {},
        canRevert: false,
      })
      const v = ChangesView({
        c,
        menu: { on: () => ({}), dots: () => null, items: () => [] } as never,
        comment: () => {},
      })
      // CodeView renders its files in a real DOM only: the headers it is given are laid out under the toolbar instead
      const find = (n: any): any =>
        !n?.props
          ? undefined
          : n.props.className === 'diff-body'
            ? n
            : [n.props.children].flat().map(find).find(Boolean)
      const cv = find(v)
      return createElement(
        'div',
        { className: 'all-changes' },
        v,
        ...(cv?.props.items ?? []).map((it: { id: string }) =>
          createElement('div', { key: it.id }, cv.props.renderCustomHeader(it)),
        ),
      )
    }),
    'class="file-hdr diff-head',
  )
  // as main.tsx builds it for a paired device: no permission chip, no model menu or agent options, no plan badge
  const composer = html(
    createElement(Composer, {
      slash: { popup: null, onKey: () => false } as never,
      att: { atts: [], tags: [], add() {}, onPaste() {}, byTag() {}, over: false } as never,
      quotes: { tags: [], byTag() {} } as never,
      input: { current: null },
      text: 'fix the flaky test',
      setText() {},
      send() {},
      sendOff: false,
      rows: 1,
      placeholder: 'What to do?',
      mode: 'plan',
      chips: createElement('span', { className: 'muted' }, 'a hint'),
      model: undefined,
    }),
  )
  const push = {
    key: async () => ({ key: '' }),
    subscribe: async () => ({}),
    unsubscribe: async () => ({}),
  }
  const notifications = await until(
    await host(() =>
      Settings({
        client: { call: mock.call, ...noDock, push } as never,
        tickets: mockTickets() as never,
        init: { tab: 'notifications' },
        close() {},
        login() {},
        logout() {},
        install() {},
        addHost() {},
        feedback() {},
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    ),
    'id="sec-notify-approval"',
  )

  const L = await layout(SELECTORS, {
    report: `<div class="app phone on-work"><main class="main"></main>${report}</div>`,
    diff: `<div class="app phone"><main class="main">${diff}</main></div>`,
    composer: `<div class="app phone"><main class="main">${composer}</main></div>`,
    composerKb: `<div class="app phone"><main class="main">${composer}</main></div>`,
    notifications,
  })
  for (const [k, x] of Object.entries(L)) expect([k, x.iw, x.sw]).toEqual([k, 390, 390])
  const b = (k: string, sel: string) => L[k]!.boxes[sel]!.filter((x) => x.display !== 'none')
  for (const [k, sel] of [
    ['report', '.kpis'],
    ['report', '.report-chart'],
    ['diff', '.diff-head'],
    ['composer', '.composer'],
    ['notifications', '#sec-push'],
    ['notifications', '#sec-notify-approval'],
  ] as const) {
    expect([k, sel, b(k, sel).length > 0]).toEqual([k, sel, true]) // there to measure
    for (const x of b(k, sel)) expect([k, sel, x.x >= 0 && x.x + x.w <= 390]).toEqual([k, sel, true])
  }
  // the composer: Send on the phone, and above the keyboard once it is up
  const send = b('composer', '.composer .send-btn')[0]!
  expect(send.x + send.w).toBeLessThanOrEqual(390)
  expect(b('composerKb', '.composer .send-btn')[0]!).toSatisfy((x) => x.y + x.h <= 380)
}, 30_000)

test('Feed, Automations, Factory and Work fit 390 px without horizontal overflow or broken headers', async () => {
  ;(width(390), asRemote(true))
  const mock = createMockClient()
  state.hosts = mock.hosts()
  const p1 = state.hosts[0]!.projects[0]!
  const s1 = state.hosts[0]!.sessions[0]!
  const feedPosts = [
    ...Array.from({ length: 5 }, (_, i) =>
      boardPost(`g${i}`, 1_700_000_000_000 + i * 60_000, {
        author: { kind: 'factory' },
        tags: [{ kind: 'chat', ref: s1.id }],
        note: 'gone',
      }),
    ),
    boardPost('p1', 1_700_000_600_000, {
      author: { kind: 'chat', id: s1.id, title: 'workstamp-app-sweep-very-long-title' },
      tags: [{ kind: 'human' }],
      text: 'The `SheetSigned` row and paragraph under the table are fixed.',
    }),
  ]
  const feedClient = {
    call: async (h: string, m: string, p: any) =>
      m === 'board.list' ? feedPosts.toReversed() : (mock.call as any)(h, m, p),
    on: mock.on,
  }
  const fh = await host(() =>
    BoardAll({
      client: feedClient as never,
      host: 'local',
      project: p1.id,
      close() {},
      go() {},
    }),
  )
  for (let i = 0; i < 40 && !html(fh.el()).includes('SheetSigned'); i++) await fh.settle()
  const feedHtml = html(fh.el())
  fh.done()

  const autoId = asAutomationId('a1')
  const autoRow = {
    a: {
      id: autoId,
      name: 'Dead code sweep',
      on: true,
      sources: [{ kind: 'schedule' as const, cron: '0 7 * * *', tz: 'UTC' }],
      places: [{ kind: 'repo' as const, origin: p1.approvedOrigin ?? 'org/repo' }],
      action: { kind: 'chat' as const, prompt: 'Find dead code and open a PR', agent: 'claude' as const },
      hosts: { kind: 'all' as const },
    },
    state: 'running' as const,
    hosts: ['local'],
    runs: [
      {
        host: 'local',
        id: 'r1',
        automation: autoId,
        at: Date.now() - 60_000,
        by: 'schedule',
        place: { kind: 'repo' as const, origin: p1.approvedOrigin ?? 'org/repo' },
        state: 'running' as const,
        look: 'running' as const,
        session: s1.id,
      },
    ],
  }
  const autoHtml = html(
    createElement(AutomationsPage, {
      client: mock as never,
      autos: { rows: [autoRow as never], err: '', live: true, machines: [], groups: null },
      id: autoId,
      setId() {},
      close() {},
      openChat() {},
      openLabs() {},
      confirm() {},
      login() {},
    }),
  )

  const fm = await mount({ tickets: mockTickets(), call: mock.call } as never)
  const factoryHtml = html(fm.v.el)
  fm.done()

  const wb = await board()
  const workHtml = html(wb.el())
  wb.done()

  const dev = PHONES['390x844']!
  const wrap = (inner: string) => ({
    ...dev,
    body: `<div class="app phone on-work"><main class="main"></main>${inner}</div>`,
  })
  const L = await layout(
    [
      '.feed-col > .topbar .feed-dup',
      '.feed-comp > .hrow:last-child > .grow',
      '.ff > .topbar h1',
      '.ff > .topbar > .icon-btn',
      '.ff > .topbar .tabs',
      '.ff > .topbar > .ff-acts',
      '.work > .topbar',
      '.work .col-h',
    ],
    {
      feed: wrap(feedHtml),
      auto: wrap(autoHtml),
      factory: wrap(factoryHtml),
      work: wrap(workHtml),
    },
  )
  for (const [k, f] of Object.entries(L)) {
    expect([k, f.iw, f.sw]).toEqual([k, 390, 390])
    if (k === 'feed' || k === 'auto') expect([k, f.wide]).toEqual([k, []])
    expect([k, unreachable(k, f, dev.safe!, false)]).toEqual([k, []])
  }
  // Feed: duplicate title and composer hint hidden on phone
  expect(L.feed!.boxes['.feed-col > .topbar .feed-dup']!.every((x) => x.display === 'none')).toBe(true)
  expect(L.feed!.boxes['.feed-comp > .hrow:last-child > .grow']!.every((x) => x.display === 'none')).toBe(true)
  // Factory: close button sits on row 1 beside the title; tabs and tools stay single-row
  const fTitle = L.factory!.boxes['.ff > .topbar h1']![0]!
  const fClose = L.factory!.boxes['.ff > .topbar > .icon-btn']!.at(-1)!
  expect(Math.abs(fClose.y - fTitle.y)).toBeLessThanOrEqual(16)
  expect(L.factory!.boxes['.ff > .topbar .tabs']![0]!.h).toBeLessThanOrEqual(52)
  expect(L.factory!.boxes['.ff > .topbar > .ff-acts']![0]!.h).toBeLessThanOrEqual(56)
  // Work: single-row topbar and redundant column header hidden
  expect(L.work!.boxes['.work > .topbar']![0]!.h).toBeLessThanOrEqual(56)
  expect(L.work!.boxes['.work .col-h']!.every((x) => x.display === 'none')).toBe(true)
}, 30_000)
