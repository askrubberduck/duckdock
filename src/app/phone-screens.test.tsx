// More phone screens at 390×844 (DD-64), apart from phone-layout.test so neither file is the slow one: the usage report,
// the diff view, a new chat's composer as a paired device gets it, Settings › Notifications. Nothing scrolls sideways.
import { afterAll, expect, test } from 'bun:test'

import { createElement } from 'react'

import { createMockClient, mockTickets } from '../client/mock.ts'
import { state } from '../client/store.ts'
import { setLang } from '../i18n/index.ts'
import { asWorkspaceId } from '../ids.ts'
import { useChanges } from './changes.tsx'
import { Composer } from './composer.tsx'
import ChangesView from './diff.tsx'
import { host, html, layout, noDock, width } from './phone-harness.tsx'
import { Report } from './report.tsx'
import { pushLang } from './settings-app.tsx'
import { Settings } from './settings.tsx'
import { asRemote } from './tauri.ts'

afterAll(() => (asRemote(false), width(1280)))
const SELECTORS = [
  '.report',
  '.report-tiles',
  '.report-chart',
  '.all-changes',
  '.diff-head',
  '.diff-body',
  '.composer',
  '.composer .chip-text',
  '.composer button.primary',
  '.settings-main',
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
  const report = await until(await host(() => Report({ client: mock as never, close() {} })), 'class="report-tiles"')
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
    'class="row diff-head',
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
      chips: createElement('span', { className: 'dim small hint' }, 'a hint'),
      model: undefined,
    }),
  )
  expect(composer).not.toContain('chip on') // the plan badge
  expect(composer).not.toContain('model-')
  const push = { key: async () => ({ key: '' }), subscribe: async () => ({}), unsubscribe: async () => ({}) }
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
        reconnect() {},
        openFile() {},
        fileItems: () => [],
      }),
    ),
    'id="sec-notify-approval"',
  )

  const L = await layout(SELECTORS, {
    report: `<div class="app phone on-work"><main class="main"></main>${report}</div>`,
    diff: `<div class="app phone pane-main"><main class="main">${diff}</main></div>`,
    composer: `<div class="app phone pane-main"><main class="main">${composer}</main></div>`,
    composerKb: `<div class="app phone pane-main"><main class="main">${composer}</main></div>`,
    notifications,
  })
  for (const [k, x] of Object.entries(L)) expect([k, x.iw, x.sw]).toEqual([k, 390, 390])
  const b = (k: string, sel: string) => L[k]!.boxes[sel]!.filter((x) => x.display !== 'none')
  for (const [k, sel] of [
    ['report', '.report-tiles'],
    ['report', '.report-chart'],
    ['diff', '.diff-head'],
    ['composer', '.composer'],
    ['notifications', '#sec-push'],
    ['notifications', '#sec-notify-approval'],
  ] as const) {
    expect([k, sel, b(k, sel).length > 0]).toEqual([k, sel, true]) // there to measure
    for (const x of b(k, sel)) expect([k, sel, x.x >= 0 && x.x + x.w <= 390]).toEqual([k, sel, true])
  }
  // the composer: its text nearly full width, Send on the phone; the keyboard up, both above it
  const [ta, send] = [b('composer', '.composer .chip-text')[0]!, b('composer', '.composer button.primary')[0]!]
  expect(ta.w).toBeGreaterThan(300)
  expect(send.x + send.w).toBeLessThanOrEqual(390)
  expect(b('composerKb', '.composer button.primary')[0]!).toSatisfy((x) => x.y + x.h <= 380)
  expect(b('notifications', '.settings-main')[0]!.w).toBe(390)
}, 30_000)

// The push phrase is the subscription's: a language picked again tells serve the same endpoint in the new one.
test("pushLang: re-subscribes in the app's current language; none without a subscription", async () => {
  const got: { endpoint: string; lang: string }[] = []
  const api = {
    subscribe: async (s: { endpoint: string; p256dh: string; auth: string; lang: string }) => void got.push(s),
  }
  const sub = {
    toJSON: () => ({
      endpoint: 'https://web.push.apple.com/x',
      keys: { p256dh: 'p'.repeat(20), auth: 'a'.repeat(20) },
    }),
  }
  const reg = (s: unknown) => Promise.resolve({ pushManager: { getSubscription: async () => s } } as never)
  try {
    setLang('ru')
    await pushLang(api, reg(sub))
    setLang('en')
    await pushLang(api, reg(sub))
    await pushLang(api, reg(null))
    await pushLang(api, Promise.resolve(undefined))
  } finally {
    setLang('en')
  }
  expect(got.map((s) => [s.endpoint, s.lang])).toEqual([
    ['https://web.push.apple.com/x', 'ru'],
    ['https://web.push.apple.com/x', 'en'],
  ])
})
