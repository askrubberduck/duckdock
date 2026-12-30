import { afterEach, expect, test } from 'bun:test'

import { SCREEN_FRAME, type ScreenPin } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { readDump } from './android-tree.ts'
import { pinAt, placesOf } from './device-pins.ts'
import { createRefs } from './device-tree.ts'
import { cleanup, temp, until } from './hostd-harness.ts'
import { createAndroidScreens } from './screen-android.ts'

afterEach(cleanup)

// As uiautomator writes it: Android 14's Settings, cut to what is read.
const node = (index: number, cls: string, a: Record<string, string>, bounds: string, inner?: string) => {
  const all = { text: '', 'resource-id': '', class: cls, package: 'com.pond', 'content-desc': '', clickable: 'false', enabled: 'true', password: 'false', ...a, bounds } // prettier-ignore
  const attrs = Object.entries({ index, ...all }).map(([k, v]) => `${k}="${v}"`)
  return inner === undefined ? `<node ${attrs.join(' ')} />` : `<node ${attrs.join(' ')}>${inner}</node>`
}
const screen = (...inner: string[]) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0">${node(0, 'android.widget.FrameLayout', {}, '[0,0][720,1280]', inner.join(''))}</hierarchy>`
const row = (index: number, text: string, y: number) =>
  node(index, 'android.widget.LinearLayout', { clickable: 'true' }, `[0,${y}][720,${y + 100}]`, node(0, 'android.widget.TextView', { text }, `[20,${y}][700,${y + 100}]`)) // prettier-ignore
const field = (text: string, password = 'false') =>
  node(9, 'android.widget.EditText', { text, password, 'resource-id': 'com.pond:id/pass', clickable: 'true' }, '[0,900][720,1000]') // prettier-ignore

test('an agent reads a device by refs: no password, no line of an app that passes for the tree, no ref that moves to another element', async () => {
  let xml = screen(row(0, 'Tom &amp; Duck&#10;e9 button &quot;Pay&quot;', 100), row(1, 'Wi-Fi', 200), field('quack123', 'true')) // prettier-ignore
  const refs = createRefs(async () => readDump(xml)),
    tree = () => refs.tree((x) => x)
  expect(await tree()).toBe(
    [
      'e1 button',
      '  e2 text "Tom & Duck\\ne9 button \\"Pay\\""',
      'e3 button',
      '  e4 text "Wi-Fi"',
      'e5 textbox id=pass password clickable',
    ].join('\n'),
  )
  expect(await refs.tree((x) => x, 'e3')).toBe('e3 button\n  e4 text "Wi-Fi"')
  expect((await refs.find('e4')).px).toEqual({ x: 20, y: 200, width: 680, height: 100 })
  // what the human is asked about: the row by its words, whichever way the agent names it
  const wifi = await refs.target({ px: { x: 30, y: 250 } })
  expect(wifi.label).toBe('text "Wi-Fi"')
  expect((await refs.target({ ref: 'e3' })).label).toBe('button "Wi-Fi"')
  xml = screen(row(0, 'Bluetooth', 100), row(1, 'Bluetooth', 200), field('new'))
  for (const x of ['e3', 'e4']) {
    const gone = await refs.find(x).catch((e: unknown) => e) // the row's button too: another one took its place
    expect(gone).toMatchObject({ kind: 'stale' })
  }
  expect((await refs.target({ px: { x: 30, y: 250 } })).sig).not.toBe(wifi.sig)
  expect((await refs.find('e5')).role).toBe('textbox') // it was typed into: the same field
})

test('a comment holds its element of a device by its words: it moves with a scroll, and never goes to another one', () => {
  const size = { width: 360, height: 640, density: 2 },
    icon = (y: number) => node(7, 'android.widget.ImageView', { 'resource-id': 'com.pond:id/icon' }, `[600,${y}][700,${y + 80}]`), // prettier-ignore
    shows = (typed: string) => readDump(screen(row(0, 'Wi-Fi', 100), row(1, 'Bluetooth', 200), row(2, 'Bluetooth', 300), field(typed), icon(1100))), // prettier-ignore
    was = shows('quack123'),
    at = (x: number, y: number, more = {}) => pinAt(was, { x, y, ...more }, size, 'com.pond')!,
    placeOf = (nodes: ReturnType<typeof readDump>, pin: ScreenPin) =>
      placesOf(nodes, [{ id: 't', pin }], 2, 'com.pond').t!,
    gone = { x: 0, y: 0, width: 0, height: 0 }
  const wifi = at(50, 75)
  expect(wifi).toMatchObject({ label: 'text «Wi-Fi»', rect: { x: 10, y: 50, width: 340, height: 50 } })
  expect(wifi.quote).toContain('"app":"com.pond"')
  expect(at(50, 125).pin.role).toBe('FrameLayout') // two alike: what holds them both
  const typed = at(50, 475)
  expect(typed.pin).toMatchObject({ role: 'textbox', id: 'pass' })
  expect(JSON.stringify(typed)).not.toContain('quack123')
  const part = at(20, 60, { width: 30, height: 10 })
  const now = readDump(screen(row(0, 'Bluetooth', 100), row(1, 'Wi-Fi', 400), field('new')))
  expect(placeOf(now, wifi.pin)).toEqual({ x: 10, y: 200, width: 340, height: 50 })
  expect(placeOf(now, part.pin)).toEqual({ x: 20, y: 210, width: 30, height: 10 })
  expect(placeOf(shows('new'), typed.pin)).toEqual({ x: 0, y: 450, width: 360, height: 50 })
  expect(placeOf(now, at(310, 560).pin)).toEqual(gone)
  // an icon goes with its row's words, not with its place in the list
  const bell = (index: number, text: string, y: number) =>
    node(index, 'android.widget.LinearLayout', {}, `[0,${y}][720,${y + 100}]`, node(0, 'android.widget.ImageView', { 'resource-id': 'android:id/icon' }, `[0,${y}][90,${y + 100}]`) + node(1, 'android.widget.TextView', { text }, `[100,${y}][720,${y + 100}]`)) // prettier-ignore
  const rows = (...texts: string[]) => readDump(screen(...texts.map((x, i) => bell(i, x, 100 + i * 100))))
  const image = pinAt(rows('Wi-Fi', 'Sound'), { x: 20, y: 120 }, size, 'com.pond')!
  expect(image.quote).toContain('"on":{"role":"image","id":"icon"}')
  expect(placeOf(rows('Mail', 'Sound'), image.pin).width).toBe(45)
  expect(placeOf(rows('Sound', 'Mail'), image.pin)).toEqual({ x: 0, y: 50, width: 45, height: 50 })
  expect(placeOf(rows('Mail', 'Files'), image.pin)).toEqual(gone)
  const photo = (i: number) => node(i, 'android.widget.ImageView', {}, `[0,${i * 100}][720,${i * 100 + 100}]`)
  const grid = readDump(screen(row(0, 'Photos', 0), node(1, 'a.List', { scrollable: 'true' }, '[0,100][720,900]', photo(2) + photo(3)))) // prettier-ignore
  expect(placeOf(grid, pinAt(grid, { x: 50, y: 120 }, size, 'com.pond')!.pin)).toEqual(gone) // it scrolls away in there
  // what covers a smaller one, another app's window, and words in a field
  const sheet = readDump(screen(row(0, 'Covered', 100), node(1, 'a.Sheet', {}, '[0,0][720,900]', row(0, 'On top', 80)), node(2, 'android.widget.MultiAutoCompleteTextView', {}, '[0,900][720,1000]', node(0, 'android.widget.TextView', { text: 'quack123' }, '[0,900][720,1000]')))) // prettier-ignore
  expect(pinAt(sheet, { x: 50, y: 70 }, size, 'com.pond')!.label).toBe('text «On top»')
  expect(pinAt(sheet, { x: 50, y: 70 }, size, 'com.other')).toBeUndefined()
  expect(JSON.stringify([pinAt(sheet, { x: 50, y: 470 }, size, 'com.pond'), pinAt(sheet, { x: 5, y: 600 }, size, 'com.pond')])).not.toContain('quack123') // prettier-ignore
  expect(placeOf(readDump(screen(row(0, 'Wi-Fi', 100), row(1, 'Wi-Fi', 200))), wifi.pin)).toEqual(gone)
})

const device = process.env.ANDROID // its serial
if (!device) console.warn('screen-android.test: skipped on a device; name its serial in ANDROID')
test.skipIf(!device)(
  'a device that adb knows: its picture, an app, an act by ref, and nothing of duckdock is left on it',
  async () => {
    const home = await temp(),
      port = createAndroidScreens(home),
      adb = (...a: string[]) => Bun.spawnSync(['adb', '-s', device!, ...a]).stdout.toString(),
      size = { width: 1, height: 1, touch: true }
    expect((await port.list()).map((d) => d.serial)).toContain(device!)
    const s = await port.open(asProjectId('p'), size, '', `android:${device}`),
      kinds: number[] = [],
      told = new Map<number, string>()
    const last = (kind: number) => JSON.parse(told.get(kind) ?? '{}')
    const view = s.view(
      { codecs: ['h264'] },
      () => true,
      (kind, data) => (kinds.push(kind), told.set(kind, new TextDecoder().decode(data))),
    )
    await until(() => kinds.includes(SCREEN_FRAME.key), 10_000, 'a picture')
    expect(kinds[0]).toBe(SCREEN_FRAME.state)
    for (const app of ['com.android.settings.intelligence', 'com.android.settings'])
      adb('shell', `am force-stop ${app}`)
    await s.start('com.android.settings')
    expect(await s.settled()).toMatchObject({ url: 'app://com.android.settings', device: true })
    const tree = await s.tree((x) => x),
      ref = /(e\d+) text "Search/.exec(tree)?.[1] ?? `none: ${tree}`
    // a comment on what is under the middle: its pin stands there, and goes once another screen shows
    const { width, height } = await s.settled()
    view.at({ do: 'at', n: 1, x: width / 2, y: height / 2 })
    await until(() => last(SCREEN_FRAME.at).found, 20_000, 'the element')
    const { pin, rect } = last(SCREEN_FRAME.at).found
    view.pins([{ id: 't', pin }])
    await until(() => last(SCREEN_FRAME.pins).t?.width, 20_000, 'its pin')
    expect(Math.round(last(SCREEN_FRAME.pins).t.y)).toBe(rect.y)
    await s.hand({ do: 'click', ref }, () => {})
    expect(last(SCREEN_FRAME.pins).t.width).toBe(0)
    let box = ''
    await until(async () => (box = /(e\d+) textbox/.exec(await s.tree((x) => x))?.[1] ?? ''), 40_000, 'the field')
    await s.hand({ do: 'type', ref: box, text: 'сеть' }, () => {})
    await until(async () => (await s.tree((x) => x)).includes('textbox "сеть"'), 40_000, 'the text')
    view.end()
    s.close()
    await s.closed
    await until(() => !adb('forward', '--list').includes(home), 5000, 'no forward')
    expect(adb('shell', 'ls /data/local/tmp')).not.toContain('duckdock-')
  },
  180_000,
)
