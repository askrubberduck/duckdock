// A workspace's screen as its tab shows it: the stream opened, decoded and drawn on a canvas, opened again after a cut.
// The app's side of protocol/screen.ts; screen.tsx has the controls and the input.
import { reattach } from '../client/reattach.ts'
import type { Screen } from '../client/types.ts'
import { t } from '../i18n/index.ts'
import {
  HostError,
  isKind,
  type Params,
  SCREEN_FRAME,
  SCREEN_SCALE,
  type ScreenAgent,
  type ScreenAt,
  type ScreenFrame,
  screenFrames,
  type ScreenInput,
  type ScreenLogs,
  type ScreenPins,
  type ScreenSpot,
  type ScreenState,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'
import { screenScroll } from './screen-scroll.ts'

const GAP_MS = 150 // a video frame later than the next one by more is lost
const SILENT_MS = 1500 // a page's still follows a delta before that, else all on the way got lost

type Look = Omit<Params<'screen.attach'>, 'codecs' | 'ahead'>

// One for the app's life: whether this browser decodes H.264.
let decodes: Promise<boolean> | undefined
const canDecode = () =>
  (decodes ??= (async () => {
    if (!('VideoDecoder' in globalThis)) return false
    return !!(await VideoDecoder.isConfigSupported({ codec: 'avc1.42E01F' }).catch(() => null))?.supported
  })())

export function screenPlayer(o: {
  client: Pick<WsClient, 'openScreen'>
  host: string
  canvas: HTMLCanvasElement
  look: () => Look // what to open it with: read again at each try
  finger: boolean // it may scroll the page here
  state: (s: ScreenState) => void
  agent: (a: ScreenAgent | null) => void // an agent has the screen; null: the human
  drew: () => void // a picture came
  pins: (at: ScreenPins) => void // where the followed elements stand
  logs: (x: ScreenLogs) => void
  open: () => void // it takes input
  cut: () => void // the connection went; the player opens it again
  fail: (e: unknown) => void // it does not open
}) {
  const ctx = o.canvas.getContext('2d')!
  let screen: Screen | undefined,
    now: ScreenState | undefined,
    decoder: VideoDecoder | undefined,
    codec = '',
    drawn = 0, // the newest picture on the canvas
    noVideo = false, // this browser's decoder failed: JPEG from now on
    run = 0 // the current try: what an older one still delivers is dropped
  const re = reattach(o.cut)
  const scroll = screenScroll({ canvas: o.canvas, send: (x) => screen?.input(x) })

  // Pictures decode at their own pace: an older one never covers a newer one.
  const draw = (seq: number, img: CanvasImageSource) => {
    if (seq <= drawn || !now) return
    drawn = seq
    const w = now.width * SCREEN_SCALE,
      h = now.height * SCREEN_SCALE
    if (o.canvas.width !== w || o.canvas.height !== h) {
      scroll.stop()
      o.canvas.width = w
      o.canvas.height = h
    }
    const { over } = scroll
    if (over === null) return
    ;(over ? over.getContext('2d')! : ctx).drawImage(img, 0, 0, w, h)
    o.drew()
  }
  const dropDecoder = () => {
    if (decoder && decoder.state !== 'closed') decoder.close()
    ;((decoder = undefined), (codec = ''))
  }
  const video = ({ kind, seq, data }: ScreenFrame, mine: number) => {
    const key = kind === SCREEN_FRAME.key
    if (key && codec !== now!.codec) {
      dropDecoder()
      decoder = new VideoDecoder({
        output: (f) => {
          if (mine === run) draw(f.timestamp, f)
          f.close()
        },
        error: () => {
          if (mine === run) ((noVideo = true), restart())
        },
      })
      codec = now!.codec
      decoder.configure({ codec, optimizeForLatency: true })
    }
    decoder?.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: seq, data }))
  }
  // A direct connection may lose a delta, or pass one over another (rtc-wire.ts SCREEN_CHANNEL). A delta needs all video
  // before it: later ones wait in held, for the late one or for a key frame.
  const held = new Map<number, ScreenFrame>()
  let upto = 0, // the last one decoded
    asked = false, // for a key frame
    gap: ReturnType<typeof setTimeout> | undefined,
    silent: ReturnType<typeof setTimeout> | undefined
  const again = () => {
    asked = true
    screen?.input({ do: 'again' })
  }
  const inOrder = (f: ScreenFrame, mine: number) => {
    if (f.video <= upto) return
    held.set(f.video, f)
    if (f.kind === SCREEN_FRAME.key) {
      upto = f.video - 1
      asked = false
      for (const n of held.keys()) if (n <= upto) held.delete(n)
    }
    const was = upto
    for (let x; (x = held.get(upto + 1)); video(x, mine)) held.delete(++upto)
    if (upto !== was) gap = void clearTimeout(gap)
    // Counted from the gap, not from the last frame: a page that moves sends more all the time. The first key frame is
    // on its way: nothing loses one.
    if (held.size && upto && !asked) gap ??= setTimeout(again, GAP_MS)
  }
  const take = (f: ScreenFrame, mine: number) => {
    screen?.input({ do: 'ack', seq: f.seq })
    clearTimeout(silent)
    if (f.kind === SCREEN_FRAME.delta && !now?.device) silent = setTimeout(again, SILENT_MS)
    if (f.video) return inOrder(f, mine)
    if (f.kind === SCREEN_FRAME.state) {
      now = JSON.parse(new TextDecoder().decode(f.data)) as ScreenState
      return o.state(now)
    }
    if (f.kind === SCREEN_FRAME.agent)
      return o.agent(JSON.parse(new TextDecoder().decode(f.data)) as ScreenAgent | null)
    if (f.kind === SCREEN_FRAME.pins) return o.pins(JSON.parse(new TextDecoder().decode(f.data)) as ScreenPins)
    if (f.kind === SCREEN_FRAME.logs) return o.logs(JSON.parse(new TextDecoder().decode(f.data)) as ScreenLogs)
    if (f.kind === SCREEN_FRAME.at) {
      const { n, found } = JSON.parse(new TextDecoder().decode(f.data)) as ScreenSpot
      spots.get(n)?.(found)
      return void spots.delete(n)
    }
    if (f.kind >= SCREEN_FRAME.ahead) return scroll.take(f)
    void createImageBitmap(new Blob([new Uint8Array(f.data)], { type: 'image/jpeg' })).then(
      (img) => {
        if (mine === run) draw(f.seq, img)
        img.close()
      },
      () => {}, // the next picture comes
    )
  }

  // What is at a place of the picture, or in an area of it; undefined: nothing, or the connection went.
  let spotN = 0
  const spots = new Map<number, (x: ScreenSpot['found']) => void>()

  const reset = () => {
    screen = undefined
    for (const f of spots.values()) f(undefined)
    spots.clear()
    drawn = upto = 0
    asked = false
    gap = void clearTimeout(gap)
    clearTimeout(silent)
    held.clear()
    scroll.drop()
    dropDecoder()
  }
  async function start() {
    const mine = ++run
    reset()
    const h264 = !noVideo && (await canDecode())
    if (mine !== run) return
    const read = screenFrames()
    const s = await o.client.openScreen(
      o.host,
      { ...o.look(), codecs: h264 ? ['h264'] : [], ahead: o.finger },
      (b) => {
        if (mine !== run) return
        re.data()
        for (const f of read(b)) if (mine === run) take(f, mine)
      },
      () => {
        if (mine !== run) return
        reset()
        if (!re.again(go)) o.fail(new HostError('disconnected', t('screen.ended')))
      },
    )
    if (mine !== run) return s.close()
    screen = s
    o.open()
  }
  function go() {
    const p = start(),
      mine = run // start's own
    p.catch((e) => {
      if (mine === run && !(isKind(e, 'disconnected') && re.again(go))) o.fail(e)
    })
  }
  const restart = () => (run++, screen?.close(), go())
  go()
  return {
    input: (x: ScreenInput) => screen?.input(x),
    at: (p: Omit<ScreenAt, 'do' | 'n'>) =>
      new Promise<ScreenSpot['found']>((r) => {
        if (!screen) return r(undefined)
        spots.set(++spotN, r)
        screen.input({ do: 'at', n: spotN, ...p })
      }),
    scroll,
    get state() {
      return now
    },
    close() {
      run++
      for (const f of spots.values()) f(undefined)
      re.stop()
      screen?.close()
      clearTimeout(gap)
      clearTimeout(silent)
      scroll.drop()
      dropDecoder()
    },
  }
}
export type Player = ReturnType<typeof screenPlayer>
