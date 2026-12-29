// `duckdock hostd --sim <addon> <udid>`: an iOS simulator's picture, input and elements, through serve-sim's addon
// (screens/ios.ts). A process of its own, as the addon runs Apple's private code: a crash there never ends hostd. It ends
// with its stdin. Takes a SimAsk a line, answers with frames: [length of the rest u32][kind u8][data], big-endian.
import { dlopen, FFIType } from 'bun:ffi'
import { closeSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'

import { lineBuffer } from '../../lib/lines.ts'

export type SimAsk =
  | { do: 'touch'; type: 'down' | 'move' | 'up'; x: number; y: number } // of the picture: 0 to 1
  | { do: 'wheel'; x: number; y: number; dx: number; dy: number } // how far the content goes, in pictures
  | { do: 'keys'; keys: [down: boolean, usage: number][] }
  | { do: 'go'; to: 'back' | 'home' | 'apps' }
  | { do: 'again' }
  | { do: 'front' | 'dump' | 'shot'; n: number }
// size: { width, height } as JSON. key, delta: AVCC as the addon gives it, after a byte: 1 if the picture changed.
// config: the avcC of what comes next. answer: { n, value } or { n, error } as JSON. shot: its n u32, then a JPEG.
export const SIM_FRAME = { size: 0, config: 1, key: 2, delta: 3, answer: 4, shot: 5 } as const
export type SimFront = { bundleId: string; pid: number }
export interface SimNode {
  type: string
  AXUniqueId: string | null
  AXLabel: string | null
  AXValue: string | null
  enabled: boolean
  frame: { x: number; y: number; width: number; height: number }
  children: SimNode[]
}

// The addon's, as far as it is of use here.
interface Addon {
  setDeviceSet(path: string | null): void
  SimHID: new (
    udid: string,
    duoHelper: string,
  ) => {
    isFoldable(): Promise<boolean>
    touch(type: 'begin' | 'move' | 'end', x: number, y: number, w: number, h: number, edge: number): Promise<unknown>
    key(type: 'down' | 'up', usage: number): Promise<void>
    button(name: string): Promise<unknown>
    buttonHid(page: number, usage: number, phase: 'press'): Promise<unknown>
  }
  SimCapture: new (
    udid: string,
    maxBitrate: number,
  ) => {
    start(): Promise<void>
    // codec 1: H.264. flags: 1 a config, 2 a key frame. The next frame waits for the promise, and only the newest does.
    subscribe(
      codec: number,
      on: (data: Uint8Array, width: number, height: number, flags: number) => Promise<void>,
    ): Promise<() => unknown>
    contentChangeCount(): number
    snapshotJpeg(): Promise<Uint8Array | null>
  }
  axDescribe(udid: string, how: 'agent'): Promise<string>
  axFrontmost(udid: string): Promise<string>
}

const BITRATE = 4_000_000,
  FRAME_MS = 33,
  LOOK_MS = 15, // between two looks at whether a still picture changed
  STILL = 3, // frames of an unchanged picture that go: they make it sharp
  INPUT_READY_MS = 1500, // a new input client is not heard before
  TAP_MS = 40, // a shorter touch is none
  STEP_MS = 16,
  LEAVE_MS = 600, // the list of open apps closes
  STEP = 0.03, // of the picture: a finger's longest step while it scrolls
  REST_STEPS = 6, // before the finger leaves
  HAIR = 1e-3, // of the picture
  EDGE = 0.1, // a finger that scrolls stays this far from the picture's sides
  ROOM = 0.2, // with less to go it starts in the middle: a finger that hardly moves is a tap
  LEFT_EDGE = 1 // the addon's word for a swipe from the left side

const HOME = [0x0c, 0x40] as const // USB's page and number of the button

export async function main([path, udid]: string[]) {
  if (!path || !udid) process.exit(2)
  // The addon prints to stdout, where only frames go: its words go to stderr.
  const libc = dlopen('libc.dylib', {
      dup: { args: [FFIType.i32], returns: FFIType.i32 },
      dup2: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    }).symbols,
    out = libc.dup(1)
  libc.dup2(2, 1)
  const say = (kind: number, ...parts: Uint8Array[]) => {
    const head = Buffer.alloc(5)
    head.writeUInt32BE(1 + parts.reduce((n, p) => n + p.length, 0))
    head[4] = kind
    const b = Buffer.concat([head, ...parts])
    try {
      for (let at = 0; at < b.length;) at += writeSync(out, b, at)
    } catch {
      process.exit(0) // hostd is gone
    }
  }
  const json = (x: unknown) => Buffer.from(JSON.stringify(x))

  const addon = createRequire(import.meta.url)(path) as Addon
  addon.setDeviceSet(null)
  const capture = new addon.SimCapture(udid, BITRATE)
  await capture.start()
  const hid = new addon.SimHID(udid, '')
  const ready = hid.isFoldable().then(
    () => Bun.sleep(INPUT_READY_MS),
    () => {},
  )

  let width = 0,
    height = 0,
    stream = 0, // the newest subscription
    leave: (() => unknown) | undefined
  let turns: Promise<unknown> = Promise.resolve()
  const subscribe = () => {
    const mine = turns.then(join)
    turns = mine.catch(() => {})
    return mine
  }
  const join = async () => {
    const mine = ++stream
    let count = -1,
      still = 0,
      sentAt = 0
    await leave?.()
    leave = await capture.subscribe(1, async (data, w, h, flags) => {
      if (mine !== stream) return
      if (w !== width || h !== height) say(SIM_FRAME.size, json({ width: (width = w), height: (height = h) }))
      const body = data.slice(5) // its own length and tag
      if (flags & 1) return say(SIM_FRAME.config, body)
      const now = capture.contentChangeCount(),
        moved = now !== count
      count = now
      still = moved ? 0 : still + 1
      say(flags & 2 ? SIM_FRAME.key : SIM_FRAME.delta, Buffer.from([moved ? 1 : 0]), body)
      await Bun.sleep(Math.max(0, sentAt + FRAME_MS - Date.now()))
      sentAt = Date.now()
      // The addon gives a still picture again and again. It waits here instead, till something changes.
      while (still >= STILL && mine === stream && capture.contentChangeCount() === count) await Bun.sleep(LOOK_MS)
    })
  }

  // One input after another.
  let turn: Promise<unknown> = ready
  const inTurn = (f: () => Promise<unknown>) => (turn = turn.then(f).catch(() => {}))
  const touch = (type: 'begin' | 'move' | 'end', x: number, y: number, edge = 0) =>
    hid.touch(type, x, y, width, height, edge)
  let downAt = 0
  const swipeBack = async () => {
    await touch('begin', 0.002, 0.5, LEFT_EDGE)
    for (let x = 0.05; x < 0.8; x += 0.07) {
      await Bun.sleep(STEP_MS)
      await touch('move', x, 0.5, LEFT_EDGE)
    }
    await touch('end', 0.8, 0.5, LEFT_EDGE)
  }
  // A wheel is a finger that drags the content just as far. More of it meanwhile goes on with the same drag.
  let left: { dx: number; dy: number } | undefined
  const wheel = (a: Extract<SimAsk, { do: 'wheel' }>) => {
    if (left) {
      left.dx += a.dx
      left.dy += a.dy
      return
    }
    const more = (left = { dx: a.dx, dy: a.dy })
    const inside = (n: number) => Math.min(1 - EDGE, Math.max(EDGE, n)),
      step = (n: number) => Math.max(-STEP, Math.min(STEP, n)),
      start = (n: number, d: number) => ((d > 0 ? inside(n) - EDGE : 1 - EDGE - inside(n)) < ROOM ? 0.5 : inside(n))
    void inTurn(async () => {
      const across = () => Math.abs(more.dx) > Math.abs(more.dy)
      const from = () =>
        across() ? { x: start(a.x, more.dx), y: inside(a.y) } : { x: inside(a.x), y: start(a.y, more.dy) }
      let at = { x: 0, y: 0 },
        down = false
      // A finger that rests still sends its place, a hair apart: else the list takes its last step for a flick.
      const wait = async (i: number) => {
        await Bun.sleep(STEP_MS)
        if (down) await touch('move', at.x, at.y + (i % 2) * HAIR)
      }
      const lift = async () => {
        await touch('end', at.x, at.y)
        down = false
      }
      for (let rest = 0; rest < REST_STEPS;) {
        const dx = step(more.dx),
          dy = step(more.dy)
        if (!dx && !dy) {
          await wait(rest++)
          continue
        }
        rest = 0
        const to = across() ? at.x - dx : at.y - dy
        if (down && inside(to) !== to) {
          for (let i = 0; i < REST_STEPS; i++) await wait(i)
          await lift()
          continue
        }
        if (!down) {
          at = from()
          await touch('begin', at.x, at.y)
        }
        down = true
        at = { x: inside(at.x - dx), y: inside(at.y - dy) }
        await Bun.sleep(STEP_MS)
        await touch('move', at.x, at.y)
        more.dx -= dx
        more.dy -= dy
      }
      left = undefined
      if (down) await lift()
    }).finally(() => (left = left === more ? undefined : left))
  }

  const answer = (n: number, f: () => Promise<unknown>) =>
    void f().then(
      (value) => say(SIM_FRAME.answer, json({ n, value })),
      (e: unknown) => say(SIM_FRAME.answer, json({ n, error: e instanceof Error ? e.message : String(e) })),
    )
  const front = async () => JSON.parse(await addon.axFrontmost(udid)) as SimFront
  const on = (a: SimAsk) => {
    switch (a.do) {
      case 'touch':
        return void inTurn(async () => {
          if (a.type === 'down') downAt = Date.now()
          if (a.type === 'up') await Bun.sleep(Math.max(0, downAt + TAP_MS - Date.now()))
          await touch(({ down: 'begin', move: 'move', up: 'end' } as const)[a.type], a.x, a.y)
        })
      case 'wheel':
        return wheel(a)
      case 'keys':
        return void inTurn(async () => {
          for (const [down, usage] of a.keys) await hid.key(down ? 'down' : 'up', usage)
        })
      case 'go':
        return void inTurn(async () => {
          if (a.to === 'back') return swipeBack()
          if (a.to === 'apps') return hid.button('app_switcher')
          // The button leaves the list of open apps for the last app, not for the home screen. The addon's own `home`
          // starts the home screen, but does nothing in that list.
          await hid.buttonHid(...HOME, 'press')
          await Bun.sleep(LEAVE_MS)
          await hid.button('home')
        })
      case 'again':
        return void subscribe().catch(() => process.exit(1)) // no picture any more: the screen ends
      case 'front':
        return answer(a.n, front)
      case 'dump':
        return answer(a.n, async () => ({
          front: await front(),
          nodes: JSON.parse(await addon.axDescribe(udid, 'agent')) as SimNode[],
        }))
      case 'shot':
        return void capture.snapshotJpeg().then(
          (b) => {
            const n = Buffer.alloc(4)
            n.writeUInt32BE(a.n)
            say(SIM_FRAME.shot, n, b ?? new Uint8Array())
          },
          () => answer(a.n, async () => undefined),
        )
    }
  }
  await subscribe()
  const buf = lineBuffer(),
    dec = new TextDecoder()
  for await (const b of Bun.stdin.stream()) for (const l of buf.push(dec.decode(b, { stream: true }))) on(JSON.parse(l))
  closeSync(out)
  process.exit(0)
}
