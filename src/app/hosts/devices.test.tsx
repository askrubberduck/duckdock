import { afterEach, expect, test } from 'bun:test'

import { testRender } from '@opentui/react/test-utils'
import { act, isValidElement, useState, type ReactElement, type ReactNode } from 'react'

import { t } from '../../i18n/index.ts'
import type { RemoteStatus } from '../../serve/remote/cli.ts'
import type { Device } from '../../serve/remote/devices.ts'
import { until } from '../../test-hostd.ts'
import { qr } from '../qr.ts'
import { ChipFold } from '../settings/kit.tsx'
import { ListRow } from '../ui/list.tsx'
import { Seg } from '../ui/menu.tsx'
import { DevicesPage, Qr } from './devices.tsx'
import { Pair, remoteBoot, stillPairs, TOKEN, type Who } from './pair.tsx'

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
        .flatMap((e) => [e, ...[e.props.head, e.props.mark].flatMap((x) => (x ? all(x) : []))])
        .filter(f),
    settle,
    done: () => r.renderer.destroy(),
  }
}
const by = (cls: string) => (e: ReactElement<any>) => e.props.className === cls
const button = (label: string) => (e: ReactElement<any>) =>
  e.type === 'button' && text(e.props.children).includes(label)

const ORIGIN = 'https://duck.example.com'
const RTC = 'https://app.duckdock.dev'
const own = { anywhere: false }
const base: RemoteStatus = { on: true, running: true, port: 7787, own, ways: [{ way: 'rtc', on: true }] }
const apiOf = (over: Partial<Parameters<typeof DevicesPage>[0]['api']>) => ({
  list: async (): Promise<Device[]> => [],
  pair: async () => ({ code: 'KX7PM3QD', expires: Date.now() + 60_000 }),
  rename: async () => {},
  revoke: async () => {},
  term: async () => {},
  screen: async () => {},
  status: async () => base,
  setOn: async () => base,
  addr: async () => base,
  move: async () => ({ missing: [] }),
  ...over,
})
type Page = Awaited<ReturnType<typeof host>>
const named = (p: Page, name: string) => p.find((e) => e.props.name === name)[0]
const asks = (p: Page, label: string) => p.find((e) => typeof e.props.act === 'function' && e.props.label === label)[0]
const badge = (p: Page) => text(p.find(by('badge err')).map((e) => e.props.children))
const troubles = (p: Page) =>
  p.find((e) => Array.isArray(e.props.of)).flatMap((e) => e.props.of.map((x: any) => x.text))

test('Settings › Remote access: a code in a card, its link, countdown and QR; a paired device renamed, its terminal and revoke asked first', async () => {
  const dev = (id: string, name: string, over: Partial<Device> = {}): Device => ({
    id,
    name,
    way: 'proxy',
    created: 1,
    seen: null,
    push: false,
    term: false,
    screen: false,
    ...over,
  })
  let devs = [dev('d1', 'iPhone', { seen: Date.now() - 120_000 }), dev('d2', 'iPad')]
  let expires = 5 * 60_000,
    lists = 0
  let st: RemoteStatus = {
    ...base,
    own: { ...own, proxy: ORIGIN },
    ways: [
      { way: 'proxy', on: true, origin: ORIGIN },
      { way: 'rtc', on: true, origin: RTC },
    ],
  }
  const did: unknown[][] = []
  const api = apiOf({
    list: async () => (lists++, devs),
    pair: async (way) => (
      did.push(['pair', way]),
      { code: 'KX7PM3QD', expires: Date.now() + expires, origin: ORIGIN, link: `${ORIGIN}/#${way}` }
    ),
    rename: async (id, name) => void (devs = devs.map((d) => (d.id === id ? { ...d, name } : d))),
    revoke: async (id) => void (did.push(['revoke', id]), (devs = devs.filter((d) => d.id !== id))),
    term: async (id, term) => (
      did.push(['term', term]),
      void (devs = devs.map((d) => (d.id === id ? { ...d, term } : d)))
    ),
    status: async () => st,
    addr: async (a) => (did.push(['addr', a]), (st = { ...st, own, ways: base.ways })),
  })
  const p = await host(() => DevicesPage({ api }))
  const rows = () => p.find((e) => e.type === ListRow).map((e) => e.props.cells.map(text).join(' | '))
  const click = async (label: string) => {
    await act(async () => p.find(button(label))[0]!.props.onClick())
    await p.settle()
  }
  const inRow = (name: string) =>
    all(p.find((e) => e.type === ListRow)[0]!.props.body).find((e) => (e.props.name ?? e.props['aria-label']) === name)!
  const shown = () => p.find((e) => e.type === Qr)[0]?.props.text
  expect(rows()).toEqual([`iPhone | ${t('devices.seen', { ago: '2m' })} | `, `iPad | ${t('devices.never')} | `])
  expect(shown()).toBeUndefined() // no code until asked

  await click(t('devices.add'))
  expect(shown()).toBe(`${ORIGIN}/#proxy`) // the domain first
  expect(qr(shown())).toBeDefined()
  expect(
    p.find((e) => e.props.role === 'img' && e.props['aria-label'] === `${t('devices.code')} KX7P-M3QD`),
  ).toHaveLength(1)
  expect(p.find(button(t('devices.add')))).toEqual([]) // its card takes the button's place
  // Closed, the code lives on: Add shows the same one.
  await act(async () => p.find((e) => e.props.icon === 'x')[0]!.props.onClick())
  await p.settle()
  expect(shown()).toBeUndefined()
  await click(t('devices.add'))
  await click(t('devices.viaDirect'))
  expect([did.splice(0), shown()]).toEqual([
    [
      ['pair', 'proxy'],
      ['pair', 'rtc'],
    ],
    `${ORIGIN}/#rtc`,
  ])

  // Past its time: no QR, and the list is asked no more.
  expires = -1
  await act(async () => p.find((e) => e.props.icon === 'x')[0]!.props.onClick())
  await p.settle()
  await click(t('devices.add'))
  expect([shown(), text(p.find(by('muted')).map((e) => e.props.children))]).toEqual([undefined, t('devices.expired')])
  lists = 0
  await act(() => Bun.sleep(2200))
  expect(lists).toBe(0)

  // The phone used a live one: the list (polled while a code waits) shows the device, and the card goes.
  expires = 5 * 60_000
  await click(t('devices.newCode'))
  devs = [...devs, dev('d3', 'Mac', { created: Date.now() })]
  await act(() => until(() => lists > 0, 5000))
  await p.settle()
  expect([rows().length, shown(), p.find(button(t('devices.add'))).length]).toEqual([3, undefined, 1])

  did.length = 0
  await act(async () => inRow('device-name-d1').props.save('Work phone'))
  await p.settle()
  expect(rows()[0]).toStartWith('Work phone | ')
  // Terminal on asks first; off goes at once.
  const term = async (checked: boolean) => {
    await act(async () => inRow('device-term-d1').props.onChange({ target: { checked } }))
    await p.settle()
  }
  await term(true)
  expect([did, inRow('device-term-d1').props.checked]).toEqual([[], false])
  await act(async () => (asks(p, t('devices.termOn'))!.props.close(), asks(p, t('devices.termOn'))!.props.act()))
  await p.settle()
  expect([did.splice(0), inRow('device-term-d1').props.checked]).toEqual([[['term', true]], true])
  await term(false)
  expect([did.splice(0), asks(p, t('devices.termOn'))]).toEqual([[['term', false]], undefined])

  await act(async () => inRow(`${t('devices.revoke')}: Work phone`).props.onClick())
  await p.settle()
  const ask = asks(p, t('devices.revoke'))!
  expect([did, text(ask.props.text)]).toEqual([
    [],
    t('devices.revokeQ', { name: 'Work phone' }) + t('devices.revokeNote'),
  ])
  await act(async () => (ask.props.close(), ask.props.act()))
  await p.settle()
  expect(did.splice(0)).toEqual([['revoke', 'd1']])

  // The domain cleared: its devices stay in the list, said to be shut out, and a code goes directly.
  await act(async () => named(p, 'remote-proxy')!.props.save(''))
  await p.settle()
  expect(rows()).toEqual([`iPad | ${t('devices.off.proxy')} | `, `Mac | ${t('devices.off.proxy')} | `])
  await click(t('devices.add'))
  expect(did).toEqual([
    ['addr', { proxy: null }],
    ['pair', 'rtc'],
  ])
  p.done()
}, 10_000)

test('Settings › Remote access: off and not serving hold pairing back; a cause shows its act, an old panel its raw why', async () => {
  let st: RemoteStatus = { ...base, on: false, running: false }
  const sets: boolean[] = []
  const api = apiOf({
    status: async () => st,
    setOn: async (on: boolean) => (
      sets.push(on),
      (st = {
        ...st,
        on,
        running: on,
        ...(on && { why: 'not running', cause: { kind: 'stopped' as const, log: '/x/remote.log' } }),
      })
    ),
  })
  const p = await host(() => DevicesPage({ api }))
  const banner = () => p.find((e) => typeof e.props.e === 'string' && !!e.props.e).map((e) => e.props.e) // <Err e>
  const add = () => p.find((e) => e.props.id === 'paired').map((e) => all(e.props.head).at(-1)!.props.disabled)[0]
  const turn = async (checked: boolean) => {
    await act(async () => named(p, 'remote-access')!.props.onChange({ target: { checked } }))
    await p.settle()
  }
  // Off and no devices: the switch and what it is for, nothing else.
  expect([named(p, 'remote-access')!.props.checked, add(), named(p, 'remote-port')]).toEqual([
    false,
    undefined,
    undefined,
  ])
  expect(text(p.find(by('muted')).map((e) => e.props.children))).toBe(t('devices.off'))

  await turn(true)
  expect([sets, add(), badge(p)]).toEqual([[true], true, t('devices.state.down')]) // on, not serving: no pairing yet
  // A cause: its text, and its act (here the log's path to copy) instead of the raw why.
  expect(p.find((e) => e.props.path === '/x/remote.log').length).toBeGreaterThan(0)
  expect(banner()).toEqual([t('devices.cause.stopped')])
  // Asked again while it is not serving: once it does, the reason goes and pairing opens.
  st = { ...st, why: undefined, cause: undefined }
  await until(async () => (await p.settle(), banner().length === 0), 5000)
  expect([add(), badge(p)]).toEqual([false, ''])
  await turn(false)
  expect([sets, add()]).toEqual([[true, false], undefined])
  p.done()
}, 15_000)

test('Settings › Remote access › Connection: the same rows with a domain and without; what is wrong opens it once; a doubt holds no pairing back', async () => {
  let st: RemoteStatus = {
    ...base,
    ways: [{ way: 'rtc', on: true, why: 'taken', cause: { kind: 'udp', port: 7787 } }],
  }
  const sent: object[] = []
  const api = apiOf({
    status: async () => st,
    addr: async (a) => (
      sent.push(a),
      (st = {
        ...st,
        own: { proxy: ORIGIN, anywhere: true },
        ways: [
          { way: 'proxy', on: true, origin: ORIGIN, doubt: { kind: 'other', text: 'HTTP 502' } },
          { way: 'rtc', on: a.direct !== false, relay: { kind: 'silent' } },
        ],
      })
    ),
  })
  const p = await host(() => DevicesPage({ api }))
  const fold = () => p.find((e) => e.type === ChipFold)[0]!.props.fold
  const save = async (name: string, v: string) => {
    await act(async () => named(p, name)!.props.save(v))
    await p.settle()
  }
  const fields = () =>
    ['remote-port', 'remote-proxy', 'remote-direct', 'remote-host'].map((n) => !!named(p, n)!.props.disabled)
  // The port is taken: said under it, the fold open, nothing serves. Direct is the only way: it can't go off.
  await p.settle()
  expect([troubles(p), fold()[0], badge(p)]).toEqual([
    [t('devices.cause.port', { port: 7787 })],
    true,
    t('devices.state.down'),
  ])
  expect(fields()).toEqual([false, false, true, false])
  // Its chevron closes it, and it stays closed while the trouble is there.
  await act(async () => fold()[1](false))
  await p.settle()
  await p.settle()
  expect(fold()[0]).toBe(false)

  for (const [name, bad, why] of [
    ['remote-port', '80', t('devices.port.bad')],
    ['remote-port', 'x', t('devices.port.bad')],
    ['remote-proxy', 'duck.example.com/panel', t('devices.proxy.bad')],
    ['remote-proxy', 'http://duck.example.com', t('devices.proxy.bad')],
  ] as const) {
    await save(name, bad)
    expect([bad, sent, named(p, name)!.props.s.err]).toEqual([bad, [], why])
  }
  await save('remote-proxy', 'duck.example.com') // typed as a domain, kept as its origin
  expect([sent, named(p, 'remote-proxy')!.props.value]).toEqual([[{ proxy: ORIGIN }], 'duck.example.com'])
  expect(troubles(p)).toEqual([
    t('devices.anywhere.silent'),
    t('devices.doubt.other', { host: 'duck.example.com', text: 'HTTP 502' }),
  ])
  const anywhere = () => (({ checked, disabled }) => [checked, disabled])(named(p, 'remote-anywhere')!.props)
  expect(anywhere()).toEqual([true, false])
  expect([fields(), badge(p)]).toEqual([[false, false, false, false], ''])
  expect(p.find(button(t('devices.add')))[0]!.props.disabled).toBe(false)
  await act(async () => named(p, 'remote-direct')!.props.onChange({ target: { checked: false } }))
  await p.settle()
  expect([sent.at(-1), fields()]).toEqual([{ direct: false }, [false, false, false, true]]) // the external IP is direct's
  expect(anywhere()).toEqual([false, true]) // so is access from anywhere
  p.done()
})

const WHO: Who = { node: 'mac', paired: false }
const title = (p: Awaited<ReturnType<typeof host>>) => text(p.find((e) => e.type === 'h1')[0]?.props.children)

test("the phone's pairing screen: code entry, a refused code, paired; revoked", async () => {
  const sent: string[] = []
  let answer = new Response('forbidden', { status: 403 }),
    opened = 0
  const post = async (code: string) => (sent.push(code), answer)
  const p = await host(() => Pair({ who: WHO, init: 'code', post, open: () => void opened++ }))
  const input = () => p.find((e) => e.props.name === 'pair-code')[0]!
  const pairBtn = () => p.find(button(t('pair.pair')))[0]!
  expect(title(p)).toBe(t('pair.title'))
  expect(text(p.find(by('card flush'))[0]!.props.children)).toBe(`${t('pair.mac')}mac`)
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

  // serve --remote down (the proxy answers 502), or no network: the Mac is away, not a bad code.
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
})

test('remoteBoot: a token that pairs starts the app; one that no longer does, a code from the QR', async () => {
  const replaced: string[] = []
  ;(globalThis as any).location = { hash: '', pathname: '/', search: '' }
  ;(globalThis as any).history = { replaceState: (_: unknown, __: string, url: string) => void replaced.push(url) }
  let who: Who | '502' | 'down' = WHO
  const asked: (string | undefined)[] = []
  globalThis.fetch = (async (_: string, init?: RequestInit) => {
    asked.push((init?.headers as Record<string, string>)?.Authorization)
    if (who === 'down') throw new TypeError('Load failed')
    return who === '502' ? new Response('bad gateway', { status: 502 }) : Response.json(who)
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
  // The Mac away (serve --remote down: 502; no network): offline; a token goes on to the app, which says offline.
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
  who = '502'
  expect(await stillPairs('tok')).toBe(true)
  who = 'down'
  expect(await stillPairs('tok')).toBe(true)
  who = WHO
  ;(globalThis as any).location.hash = '#pair=KX7PM3QD'
  expect(await boot()).toEqual({ init: 'code', code: 'KX7PM3QD', started: undefined })
  expect(replaced).toEqual(['/']) // the code leaves the address bar
})

test('Settings › Remote access › Runs on: a move asks first; a host that lacks something lists it and stays', async () => {
  let st: RemoteStatus = { ...base, at: 'local' }
  const moves: string[] = []
  const api = apiOf({
    status: async () => st,
    move: async (to, log) => {
      moves.push(to)
      log?.(`checking ${to}`)
      if (to === 'bare') return { missing: ['lingering is off'] }
      return { missing: [], status: (st = { ...st, at: to }) }
    },
  })
  const p = await host(() => DevicesPage({ api, hosts: ['box', 'bare'] }))
  const pick = () => p.find((e) => e.type === Seg && e.props.name === 'remote-where')[0]!
  const sleeps = () => p.find((e) => e.props.id === 'where')[0]!.props.desc
  expect([pick().props.value, sleeps()]).toEqual(['local', t('devices.where.sleeps')])
  expect(pick().props.options.map((o: { label: string }) => o.label)).toEqual([t('devices.where.mac'), 'box', 'bare'])
  const go = async (to: string) => {
    await act(async () => pick().props.onChange(to))
    await p.settle()
    const ask = asks(p, t('devices.where.move'))!,
      before = moves.length
    expect(text(ask.props.text)).toStartWith(t('devices.where.q', { host: to }))
    await act(async () => (ask.props.close(), ask.props.act()))
    await p.settle()
    expect(moves.slice(before)).toEqual([to])
  }
  await act(async () => pick().props.onChange('box'))
  await p.settle()
  await act(async () => asks(p, t('devices.where.move'))!.props.close())
  await p.settle()
  expect(moves).toEqual([]) // cancelled: nothing moved
  await go('bare')
  expect(p.find((e) => e.type === 'li').map((e) => text(e.props.children))).toEqual(['lingering is off'])
  expect(p.find((e) => text(e.props.children) === t('devices.where.missing', { host: 'bare' })).length).toBe(1)
  expect(pick().props.value).toBe('local') // nothing moved
  await go('box')
  expect([pick().props.value, sleeps(), p.find((e) => e.type === 'li')]).toEqual(['box', undefined, []])
  p.done()
}, 10_000)
