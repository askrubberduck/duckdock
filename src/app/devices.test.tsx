import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import { TAILNET_DNS } from '../client/tailscale-links.ts'
import { t } from '../i18n/index.ts'
import type { Device } from '../serve/devices.ts'
import type { RemoteStatus } from '../serve/remote-cli.ts'
import { until } from '../test-hostd.ts'
import { DevicesPage, pairUrl, Qr } from './devices.tsx'
import { Pair, remoteBoot, stillPairs, TOKEN, type Who } from './pair.tsx'
import { qr } from './qr.ts'
import { ChipFold } from './settings-kit.tsx'
import { ListRow } from './ui/list.tsx'
import { Seg } from './ui/menu.tsx'

// As settings-form.test: the pages' hooks in OpenTUI's test renderer, their trees read without a DOM.
function all(n: ReactNode, out: ReactElement<any>[] = []): ReactElement<any>[] {
  if (Array.isArray(n)) n.forEach((x) => all(x, out))
  else if (isValidElement(n)) (out.push(n as ReactElement<any>), all((n as ReactElement<any>).props.children, out))
  return out
}
const text = (n: ReactNode): string =>
  typeof n === 'string' || typeof n === 'number'
    ? String(n)
    : Array.isArray(n)
      ? n.map(text).join('')
      : isValidElement(n)
        ? text((n.props as any).children)
        : ''
const store = new Map<string, string>()
;(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
}
const realFetch = globalThis.fetch
afterEach(() => ((globalThis.fetch = realFetch), store.clear()))

async function host(render: () => ReactNode) {
  let el: ReactNode,
    redraw = () => {}
  function Host() {
    const [, bump] = useState(0)
    redraw = () => bump((n) => n + 1)
    el = render()
    return <text>x</text>
  }
  const r = await testRender(<Host />, { width: 20, height: 2 })
  const settle = () =>
    act(async () => {
      await Bun.sleep(20)
      redraw()
      await r.renderOnce()
    })
  await settle()
  return {
    find: (f: (e: ReactElement<any>) => boolean) =>
      all(el)
        .flatMap((e) => [e, ...(e.props.head ? all(e.props.head) : [])])
        .filter(f),
    settle,
    done: () => r.renderer.destroy(),
  }
}
const by = (cls: string) => (e: ReactElement<any>) => e.props.className === cls
const button = (label: string) => (e: ReactElement<any>) =>
  e.type === 'button' && text(e.props.children).includes(label)

test('Settings › Remote access: a code for a way with its link, countdown and QR; the paired list; revoke asks first', async () => {
  const ORIGIN = 'https://mac.example.ts.net'
  let devs: Device[] = [
    {
      id: 'd1',
      name: 'iPhone 15',
      login: 'me@x',
      way: 'tailscale',
      created: 1,
      seen: Date.now() - 120_000,
      push: true,
      term: false,
    },
    { id: 'd2', name: 'iPad', login: 'me@x', way: 'tailscale', created: 2, seen: null, push: false, term: false },
  ]
  let expires = 5 * 60_000
  const st: RemoteStatus = {
    on: true,
    running: true,
    port: 7787,
    own: {},
    ways: [
      { way: 'tailscale', on: true, origin: ORIGIN },
      { way: 'rtc', on: true },
    ],
  }
  const LINK = 'https://app.duckdock.dev/#p=AYL0'
  const pairs: (string | undefined)[][] = [],
    switched: [string, boolean][] = [],
    revoked: string[] = [],
    terms: [string, boolean][] = []
  const api = {
    list: async () => devs,
    pair: async (name: string, way?: string) => (
      pairs.push([name, way]),
      way === 'rtc'
        ? { code: 'KX7PM3QD', expires: Date.now() + expires, login: '', link: LINK }
        : { code: 'KX7PM3QD', expires: Date.now() + expires, origin: ORIGIN, login: 'me@x' }
    ),
    revoke: async (id: string) => void (revoked.push(id), (devs = devs.filter((d) => d.id !== id))),
    term: async (id: string, on: boolean) =>
      void (terms.push([id, on]), (devs = devs.map((d) => (d.id === id ? { ...d, term: on } : d)))),
    status: async () => st,
    setOn: async () => st,
    addr: async () => st,
    way: async (way: string, on: boolean) => (
      switched.push([way, on]),
      { ...st, ways: st.ways!.map((w) => (w.way === way ? { ...w, on } : w)) }
    ),
  }
  const p = await host(() => DevicesPage({ api, open: () => {} }))
  const rows = () => p.find((e) => e.type === ListRow).map((e) => e.props.cells.slice(0, 3).join(' | '))
  expect(rows()).toEqual([
    `iPhone 15 | Tailscale | ${t('devices.seen', { ago: '2m' })} · ${t('devices.push')}`,
    `iPad | Tailscale | ${t('devices.never')}`,
  ])
  expect(p.find(by('mono pair-code'))).toEqual([]) // no code until asked

  await act(async () => p.find(button(t('devices.add')))[0]!.props.onClick())
  await p.settle()
  const how = () => p.find((e) => e.type === Seg && e.props.name === 'device-way')[0]!
  const shown = () => p.find((e) => e.type === Qr)[0]!.props.text
  expect([how().props.value, shown()]).toEqual(['rtc', LINK]) // the first way both screens show
  await act(async () => how().props.onChange('tailscale'))
  await p.settle()
  expect(pairs).toEqual([
    ['iPhone', 'rtc'],
    ['iPhone', 'tailscale'],
  ])
  expect(text(p.find(by('mono pair-code'))[0]!.props.children)).toBe('KX7P-M3QD')
  expect(text(p.find(by('muted')).map((e) => e.props.children))).toContain(ORIGIN)
  expect(text(p.find(by('badge warn'))[0]!.props.children)).toMatch(/^one device · expires in [45]:\d\d$/)
  const q = p.find((e) => e.type === Qr)[0]!
  expect(q.props.text).toBe(`${ORIGIN}/#pair=KX7PM3QD`)
  expect(qr(q.props.text)).toBeDefined()
  expect(pairUrl(ORIGIN, 'KX7PM3QD')).toBe(q.props.text)

  // A new code that is already past its time: expired, a new one offered.
  expires = -1
  await act(async () => p.find(button(t('devices.newCode')))[0]!.props.onClick())
  await p.settle()
  expect(text(p.find(by('badge err'))[0]!.props.children)).toBe(t('devices.expired'))
  // An expired code is not polled for: the list is asked no more.
  const lists = () => calls
  let calls = 0
  api.list = async () => (calls++, devs)
  await act(() => Bun.sleep(2200))
  expect(lists()).toBe(0)

  // The phone used a live one: the list (polled while a code waits) shows the device, and the code goes.
  expires = 5 * 60_000
  await act(async () => p.find(button(t('devices.newCode')))[0]!.props.onClick())
  await p.settle()
  devs = [
    ...devs,
    {
      id: 'd3',
      name: 'iPhone',
      login: 'me@x',
      way: 'tailscale',
      created: Date.now(),
      seen: null,
      push: false,
      term: false,
    },
  ]
  await act(() => until(() => lists() > 0, 5000))
  await p.settle()
  expect(rows().length).toBe(3)
  expect(p.find(by('mono pair-code'))).toEqual([])

  // Terminal on asks first: cancelled, it stays off; confirmed, it goes on. Off goes at once.
  const termSw = () =>
    all(p.find((e) => e.type === ListRow)[0]!.props.cells).find((e) => e.props.name === 'device-term-d1')!
  const termAsk = () => p.find((e) => typeof e.props.act === 'function' && e.props.label === t('devices.termOn'))[0]
  await act(async () => termSw().props.onChange({ target: { checked: true } }))
  await p.settle()
  await act(async () => termAsk()!.props.close())
  await p.settle()
  expect([terms, termSw().props.checked, termAsk()]).toEqual([[], false, undefined])
  await act(async () => termSw().props.onChange({ target: { checked: true } }))
  await p.settle()
  await act(async () => (termAsk()!.props.close(), termAsk()!.props.act()))
  await p.settle()
  expect([terms, termSw().props.checked]).toEqual([[['d1', true]], true])
  await act(async () => termSw().props.onChange({ target: { checked: false } }))
  await p.settle()
  expect([terms, termAsk()]).toEqual([
    [
      ['d1', true],
      ['d1', false],
    ],
    undefined,
  ])

  // Revoke: a confirm first, then the row is gone.
  const revoke = p.find((e) => e.type === ListRow)[0]!.props.action // the row's one action
  expect(revoke.props.children).toBe(t('devices.revoke'))
  await act(async () => revoke.props.onClick())
  await p.settle()
  const ask = p.find((e) => typeof e.props.act === 'function' && e.props.label === t('devices.revoke'))[0]!
  expect(ask.props.text).toBe(t('devices.revokeQ', { name: 'iPhone 15' }))
  expect(revoked).toEqual([])
  await act(async () => (ask.props.close(), ask.props.act()))
  await p.settle()
  expect(revoked).toEqual(['d1'])
  expect(rows().map((r) => r.split(' | ')[0])).toEqual(['iPad', 'iPhone'])

  // A way off: its devices stay in the list, and no code is made for it.
  await act(async () =>
    p.find((e) => e.props.name === 'remote-way-tailscale')[0]!.props.onChange({ target: { checked: false } }),
  )
  await p.settle()
  expect(switched).toEqual([['tailscale', false]])
  expect(text(p.find((e) => e.type === ListRow)[0]!.props.cells[2])).toBe(t('devices.way.off'))
  await act(async () => p.find(button(t('devices.add')))[0]!.props.onClick())
  await p.settle()
  expect([pairs.at(-1), how()]).toEqual([['iPhone', 'rtc'], undefined])
  p.done()
}, 10_000)

test('Settings › Remote access: off and not serving hold pairing back; a cause shows its act, an old panel its raw why', async () => {
  const ORIGIN = 'https://mac.example.ts.net'
  let st: RemoteStatus = { on: false, running: false, port: 7787, origin: ORIGIN, own: {} }
  const sets: boolean[] = []
  const api = {
    list: async () => [],
    pair: async () => ({ code: 'KX7PM3QD', expires: Date.now() + 60_000 }),
    revoke: async () => {},
    term: async () => {},
    status: async () => st,
    // A panel before 0.10.0: why alone, no cause.
    setOn: async (on: boolean) => (
      sets.push(on),
      (st = { ...st, on, running: on, why: on ? 'not running: see remote.log' : undefined })
    ),
    addr: async () => st,
    way: async () => st,
  }
  const opened: string[] = []
  const p = await host(() => DevicesPage({ api, open: (u) => void opened.push(u) }))
  const sw = () =>
    all(p.find((e) => e.props.id === 'access')[0]!.props.head).find((e) => e.props.name === 'remote-access')! // in its Sec's head
  const banner = () => p.find((e) => typeof e.props.e === 'string' && !!e.props.e).map((e) => e.props.e) // <Err e>
  const add = () => p.find(button(t('devices.add')))[0]!.props.disabled
  expect([sw().props.checked, add()]).toEqual([false, true])

  await act(async () => sw().props.onChange({ target: { checked: true } }))
  await p.settle()
  expect([sets, sw().props.checked, add()]).toEqual([[true], true, true]) // on, not serving: no pairing yet
  expect(banner()).toEqual([t('devices.access.why', { why: 'not running: see remote.log' })])
  expect(text(p.find(by('badge err'))[0]!.props.children)).toBe(t('devices.state.down'))
  // A cause: its text, and its act (here the command to copy) instead of the raw why.
  st = { ...st, why: 'tailscale serve does not proxy to port 7787', cause: { kind: 'serve', port: 7787 } }
  await until(async () => (await p.settle(), p.find(by('trunc')).length > 0), 5000)
  expect(text(p.find(by('trunc'))[0]!.props.children)).toBe('tailscale serve --bg 7787')
  expect(banner()).not.toContain(t('devices.access.why', { why: st.why! }))
  // A link opens through the app's opener (Tauri ignores target=_blank).
  st = { ...st, why: 'HTTPS certificates are not enabled', cause: { kind: 'https' } }
  await until(async () => (await p.settle(), p.find(button(t('devices.cause.httpsOn'))).length > 0), 5000)
  await act(async () => p.find(button(t('devices.cause.httpsOn')))[0]!.props.onClick())
  expect(opened).toEqual([TAILNET_DNS])
  // Asked again while it is not serving: once it does, the reason goes and pairing opens.
  st = { ...st, why: undefined, cause: undefined }
  await until(async () => (await p.settle(), banner().length === 0), 5000)
  expect(add()).toBe(false)
  expect(text(p.find(by('badge ok'))[0]!.props.children)).toBe(t('devices.state.onShort'))

  await act(async () => sw().props.onChange({ target: { checked: false } }))
  await p.settle()
  expect([sets, add()]).toEqual([[true, false], true])
  p.done()
}, 15_000)

test('Settings › Remote access: the own address: its field where the way is, a wrong one refused here; a doubt holds no pairing back', async () => {
  const OWN = 'https://duck.example.com'
  let st: RemoteStatus = {
    on: true,
    running: true,
    port: 7787,
    own: {},
    ways: [{ way: 'proxy', on: true, port: 7788, why: 'its address is not set', cause: { kind: 'address' } }],
  }
  const sent: object[] = []
  const api = {
    list: async () => [],
    pair: async () => ({
      code: 'KX7PM3QD',
      expires: Date.now() + 60_000,
      origin: OWN,
      login: '',
      link: `${OWN}/#pair=K`,
    }),
    revoke: async () => {},
    term: async () => {},
    status: async () => st,
    setOn: async () => st,
    addr: async (a: object) => (
      sent.push(a),
      (st = {
        ...st,
        own: { proxy: OWN },
        ways: [{ way: 'proxy', on: true, port: 7788, origin: OWN, doubt: { kind: 'other', text: 'HTTP 502' } }],
      })
    ),
    way: async () => st,
  }
  const p = await host(() => DevicesPage({ api, open: () => {} }))
  const shown = (cls: string) => text(p.find(by(cls)).map((e) => e.props.children))
  const save = async (v: string) => {
    await act(async () => p.find((e) => e.props.name === 'remote-proxy')[0]!.props.save(v))
    await p.settle()
  }
  const errs = () => p.find((e) => typeof e.props.e === 'string' && !!e.props.e).map((e) => e.props.e)
  const add = () => p.find(button(t('devices.add')))[0]!
  const row = () => p.find((e) => e.props.id === 'way-proxy')[0]!.props.tag.props.children
  expect([row(), errs(), add().props.disabled]).toEqual([t('devices.way.noAddress'), [], true])
  expect(p.find(by('badge err'))).toEqual([]) // nor does the page's head call it a failure
  expect(shown('mono')).toContain('http://127.0.0.1:7788')
  await save('http://duck.example.com/panel')
  expect([sent, errs()]).toEqual([[], [t('devices.proxy.bad')]])
  await save(OWN)
  expect([sent, errs(), row()]).toEqual([[{ proxy: OWN }], [], t('devices.way.doubt')])
  expect(shown('muted mono')).toContain('HTTP 502')
  await act(async () => add().props.onClick())
  await p.settle()
  expect(p.find((e) => e.type === Qr)[0]!.props.text).toBe(`${OWN}/#pair=K`)
  expect(shown('muted')).toContain(t('devices.stepOwn', { origin: OWN }))
  p.done()
})

const WHO: Who = { node: 'mac', login: 'me@x', owner: true, paired: false }
const title = (p: Awaited<ReturnType<typeof host>>) => text(p.find((e) => e.type === 'h1')[0]?.props.children)

test("the phone's pairing screen: code entry, a refused code, paired; revoked and a foreign login", async () => {
  const sent: string[] = []
  let answer = new Response('forbidden', { status: 403 }),
    opened = 0
  const post = async (code: string) => (sent.push(code), answer)
  const p = await host(() => Pair({ who: WHO, init: 'code', post, open: () => void opened++ }))
  const input = () => p.find((e) => e.props.name === 'pair-code')[0]!
  const pairBtn = () => p.find(button(t('pair.pair')))[0]!
  expect(title(p)).toBe(t('pair.title'))
  expect(text(p.find(by('card flush'))[0]!.props.children)).toBe(`${t('pair.mac')}mac${t('pair.login')}me@x ✓`)
  await act(async () => input().props.onChange({ target: { value: 'kx7p-m0q' } })) // loose typing; 0 is not in the alphabet
  await p.settle()
  expect([input().props.value, pairBtn().props.disabled]).toEqual(['KX7PMQ', true])
  await act(async () => input().props.onChange({ target: { value: 'KX7PM3QD' } }))
  await p.settle()
  expect(pairBtn().props.disabled).toBe(false)
  expect(p.find(by('cur')).length).toBe(0) // all eight typed: no cell waits
  await act(async () => pairBtn().props.onClick())
  await p.settle()
  expect([sent, title(p)]).toEqual([['KX7PM3QD'], t('pair.errTitle')]) // wrong, expired or used: one answer
  expect(store.get(TOKEN)).toBeUndefined()
  await act(async () => p.find(button(t('pair.again')))[0]!.props.onClick())
  await p.settle()
  expect([title(p), input().props.value]).toEqual([t('pair.title'), ''])

  // serve --remote down (tailscale serve answers 502), or no network: the Mac is away, not a bad code.
  for (const away of [
    async () => new Response('bad gateway', { status: 502 }),
    async () => {
      throw new TypeError('Load failed')
    },
  ]) {
    const o = await host(() => Pair({ who: WHO, init: 'code', post: away, open: () => void opened++ }))
    await act(async () =>
      o.find((e) => e.props.name === 'pair-code')[0]!.props.onChange({ target: { value: 'KX7PM3QD' } }),
    )
    await o.settle()
    await act(async () => o.find(button(t('pair.pair')))[0]!.props.onClick())
    await o.settle()
    expect(title(o)).toBe(t('pair.offTitle'))
    await act(async () => o.find(button(t('pair.retry')))[0]!.props.onClick())
    o.done()
  }
  expect(opened).toBe(2)
  opened = 0

  answer = Response.json({ device: 'd1', token: 'f'.repeat(64), name: 'iPhone' })
  await act(async () => input().props.onChange({ target: { value: 'ABCDEFGH' } }))
  await p.settle()
  await act(async () => pairBtn().props.onClick())
  await p.settle()
  expect(title(p)).toBe(t('pair.okTitle'))
  expect(store.get(TOKEN)).toBe('f'.repeat(64))
  expect(text(p.find(by('card flush'))[0]!.props.children)).toContain(`${t('pair.device')}iPhone`)
  await act(async () => p.find(button(t('pair.open')))[0]!.props.onClick())
  expect(opened).toBe(1)
  p.done()

  const r = await host(() => Pair({ who: WHO, init: 'revoked' }))
  expect(title(r)).toBe(t('pair.revTitle'))
  await act(async () => r.find(button(t('pair.pairAgain')))[0]!.props.onClick())
  await r.settle()
  expect(title(r)).toBe(t('pair.title'))
  r.done()
  const f = await host(() => Pair({ who: null, init: 'foreign' }))
  expect([title(f), f.find((e) => e.type === 'button').length]).toEqual([t('pair.tailTitle'), 0]) // nothing to press: the login decides
  f.done()
})

test('remoteBoot: a token that pairs starts the app; one that no longer does, no login, a code from the QR', async () => {
  const replaced: string[] = []
  ;(globalThis as any).location = { hash: '', pathname: '/', search: '' }
  ;(globalThis as any).history = { replaceState: (_: unknown, __: string, url: string) => void replaced.push(url) }
  let who: Who | null | '502' | 'down' = WHO
  const asked: (string | undefined)[] = []
  globalThis.fetch = (async (_: string, init?: RequestInit) => {
    asked.push((init?.headers as Record<string, string>)?.Authorization)
    if (who === 'down') throw new TypeError('Load failed')
    return who === '502'
      ? new Response('bad gateway', { status: 502 })
      : who
        ? Response.json(who)
        : new Response('forbidden', { status: 403 })
  }) as typeof fetch
  const boot = async (revoked = false) => {
    let shown: ReactElement<any> | undefined, started: string | undefined
    await remoteBoot(
      (el) => void (shown = el as ReactElement<any>),
      (tok) => void (started = tok),
      revoked,
    )
    return { init: shown?.props.init, code: shown?.props.code, started }
  }
  expect(await boot()).toEqual({ init: 'code', code: undefined, started: undefined }) // no token
  store.set(TOKEN, 'tok')
  who = { ...WHO, paired: true }
  expect(await boot()).toEqual({ init: undefined, code: undefined, started: 'tok' })
  expect(asked.at(-1)).toBe('Bearer tok')
  who = WHO // revoked while away
  expect(await boot()).toEqual({ init: 'revoked', code: undefined, started: undefined })
  expect(store.has(TOKEN)).toBe(false)
  store.set(TOKEN, 'tok')
  who = { ...WHO, paired: true }
  expect((await boot(true)).init).toBe('revoked') // its socket was closed by a revoke: the token goes, whatever the server said a moment ago
  expect(store.has(TOKEN)).toBe(false)
  who = null // no tailnet login came with the page: a guest, a tagged node
  expect((await boot()).init).toBe('foreign')
  who = { ...WHO, owner: false }
  expect((await boot()).init).toBe('foreign')
  // The Mac away (serve --remote down: 502; no network): offline, never "foreign"; a token goes on to the app, which says offline.
  for (const away of ['502', 'down'] as const) {
    who = away
    expect((await boot()).init).toBe('offline')
    store.set(TOKEN, 'tok')
    expect((await boot()).started).toBe('tok')
    store.delete(TOKEN)
  }
  // ws.ts's question after a failed connect: only a server that says no stops it.
  who = { ...WHO, paired: true }
  expect(await stillPairs('tok')).toBe(true)
  who = WHO
  expect(await stillPairs('tok')).toBe(false)
  who = null
  expect(await stillPairs('tok')).toBe(false)
  who = '502'
  expect(await stillPairs('tok')).toBe(true)
  who = 'down'
  expect(await stillPairs('tok')).toBe(true)
  who = WHO
  ;(globalThis as any).location.hash = '#pair=KX7PM3QD'
  expect(await boot()).toEqual({ init: 'code', code: 'KX7PM3QD', started: undefined })
  expect(replaced).toEqual(['/']) // the code leaves the address bar
})

test('Settings › Remote access › Runs on: a host that lacks something lists it and stays; a move answers the status there', async () => {
  const ORIGIN = 'https://mac.example.ts.net'
  let st: RemoteStatus = { on: true, running: true, port: 7787, origin: ORIGIN, own: {}, at: 'local' }
  const moves: string[] = []
  const api = {
    list: async () => [],
    pair: async () => ({ code: 'KX7PM3QD', expires: Date.now() + 60_000 }),
    revoke: async () => {},
    term: async () => {},
    status: async () => st,
    setOn: async () => st,
    way: async () => st,
    addr: async () => st,
    move: async (to: string, log?: (s: string) => void) => {
      moves.push(to)
      log?.(`checking ${to}`)
      if (to === 'bare') return { missing: ['HTTPS certificates are not enabled in the tailnet'] }
      return { missing: [], status: (st = { ...st, origin: 'https://box.example.ts.net', at: to }) }
    },
  }
  const p = await host(() => DevicesPage({ api, hosts: ['box', 'bare'], open: () => {} }))
  const pick = () => p.find((e) => e.type === Seg && e.props.name === 'remote-where')[0]!
  expect(pick().props.value).toBe('local')
  expect(pick().props.options.map((o: { label: string }) => o.label)).toEqual([t('devices.where.mac'), 'box', 'bare'])
  await act(async () => pick().props.onChange('bare'))
  await p.settle()
  expect(p.find((e) => e.type === 'li').map((e) => text(e.props.children))).toEqual([
    'HTTPS certificates are not enabled in the tailnet',
  ])
  expect(p.find((e) => text(e.props.children) === t('devices.where.missing', { host: 'bare' })).length).toBe(1)
  expect(pick().props.value).toBe('local') // nothing moved
  // The failure opened Advanced once; its chevron closes it, and it stays closed while the failure still shows.
  const fold = () => p.find((e) => e.type === ChipFold)[0]!.props.fold
  expect(fold()[0]).toBe(true)
  await act(async () => fold()[1](false))
  await p.settle()
  await p.settle()
  expect(fold()[0]).toBe(false)

  await act(async () => pick().props.onChange('box'))
  await p.settle()
  expect(moves).toEqual(['bare', 'box'])
  expect(pick().props.value).toBe('box')
  expect(p.find((e) => e.type === 'li')).toEqual([])
  expect(text(p.find(by('badge ok'))[0]!.props.children)).toBe(t('devices.state.onShort'))
  expect(p.find((e) => text(e.props.children).startsWith(t('devices.runsOn', { host: 'box' }))).length).toBeGreaterThan(
    0,
  )
  expect(p.find((e) => e.type === ChipFold)[0]!.props.chips).toContain('box.example.ts.net')
  p.done()
}, 10_000)
