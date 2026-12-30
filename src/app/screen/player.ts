// A workspace's screen as its tab shows it: the stream opened, decoded and drawn on a canvas, opened again after a cut.
// The app's side of protocol/screen.ts; screen/screen.tsx has the controls and the input.
import { reattach } from '../../client/reattach.ts'
import type { Screen } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import {
  HostError,
  isKind,
  type Params,
  SCREEN_FRAME,
  SCREEN_SCALE,
  type ScreenAgent,
  type ScreenAt,
  type ScreenCopied,
  type ScreenFrame,
  screenFrames,
  type ScreenInput,
  type ScreenLogs,
  type ScreenPins,
  type ScreenSpot,
  type ScreenState,
} from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { fontsOf, screenDom } from './dom.ts'
import { screenScroll } from './scroll.ts'

const GAP_MS = 150 // a video frame later than the next one by more is lost
const PICTURE_MS = 3000 // for the host's picture of a page that is drawn here
const SILENT_MS = 1500 // a page's still follows a delta before that, else all on the way got lost

type Look = Omit<Params<'screen.attach'>, 'codecs' | 'ahead' | 'dom'>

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
  page: HTMLElement | null // under the canvas: a page's content is drawn there; null: a device, that has only pictures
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

  // The page as its content draws it, under the canvas. The host's pictures then show its islands alone.
  let offAt: string | undefined // the address whose content does not draw right here
  const dom =
    o.page
    && screenDom({
      root: o.page,
      host: o.host,
      state: () => now,
      send: (x) => screen?.input(x),
      drew: () => (paint(), o.drew()),
      differs() {
        if (offAt !== undefined) return
        offAt = now?.url ?? ''
        screen?.input({ do: 'dom', on: false })
        dom!.off()
      },
    })
  let whole: HTMLCanvasElement | undefined // the newest picture, while the canvas shows only parts of it
  const waits = new Set<(c: HTMLCanvasElement) => void>()
  const paint = () => {
    if (!dom?.on) return
    whole ??= document.createElement('canvas')
    o.page!.style.visibility = 'visible'
    const k = o.canvas.width / dom.width
    ctx.clearRect(0, 0, o.canvas.width, o.canvas.height)
    if (!dom.islands.length || !whole.width) return
    ctx.save()
    ctx.beginPath()
    for (const r of dom.islands) ctx.rect(r.x * k, r.y * k, r.width * k, r.height * k)
    ctx.clip()
    ctx.drawImage(whole, 0, 0)
    ctx.restore()
  }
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
    if (dom?.on) {
      whole ??= document.createElement('canvas')
      if (whole.width !== w || whole.height !== h) Object.assign(whole, { width: w, height: h })
      whole.getContext('2d')!.drawImage(img, 0, 0, w, h)
      paint()
      return o.drew()
    }
    if (dom) o.page!.style.visibility = 'hidden'
    const { over } = scroll
    if (over === null) return
    ;(over ? over.getContext('2d')! : ctx).drawImage(img, 0, 0, w, h)
    o.drew()
    for (const f of waits) f(o.canvas)
    waits.clear()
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
  // A direct connection may lose a delta, or pass one over another (serve/remote/rtc-wire.ts SCREEN_CHANNEL). A delta needs all video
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
      if (offAt !== undefined && offAt !== now.url) {
        offAt = undefined
        screen?.input({ do: 'dom', on: true })
      }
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
    if (f.kind === SCREEN_FRAME.copied) {
      const { n, text } = JSON.parse(new TextDecoder().decode(f.data)) as ScreenCopied
      // hostd answers the last one alone if several wait
      for (const [k, f] of copies) if (k <= n) (f(text), copies.delete(k))
      return
    }
    if (f.kind === SCREEN_FRAME.dom || f.kind === SCREEN_FRAME.res)
      // hostd sends a font once: it stays for the next page too
      return (offAt === undefined || f.kind === SCREEN_FRAME.res) && dom?.take(f)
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
  const spots = new Map<number, (x: ScreenSpot['found']) => void>(),
    copies = new Map<number, (text: string) => void>()
  const unanswered = () => {
    for (const f of spots.values()) f(undefined)
    for (const f of copies.values()) f('')
    spots.clear()
    copies.clear()
  }

  const reset = () => {
    screen = undefined
    unanswered()
    drawn = upto = 0
    asked = false
    gap = void clearTimeout(gap)
    clearTimeout(silent)
    held.clear()
    scroll.drop()
    dom?.stop()
    offAt = undefined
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
      { ...o.look(), codecs: h264 ? ['h264'] : [], ahead: o.finger, ...(dom && { dom: fontsOf(o.host) }) },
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
  const own = () => (dom?.on ? dom : scroll)
  let rolls: ReturnType<typeof own> = scroll // whose scroll the finger began: it ends there too
  return {
    input: (x: ScreenInput) => screen?.input(x),
    at: (p: Omit<ScreenAt, 'do' | 'n'>) =>
      new Promise<ScreenSpot['found']>((r) => {
        if (!screen) return r(undefined)
        spots.set(++spotN, r)
        screen.input({ do: 'at', n: spotN, ...p })
      }),
    // What is selected on the host's page; '': nothing.
    selected: () =>
      new Promise<string>((r) => {
        if (!screen) return r('')
        copies.set(++spotN, r)
        screen.input({ do: 'copy', n: spotN })
      }),
    // a finger's, drawn here at once
    scroll: {
      begins: (x: number, y: number, dy: number) => (rolls = own()).begins(x, y, dy),
      stops: () => rolls.stops(),
      by: (dy: number) => rolls.by(dy),
      end: (v: number) => rolls.end(v),
    },
    aim: (p: { x: number; y: number }) => dom?.aim(p) ?? undefined,
    hover: (p: { x: number; y: number }) => (dom?.on && dom.hover(p)) || '',
    wheel(p: { x: number; y: number }, dx: number, dy: number) {
      if (!dom?.on) return
      const to = dom.wheel(p, dx, dy)
      paint()
      return to
    },
    // The host's picture of the page as it is now, whole.
    async picture() {
      if (!dom?.on) return o.canvas
      if (dom.islands.length && whole?.width) return whole
      screen?.input({ do: 'dom', on: false })
      dom.off()
      const c = await new Promise<HTMLCanvasElement | undefined>((r) => {
        waits.add(r)
        setTimeout(r, PICTURE_MS, undefined)
      })
      const copy = c && Object.assign(document.createElement('canvas'), { width: c.width, height: c.height })
      copy?.getContext('2d')!.drawImage(c!, 0, 0)
      if (offAt === undefined) screen?.input({ do: 'dom', on: true })
      return copy
    },
    get state() {
      return now
    },
    close() {
      run++
      unanswered()
      re.stop()
      screen?.close()
      clearTimeout(gap)
      clearTimeout(silent)
      scroll.drop()
      dom?.close()
      dropDecoder()
    },
  }
}
export type Player = ReturnType<typeof screenPlayer>
