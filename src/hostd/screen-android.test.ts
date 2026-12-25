import { afterEach, expect, test } from 'bun:test'

import { asProjectId } from '../ids.ts'
import { SCREEN_FRAME } from '../protocol.ts'
import { createRefs, readDump } from './android-tree.ts'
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
      kinds: number[] = []
    const view = s.view(
      { codecs: ['h264'] },
      () => true,
      (kind) => void kinds.push(kind),
    )
    await until(() => kinds.includes(SCREEN_FRAME.key), 10_000, 'a picture')
    expect(kinds[0]).toBe(SCREEN_FRAME.state)
    for (const app of ['com.android.settings.intelligence', 'com.android.settings'])
      adb('shell', `am force-stop ${app}`)
    await s.start('com.android.settings')
    expect(await s.settled()).toMatchObject({ url: 'app://com.android.settings', device: true })
    const tree = await s.tree((x) => x),
      ref = /(e\d+) text "Search/.exec(tree)?.[1] ?? `none: ${tree}`
    await s.hand({ do: 'click', ref }, () => {})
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
