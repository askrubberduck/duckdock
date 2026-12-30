// A screen's stream as a phone gets it: whole pictures on one channel, its deltas on another that may lose them or pass
// them over the first.
import { afterEach, expect, test } from 'bun:test'

import {
  SCREEN_FRAME,
  SCREEN_TILE,
  type ScreenAhead,
  screenFrame,
  type ScreenFrameKind,
  type ScreenInput,
  screenTile,
} from '../protocol.ts'
import { asWorkspaceId } from '../protocol/ids.ts'
import { until } from '../test-hostd.ts'
import { screenPlayer } from './screen-player.ts'
import { screenScroll } from './screen-scroll.ts'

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
    page: null,
    look: () => ({ workspace: asWorkspaceId('w'), width: 400, height: 600, touch: true }),
    finger: false,
    state: () => {},
    agent: () => {},
    drew: () => {},
    logs: () => {},
    pins: () => {},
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

test('a finger scrolls the page here from what the host sent ahead, and the host’s pictures wait until they show the place', async () => {
  const drawn: string[] = [],
    said: ScreenInput[] = [],
    frames: FrameRequestCallback[] = []
  const board = (name: string) => {
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_, k) =>
        k === 'drawImage' ? (img: { name: string }) => void (name && drawn.push(`${img.name}>${name}`)) : () => {},
    })
    return { name, width: 780, height: 1200, getContext: () => ctx, style: {} }
  }
  const had = {
    document: g.document,
    raf: g.requestAnimationFrame,
    off: g.cancelAnimationFrame,
    bitmap: g.createImageBitmap,
  }
  let boards = 0
  Object.assign(g, {
    document: { createElement: () => board(`board${++boards}`) },
    requestAnimationFrame: (f: FrameRequestCallback) => frames.push(f),
    cancelAnimationFrame: () => {},
    createImageBitmap: async (b: Blob) => ({ name: await b.text(), width: 390, height: SCREEN_TILE, close: () => {} }),
  })
  try {
    const s = screenScroll({ canvas: board('page') as unknown as HTMLCanvasElement, send: (x) => void said.push(x) })
    const take = (kind: ScreenFrameKind, x: unknown) =>
      s.take({
        kind,
        seq: 1,
        video: 0,
        data: x instanceof Uint8Array ? x : new TextEncoder().encode(JSON.stringify(x)),
      })
    const step = async (ms: number) => {
      await Bun.sleep(1)
      for (const f of frames.splice(0)) f(performance.now() + ms)
    }
    expect(s.begins(200, 300, -10)).toBe(false) // nothing came yet
    const all = (y: number): ScreenAhead => ({
      y,
      max: 1400,
      view: { x: 0, y: 0, width: 390, height: 600 },
      pins: [{ x: 0, y: 0, width: 390, height: 50 }],
      holes: [{ x: 0, y: 100, width: 390, height: 100 }],
      first: 0,
      tiles: ['a', 'b', 'c', 'd'],
    })
    take(SCREEN_FRAME.ahead, all(0))
    expect(s.begins(200, 300, -10)).toBe(false) // no tile below yet
    for (const t of ['a', 'b', 'c', 'd']) take(SCREEN_FRAME.tile, screenTile(t, new TextEncoder().encode(t)))
    await Bun.sleep(5)
    expect([s.begins(200, 20, -10), s.begins(200, 150, -10)]).toEqual([false, false]) // the header; the list's own scroll
    expect(s.over).toBeUndefined()
    expect(s.begins(200, 300, -10)).toBe(true)
    s.by(-100)
    await step(0)
    expect(drawn).toContain('b>page')
    expect(s.over).toBeNull() // the host's pictures show another place
    s.end(1)
    const end = said.at(-1) as ScreenInput & { do: 'scroll' }
    expect(end).toMatchObject({ do: 'scroll', end: true })
    expect(end.y).toBeCloseTo(100 + 490, -1) // where it stops by itself, said at once
    take(SCREEN_FRAME.here, end.n)
    expect(s.over).toMatchObject({ name: 'board2' }) // they show it, and wait: the page still moves here
    drawn.length = 0
    for (let i = 0; i < 100 && s.over; i++) await step(100 * (i + 1))
    expect(s.over).toBeUndefined()
    expect(drawn.at(-1)).toBe('board2>page')
    // the page went on by itself, under the finger: the host hears that the scroll is over
    take(SCREEN_FRAME.ahead, all(end.y))
    expect(s.begins(200, 500, 10)).toBe(true)
    take(SCREEN_FRAME.ahead, null)
    expect(said.at(-1)).toMatchObject({ do: 'scroll', end: true })
    expect(s.over).toBeUndefined()
  } finally {
    Object.assign(g, {
      document: had.document,
      requestAnimationFrame: had.raf,
      cancelAnimationFrame: had.off,
      createImageBitmap: had.bitmap,
    })
  }
})
