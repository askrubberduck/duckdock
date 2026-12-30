// A workspace's screen: a page in the host's own Chrome, or a device connected to the host, shown to each viewer as a
// stream (rpc/screen.ts screen.attach).
// Zod- and node-free: the app bundles it.
import type { ScreenPin } from '../schema/params/params.ts'
import type { HostSettings } from '../schema/settings.ts'

// The Chromium-family browsers, by id, in the order of the search for one (client/hosts/browser.ts).
export const BROWSER_NAMES = {
  chrome: 'Google Chrome',
  chromium: 'Chromium',
  edge: 'Microsoft Edge',
  brave: 'Brave Browser',
} as const
export type BrowserId = keyof typeof BROWSER_NAMES
export const BROWSER_IDS = Object.keys(BROWSER_NAMES) as BrowserId[]
// What a chat's agent may do on the screen. off: it still answers the comments on a page.
export const SCREEN_AGENTS = ['act', 'look', 'off'] as const
export type ScreenAgents = (typeof SCREEN_AGENTS)[number]
// HostSettings.screen with its defaults. idle: minutes with no viewer before it closes; browser: none, the first found.
export const screenSettings = (s: HostSettings['screen']) => ({ agents: 'act' as ScreenAgents, idle: 10, ...s })

// The page's log: the lines kept, and one line's characters. A longer line is cut, and what reads it drops its last word:
// half a secret would pass redaction.
export const SCREEN_LOGS_MAX = 300
export const SCREEN_LOG_MAX = 1500
// A comment's quote (artifact.comment), and the label at the top of one on the page.
export const QUOTE_MAX = 2000
export const SCREEN_LABEL_MAX = 60

// What a frame carries. state: a ScreenState as JSON. key, delta: H.264 at one pixel a CSS pixel (annex B), a delta only
// after the frame before it. still: a JPEG at SCREEN_SCALE pixels a CSS pixel, sent once the picture rests; it stands until the next
// key, delta or jpeg. jpeg: a whole picture at one pixel a CSS pixel, for a viewer without H.264. ahead: a ScreenAhead as
// JSON, or null: none now. tile: one of its tiles. here: a scroll input's n as JSON; the pictures after it show that place.
// agent: a ScreenAgent as JSON while an agent acts on the page, or null: the human has it. at: a ScreenSpot as JSON, an
// at input's answer. pins: a ScreenPins as JSON, of the last pins input, again as they move. logs: a
// ScreenLogs as JSON. dom: a ScreenDom as JSON, deflated (raw): the page's content, that the viewer draws by itself; while
// it stands, pictures show its islands alone. null: it stands no more, till a full snapshot. copied: a ScreenCopied as
// JSON, a copy input's answer. res: a file of that content, or a font, packed as a tile is (screenTile), its
// name a ScreenRes.
export const SCREEN_FRAME = {
  state: 0,
  key: 1,
  delta: 2,
  still: 3,
  jpeg: 4,
  ahead: 5,
  tile: 6,
  here: 7,
  agent: 8,
  at: 9,
  pins: 10,
  logs: 11,
  dom: 12,
  res: 13,
  copied: 14,
} as const
// The page's own device pixel ratio, whatever its viewer's.
export const SCREEN_SCALE = 2
export type ScreenFrameKind = (typeof SCREEN_FRAME)[keyof typeof SCREEN_FRAME]

export interface ScreenState {
  url: string
  title: string
  loading: boolean
  back: boolean // there is a page to go back to
  forward: boolean
  width: number // CSS pixels: what an input's x and y count in
  height: number
  touch: boolean
  field: '' | 'text' | 'secret' // what the page types into now; secret: a password. '': nothing known
  device?: true // no page: url is app://<package>, and there is no forward, reload or size
  codec: string // what a VideoDecoder is configured with for the key and delta frames
}

// A device whose screen the host can show (screen.devices): an Android emulator or phone that adb knows, or an iOS simulator that runs.
export interface ScreenDevice {
  id: string // for screen.attach
  name: string // its model
  serial: string // adb's, or a simulator's system: it tells two of one model apart
}

export interface ScreenAgent {
  at?: { x: number; y: number } // of the picture: where it acts now
}
// The devices that a page is shown as, in CSS pixels.
export const SCREEN_SIZES = {
  computer: { width: 1280, height: 800, touch: false },
  tablet: { width: 820, height: 1180, touch: true },
  phone: { width: 390, height: 844, touch: true },
}
export type ScreenSizeName = keyof typeof SCREEN_SIZES
// What an agent's call says of the page it leaves.
export interface ScreenPage extends Pick<
  ScreenState,
  'url' | 'title' | 'loading' | 'width' | 'height' | 'touch' | 'device'
> {}
// A line of the page's console or network, oldest first. failed: a request with an error or a status from 400. page: the
// address the tab went to.
export interface ScreenLog {
  kind: 'error' | 'warning' | 'log' | 'failed' | 'request' | 'page'
  text: string
}

// What the page logged, as a viewer hears it. errors: since the page came (error and failed). lines: once the viewer
// asked for them (the input logs), those since the last frame; all: the whole list, in place of what it has.
export interface ScreenLogs {
  errors: number
  lines?: ScreenLog[]
  all?: true
}

export type ScreenRect = { x: number; y: number; width: number; height: number } // CSS pixels
// What the human would comment on at a place (the input at), n its input's; found: none there.
export interface ScreenSpot {
  n: number
  found?: {
    pin: ScreenPin
    rect: ScreenRect // of the picture
    label: string // button «Buy»
    tip: string // the label, its size, its component
    quote: string // for artifact.comment: the label, then a line of the page's data for the agent
  }
}
// Where each pinned element stands in the picture, by its thread's id; null: the page has it no more. No width: not
// shown now.
export const SCREEN_PINS_MAX = 50 // that a viewer follows at once
export type ScreenPins = Record<string, ScreenRect | null>
// What a viewer needs to scroll the page by itself, before the host's pictures: the content some screens around as
// tiles, each a WebP at one pixel a CSS pixel. A tile frame's data: its name's length (a byte), its name, the WebP. The
// viewer keeps the tiles that the newest ahead names, and the host sends those it lacks.
export const SCREEN_TILE = 512 // a tile's height
export interface ScreenAhead {
  y: number // where the page stands, of max
  max: number
  view: ScreenRect // of the picture: what scrolls
  pins: ScreenRect[] // of the picture: what stays in place over it
  holes: ScreenRect[] // of the content: what takes a finger for itself (a map, a list with a scroll of its own)
  first: number // the first tile's number from the content's top
  tiles: string[] // their names, one below another
}
export function screenTile(name: string, data: Uint8Array) {
  const n = new TextEncoder().encode(name),
    b = new Uint8Array(1 + n.length + data.length)
  b[0] = n.length
  b.set(n, 1)
  b.set(data, 1 + n.length)
  return b
}
export const readScreenTile = (b: Uint8Array) => ({
  name: new TextDecoder().decode(b.subarray(1, 1 + b[0]!)),
  data: b.slice(1 + b[0]!),
})

// The page's content since the last dom frame, in order. events: rrweb's. A full snapshot begins the content anew.
export interface ScreenDom {
  events?: unknown[]
  rest?: ScreenRest // after them: the page rests
  base?: { text: string; control: string; mono: string } // with a full snapshot: the host's fonts for what names none
  doc?: string // with a full snapshot: whose ids they are; a press says it back
  // after scrolls of the viewer's own, by the n of each: where the element stands now. kept: the page took the wheel for itself
  scrolled?: { n: number; id: number; x: number; y: number; kept?: boolean }[]
  focus?: number // the element that has it now, by rrweb's id; 0: none
}
export interface ScreenCopied {
  n: number
  text: string
}
// How the page stands at rest: the viewer's drawing must agree, else it asks for pictures.
export interface ScreenRest {
  boxes: [id: number, x: number, y: number, width: number, height: number][] // of the picture, by rrweb's ids
  scrolls: [id: number, x: number, y: number][] // all that is not at its start, and the page itself
  islands: ScreenRect[] // of the picture: what the content does not say (a canvas, a video, an embedded frame)
}
// A file by its token, which stands in the content in place of its address; css: a sheet that the page's scripts cannot
// read. font: a face of the host's own fonts, deflated; left: more faces of it to come.
export type ScreenRes =
  | { token: string; type?: string; css?: true }
  | { font: string; weight: string; style: 'normal' | 'italic'; left: number }

export interface ScreenFrame {
  kind: ScreenFrameKind
  seq: number // 1, 2, 3… of this connection; the viewer acks it
  video: number // 1, 2, 3… of its key and delta frames alone: a gap is a lost one, or one that is late. 0: another kind
  data: Uint8Array
}
// On the connection: [length of the rest u32][kind u8][seq u32][video u32][data], big-endian.
const HEAD = 13
export function screenFrame({ kind, seq, video, data }: ScreenFrame) {
  const b = new Uint8Array(HEAD + data.length),
    v = new DataView(b.buffer)
  v.setUint32(0, HEAD - 4 + data.length)
  v.setUint8(4, kind)
  v.setUint32(5, seq)
  v.setUint32(9, video)
  b.set(data, HEAD)
  return b
}
// The stream's chunks as whole frames.
export function screenFrames() {
  let rest = new Uint8Array(0)
  return (chunk: Uint8Array): ScreenFrame[] => {
    const b = new Uint8Array(rest.length + chunk.length),
      v = new DataView(b.buffer),
      out: ScreenFrame[] = []
    b.set(rest)
    b.set(chunk, rest.length)
    let at = 0
    for (let end; b.length - at >= HEAD && (end = at + 4 + v.getUint32(at)) <= b.length; at = end)
      out.push({
        kind: v.getUint8(at + 4) as ScreenFrameKind,
        seq: v.getUint32(at + 5),
        video: v.getUint32(at + 9),
        data: b.slice(at + HEAD, end),
      })
    rest = b.slice(at)
    return out
  }
}
