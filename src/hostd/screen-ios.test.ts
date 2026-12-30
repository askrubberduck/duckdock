import { afterEach, expect, test } from 'bun:test'

import { SCREEN_FRAME } from '../protocol.ts'
import { asProjectId } from '../protocol/ids.ts'
import { createRefs } from './device-tree.ts'
import { cleanup, temp, until } from './hostd-harness.ts'
import { readSimNodes } from './ios-tree.ts'
import { createIosScreens } from './screen-ios.ts'
import type { SimNode } from './sim-helper.ts'

afterEach(cleanup)

// As the addon gives it: iOS 26's Settings, cut to what is read.
const node = (type: string, AXLabel: string | null, y: number, more: Partial<SimNode> = {}): SimNode =>
  ({ type, AXLabel, AXUniqueId: null, AXValue: null, enabled: true, frame: { x: 0, y, width: 402, height: 50 }, children: [], ...more }) // prettier-ignore

test('an agent reads a simulator by refs: no password, a field by its text, and of two alike none passes for the other', async () => {
  const alarm = (name: string, y: number) => [node('StaticText', name, y), node('Button', 'Delete', y)]
  let rows = [
    node('SecureTextField', 'Password', 100, { AXValue: '••••••••' }),
    node('TextField', 'Address', 160, { AXValue: 'pond.example' }),
    node('Switch', 'Wi-Fi', 220, { AXValue: '1' }),
    ...alarm('9:00', 280),
    ...alarm('10:00', 340),
  ]
  const refs = createRefs(async () => readSimNodes([node('Application', 'Pond', 0, { children: rows })], 'com.pond'))
  expect(await refs.tree((x) => x)).toBe(
    [
      'e1 app "Pond"',
      '  e2 textbox "Password" password',
      '  e3 textbox "pond.example"',
      '  e4 switch "Wi-Fi" checked',
      '  e5 text "9:00"',
      '  e6 button "Delete"',
      '  e7 text "10:00"',
      '  e8 button "Delete"',
    ].join('\n'),
  )
  rows = [node('TextField', 'Address', 160, { AXValue: 'other' }), ...alarm('10:00', 280), ...alarm('11:00', 340)]
  expect((await refs.find('e3')).role).toBe('textbox') // it was typed into: the same field
  // the list scrolled by a row: the button of 10:00 stands where that of 9:00 was
  for (const x of ['e6', 'e8']) expect(await refs.find(x).catch((e: unknown) => e)).toMatchObject({ kind: 'stale' })
})

const udid = process.env.IOS
if (!udid) console.warn('screen-ios.test: skipped on a simulator; name its udid in IOS')
test.skipIf(!udid)(
  'a simulator that runs: its picture, an app, acts by ref, a comment, and it still runs at the end',
  async () => {
    const port = createIosScreens(await temp()),
      size = { width: 1, height: 1, touch: true }
    expect((await port.list()).map((d) => d.id)).toContain(`ios:${udid}`)
    const s = await port.open(asProjectId('p'), size, '', `ios:${udid}`),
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
    Bun.spawnSync(['xcrun', 'simctl', 'terminate', udid!, 'com.apple.Preferences'])
    await s.start('com.apple.Preferences')
    await until(async () => (await s.settled()).url === 'app://com.apple.Preferences', 20_000, 'the app')
    const ref = async (what: RegExp) => {
      let hit = ''
      await until(async () => (hit = what.exec(await s.tree((x) => x))?.[1] ?? ''), 30_000, String(what))
      return hit
    }
    const general = await ref(/(e\d+) button "General"/)
    // a comment on it: its pin stands there, goes with the screen, and moves with a scroll
    const { height } = await s.settled()
    view.at({ do: 'at', n: 1, x: 100, y: height * 0.45 })
    await until(() => last(SCREEN_FRAME.at).found, 20_000, 'the element')
    const { pin, rect } = last(SCREEN_FRAME.at).found
    view.pins([{ id: 't', pin }])
    await until(() => last(SCREEN_FRAME.pins).t?.width, 20_000, 'its pin')
    await s.hand({ do: 'scroll', dy: 100 }, () => {})
    await until(() => last(SCREEN_FRAME.pins).t?.width, 20_000, 'its pin again')
    const moved = rect.y - last(SCREEN_FRAME.pins).t.y
    expect(moved).toBeGreaterThan(50) // the large title folds first
    expect(moved).toBeLessThan(120)
    await s.hand({ do: 'click', ref: general }, () => {})
    await ref(/(e\d+) button "About"/)
    s.act({ do: 'go', to: 'back' })
    await s.hand({ do: 'scroll', dy: -300 }, () => {})
    await ref(/(e\d+) button "General"/)
    await s.open('https://example.com/')
    await Bun.sleep(4000) // Safari changes its bar till the page is there
    const field = await ref(/(e\d+) textbox/)
    await s.hand({ do: 'type', ref: field, text: 'утка quack' }, () => {})
    await ref(/(e\d+) textbox "утка quack"/)
    for (const to of ['apps', 'home'] as const) {
      s.act({ do: 'go', to })
      await Bun.sleep(1500)
    }
    await ref(/(e\d+) button "Calendar[^"]*"/) // the list of open apps has none
    view.end()
    s.close()
    await s.closed
    expect((await port.list()).map((d) => d.id)).toContain(`ios:${udid}`)
  },
  180_000,
)
