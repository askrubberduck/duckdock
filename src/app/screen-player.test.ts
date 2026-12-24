// A screen's stream as a phone gets it: whole pictures on one channel, its deltas on another that may lose them or pass
// them over the first.
import { afterEach, expect, test } from 'bun:test'

import { asWorkspaceId } from '../ids.ts'
import { SCREEN_FRAME, screenFrame, type ScreenFrameKind, type ScreenInput } from '../protocol.ts'
import { until } from '../test-hostd.ts'
import { screenPlayer } from './screen-player.ts'

const g = globalThis as Record<string, unknown>,
  was = { VideoDecoder: g.VideoDecoder, EncodedVideoChunk: g.EncodedVideoChunk }
afterEach(() => void Object.assign(g, was))

test('video plays in order: a late frame is waited for, a lost one brings one ask for a key frame, and it goes on from that', async () => {
  const decoded: number[] = [],
    asks: ScreenInput[] = []
  g.EncodedVideoChunk = class {
    constructor(readonly o: { timestamp: number }) {}
  }
  g.VideoDecoder = class {
    static isConfigSupported = async () => ({ supported: true })
    configure() {}
    close() {}
    decode = (c: { o: { timestamp: number } }) => void decoded.push(c.o.timestamp)
  }
  let data!: (b: Uint8Array) => void,
    opened = false
  const p = screenPlayer({
    client: {
      openScreen: async (_h, _p, onData) => (
        (data = onData),
        { input: (x) => void (x.do === 'ack' || asks.push(x)), close: () => {} }
      ),
    },
    host: 'local',
    canvas: { getContext: () => ({}) } as unknown as HTMLCanvasElement,
    look: () => ({ workspace: asWorkspaceId('w'), width: 400, height: 600, touch: true }),
    state: () => {},
    drew: () => {},
    open: () => (opened = true),
    cut: () => {},
    fail: (e) => expect(e).toBeUndefined(),
  })
  await until(() => opened)
  const { state, key, delta } = SCREEN_FRAME
  // the seq is the video's number too, one on: the state is the first frame
  const say = (kind: ScreenFrameKind, video: number, b = new Uint8Array(1)) =>
    data(screenFrame({ kind, seq: video + 1, video, data: b }))
  say(state, 0, new TextEncoder().encode(JSON.stringify({ codec: 'avc1.42E01F', width: 400, height: 600 })))
  say(delta, 2) // over the first key frame, which nothing loses
  await Bun.sleep(200)
  expect([decoded, asks]).toEqual([[], []])
  for (const n of [1, 4, 3]) say(n === 1 ? key : delta, n)
  expect(decoded).toEqual([2, 3, 4, 5])
  // 5 is lost, and the page moves on all the time
  let n = 6
  for (; !asks.length && n < 30; n++) (say(delta, n), await Bun.sleep(25))
  expect(n).toBeLessThan(30)
  say(delta, n + 1)
  say(key, n)
  await Bun.sleep(200)
  expect([decoded, asks]).toEqual([[2, 3, 4, 5, n + 1, n + 2], [{ do: 'again' }]])
  p.close()
})
