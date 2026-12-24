// hostd's RPC params of a workspace's screen (params-schema.ts PARAMS), and what its viewer sends on the stream.
import { z } from 'zod'

import { P, chars, int, nonNeg, workspaceId } from './params-base-schema.ts'
import type { Method } from './protocol.ts'
import { bool, isNum, isStr, oneOf, rule } from './settings-schema.ts'

const between = (lo: number, hi: number) =>
  rule<number>(`a number from ${lo} to ${hi}`, (v) => isNum(v) && v >= lo && v <= hi)
const MAX_SIDE = 2560
const side = int.refine((n) => n >= 200 && n <= MAX_SIDE, { error: `200 to ${MAX_SIDE}` }),
  size = { width: side, height: side, touch: bool },
  at = { x: between(0, MAX_SIDE), y: between(0, MAX_SIDE) },
  mods = int.refine((n) => n >= 0 && n <= 15, { error: '0 to 15' }).optional() // 1 Alt, 2 Ctrl, 4 Meta, 8 Shift
// As typed: a space or an Enter alone is text too.
const typing = (hi: number) => rule<string>(`1 to ${hi} characters`, (v) => isStr(v) && v.length > 0 && v.length <= hi)
// No file:, no chrome:, no javascript:.
const webUrl = rule<string>('an http or https address', (v) => {
  const u = isStr(v) && v.length <= 8192 ? URL.parse(v) : null
  return u?.protocol === 'http:' || u?.protocol === 'https:'
})

export const SCREEN_PARAMS = {
  'screen.attach': P({
    workspace: workspaceId,
    ...size,
    codecs: z.array(oneOf(['h264']), { error: 'a list' }),
    ahead: bool.optional(),
  }),
} satisfies Partial<Record<Method, z.ZodType>>

export const screenInput = z.discriminatedUnion(
  'do',
  [
    P({ do: z.literal('ack'), seq: nonNeg }), // this frame and all before it are taken
    P({ do: z.literal('again') }), // a frame got lost: a key frame of what is shown now
    P({ do: z.literal('open'), url: webUrl }),
    P({ do: z.literal('go'), to: oneOf(['back', 'forward', 'reload']) }),
    P({ do: z.literal('size'), ...size }),
    P({
      do: z.literal('pointer'), // a finger on a touch screen, else the mouse
      type: oneOf(['down', 'move', 'up', 'cancel']), // cancel: the finger scrolls from now on
      ...at,
      button: oneOf(['left', 'middle', 'right']).optional(),
      clicks: between(1, 3).optional(),
      mods,
    }),
    P({ do: z.literal('wheel'), ...at, dx: between(-10_000, 10_000), dy: between(-10_000, 10_000), mods }),
    // the viewer's own scroll (ScreenAhead), to y; end: it stops there, and a here frame answers n
    P({ do: z.literal('scroll'), y: between(0, 1e7), n: nonNeg, end: bool }),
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
export type ScreenInput = z.infer<typeof screenInput>
