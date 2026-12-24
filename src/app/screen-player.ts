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
  type ScreenFrame,
  screenFrames,
  type ScreenInput,
  type ScreenState,
} from '../protocol.ts'
import type { WsClient } from './app-types.ts'

type Look = Omit<Params<'screen.attach'>, 'codecs'>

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
  state: (s: ScreenState) => void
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

  // Pictures decode at their own pace: an older one never covers a newer one.
  const draw = (seq: number, img: CanvasImageSource) => {
    if (seq <= drawn || !now) return
    drawn = seq
    const w = now.width * SCREEN_SCALE,
      h = now.height * SCREEN_SCALE
    if (o.canvas.width !== w || o.canvas.height !== h) ((o.canvas.width = w), (o.canvas.height = h))
    ctx.drawImage(img, 0, 0, w, h)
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
  const take = (f: ScreenFrame, mine: number) => {
    screen?.input({ do: 'ack', seq: f.seq })
    if (f.kind === SCREEN_FRAME.state) {
      now = JSON.parse(new TextDecoder().decode(f.data)) as ScreenState
      return o.state(now)
    }
    if (f.kind === SCREEN_FRAME.key || f.kind === SCREEN_FRAME.delta) return video(f, mine)
    void createImageBitmap(new Blob([new Uint8Array(f.data)], { type: 'image/jpeg' })).then(
      (img) => {
        if (mine === run) draw(f.seq, img)
        img.close()
      },
      () => {}, // the next picture comes
    )
  }

  const reset = () => {
    screen = undefined
    drawn = 0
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
      { ...o.look(), codecs: h264 ? ['h264'] : [] },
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
    get state() {
      return now
    },
    close() {
      run++
      re.stop()
      screen?.close()
      dropDecoder()
    },
  }
}
export type Player = ReturnType<typeof screenPlayer>
