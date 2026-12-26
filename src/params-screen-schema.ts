// hostd's RPC params of a workspace's screen (params-schema.ts PARAMS), and what its viewer sends on the stream.
import { z } from 'zod'

import { P, chars, int, nonNeg, projectId, token, workspaceId } from './params-base-schema.ts'
import { type Method, SCREEN_PINS_MAX, SCREEN_SIZES, type ScreenSizeName } from './protocol.ts'
import { bool, isNum, isStr, oneOf, rule, typed } from './settings-schema.ts'

const between = (lo: number, hi: number) =>
  rule<number>(`a number from ${lo} to ${hi}`, (v) => isNum(v) && v >= lo && v <= hi)
const MAX_SIDE = 2560
const side = int.refine((n) => n >= 200 && n <= MAX_SIDE, { error: `200 to ${MAX_SIDE}` }),
  size = { width: side, height: side, touch: bool },
  at = { x: between(0, MAX_SIDE), y: between(0, MAX_SIDE) },
  // an element of the viewer's content: the document's own word (ScreenDom.doc), as each document counts anew; rrweb's id
  inDoc = { doc: rule<string>('a document', (v) => isStr(v) && /^\w{1,12}$/.test(v)), id: nonNeg },
  mods = int.refine((n) => n >= 0 && n <= 15, { error: '0 to 15' }).optional() // 1 Alt, 2 Ctrl, 4 Meta, 8 Shift
// As typed: a space or an Enter alone is text too.
const typing = (hi: number) => rule<string>(`1 to ${hi} characters`, (v) => isStr(v) && v.length > 0 && v.length <= hi)
// No file:, no chrome:, no javascript:.
const isWebUrl = (v: string) => {
  const u = v.length <= 8192 ? URL.parse(v) : null
  return u?.protocol === 'http:' || u?.protocol === 'https:'
}
const webUrl = rule<string>('an http or https address', (v) => isStr(v) && isWebUrl(v))

// A field that an agent sees keeps its type in the tool's schema.
const num = (lo: number, hi: number) =>
  typed(
    (e) => z.number(e),
    `a number from ${lo} to ${hi}`,
    (v) => v >= lo && v <= hi,
  )
const among = <const T extends readonly string[]>(xs: T) => z.enum(xs, { error: `one of ${xs.join(', ')}` })
const ref = typed(
  (e) => z.string(e),
  "an element's ref from screen_look, like e12",
  (v) => /^@?e\d+$/.test(v),
).transform((v) => v.replace('@', ''))
// home and apps (the list of open ones): a device's
const PAGE_GO = ['back', 'forward', 'reload'] as const
const DEVICE_GO = ['back', 'home', 'apps'] as const
const GO = ['back', 'forward', 'reload', 'home', 'apps'] as const
// on the device that the human opened in the workspace: hostd asks the human before it, in every permission mode
const device = bool.optional()
const description = chars(1, 200).describe('What you do and why, in a few words. The human reads it.')

// An element of a page, by all that tells it apart (hostd/screen-pins.ts). only: the keys that no other element had when
// it was picked. kin: how many of its kind stand beside each step of css. part: the marked part of it.
const PIN_KEYS = ['testid', 'id', 'name', 'text'] as const
const key = chars(1, 200).optional(),
  far = between(-1e6, 1e6)
export const screenPin = P({
  tag: chars(1, 60),
  testid: key,
  id: key,
  role: chars(1, 40).optional(),
  name: key,
  text: key,
  css: chars(1, 4000),
  kin: chars(1, 1000),
  only: z.array(oneOf(PIN_KEYS), { error: 'a list' }).max(PIN_KEYS.length),
  part: P({ x: far, y: far, width: far, height: far }).optional(),
})
export type ScreenPin = z.infer<typeof screenPin>

// `go` of the MCP tools: a page's, a device's (mcp.ts).
export const pageGo = among(PAGE_GO).describe('In place of url').optional()
export const deviceGo = among(DEVICE_GO).describe('In place of url and app').optional()

export const SCREEN_PARAMS = {
  'screen.attach': P({
    workspace: workspaceId,
    ...size,
    codecs: z.array(oneOf(['h264']), { error: 'a list' }),
    ahead: bool.optional(),
    // it draws the page's content (SCREEN_FRAME.dom); the host's font families that it has already
    dom: z.array(chars(1, 200), { error: 'a list' }).max(1000).optional(),
    device: chars(1, 200).optional(),
  }),
  'screen.clear': P({ project: projectId }),
  'screen.devices': P({}),
  'screen.profiles': P({}),
  'screen.look': P({
    ...token,
    ref: ref.describe('Read only what is under this element').optional(),
    shot: bool.describe('false: the elements alone, without the picture').optional(),
  }),
  'screen.logs': P({ ...token, errors: bool.describe('true: errors and failed requests alone').optional() }),
  'screen.open': P({
    ...token,
    description,
    url: typed(
      (e) => z.string(e),
      'an http or https address',
      (v) => isWebUrl(v),
    )
      .describe('The address; localhost is this host. Unset: the page stays')
      .optional(),
    app: typed(
      (e) => z.string(e),
      'a package name or a bundle id',
      (v) => /^\w[\w-]*(\.[\w-]+)+$/.test(v),
    )
      .describe('In place of url: the package or the bundle id of the app to start, like com.example.app')
      .optional(),
    device,
    go: among(GO).describe('In place of url').optional(),
    size: among(Object.keys(SCREEN_SIZES) as ScreenSizeName[])
      .describe('The screen: computer 1280×800, tablet 820×1180, phone 390×844. Unset: as it is')
      .optional(),
  }),
  'screen.act': P({
    ...token,
    description,
    device,
    do: among(['click', 'type', 'key', 'scroll']),
    ref: ref.describe('The element').optional(),
    x: num(0, MAX_SIDE).describe("click, scroll: a place in screen_look's picture, for what has no ref").optional(),
    y: num(0, MAX_SIDE).optional(),
    text: typed(
      (e) => z.string(e),
      'up to 20000 characters',
      (v) => v.length <= 20_000,
    )
      .describe('type: with ref it replaces what the field has; for a list, the label of the option')
      .optional(),
    key: chars(1, 40).describe('key: Enter, Escape, Tab, ArrowDown, a, Control+a').optional(),
    dy: num(-10_000, 10_000)
      .describe('scroll: pixels down, negative up. Unset with a ref: only until it shows')
      .optional(),
  }),
} satisfies Partial<Record<Method, z.ZodType>>

export const screenInput = z.discriminatedUnion(
  'do',
  [
    P({ do: z.literal('ack'), seq: nonNeg }), // this frame and all before it are taken
    P({ do: z.literal('again') }), // a frame got lost: a key frame of what is shown now
    P({ do: z.literal('take') }), // the human takes the screen from the agent; any act of theirs does too
    // what is at this place, or in this area: a ScreenSpot with this n answers
    P({
      do: z.literal('at'),
      n: nonNeg,
      ...at,
      width: between(0, MAX_SIDE).optional(),
      height: between(0, MAX_SIDE).optional(),
    }),
    // the elements to follow from now on: ScreenPins answer
    P({
      do: z.literal('pins'),
      list: z.array(P({ id: chars(1, 64), pin: screenPin }), { error: 'a list' }).max(SCREEN_PINS_MAX),
    }),
    P({ do: z.literal('dom'), on: bool }), // the page's content, or pictures: for one that said dom as it came
    P({ do: z.literal('copy'), n: nonNeg }), // what is selected: a copied frame answers
    P({ do: z.literal('logs'), on: bool }), // the page's log: ScreenLogs with lines answer
    P({ do: z.literal('open'), url: webUrl }),
    P({ do: z.literal('go'), to: oneOf(GO) }),
    P({ do: z.literal('size'), ...size }),
    P({
      do: z.literal('pointer'), // a finger on a touch screen, else the mouse
      type: oneOf(['down', 'move', 'up', 'cancel']), // cancel: the finger scrolls from now on
      ...at,
      button: oneOf(['left', 'middle', 'right']).optional(),
      clicks: between(1, 3).optional(),
      // what stands there in the viewer's content, and the place in it: the host's page may have moved
      el: P({ ...inDoc, x: between(0, 1), y: between(0, 1) }).optional(),
      mods,
    }),
    P({
      do: z.literal('wheel'),
      ...at,
      dx: between(-10_000, 10_000),
      dy: between(-10_000, 10_000),
      mods,
      // where the viewer's drawing scrolled by it, at once; the host's page goes there too, and ScreenDom.scrolled answers n
      to: P({ ...inDoc, x: between(-1e7, 1e7), y: between(0, 1e7), n: nonNeg }).optional(),
    }),
    // the viewer's own scroll (ScreenAhead), to y; end: it stops there, and a here frame answers n. el: in its drawing,
    // and ScreenDom.scrolled answers each
    P({ do: z.literal('scroll'), y: between(0, 1e7), n: nonNeg, end: bool, el: P(inDoc).optional() }),
    // a KeyboardEvent's; text: what it types
    P({
      do: z.literal('key'),
      type: oneOf(['down', 'up']),
      key: typing(50),
      code: chars(0, 50),
      keyCode: nonNeg,
      text: typing(10).optional(),
      mods,
    }),
    P({ do: z.literal('text'), text: typing(20_000) }), // a phone's keyboard, a paste
  ],
  { error: 'a screen input' },
)
export type ScreenDo = Omit<z.infer<(typeof SCREEN_PARAMS)['screen.act']>, 'token' | 'description' | 'device'>
export type ScreenAt = Extract<z.infer<typeof screenInput>, { do: 'at' }>
export type ScreenInput = z.infer<typeof screenInput>
