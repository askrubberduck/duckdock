// A device's screen as a workspace's (Screen), the same for each kind: its viewers, the picture's chain of frames, the
// elements that an agent reads and that comments stand on, and the input. What the device itself does is behind
// DeviceDriver (screens/android.ts, screens/ios.ts).
import { within } from '../../node/proc.ts'
import {
  type ScreenLog,
  type ScreenAt,
  type ScreenPage,
  type ScreenPin,
  type ScreenState,
  SCREEN_FRAME,
} from '../../protocol.ts'
import { pinAt, placesOf } from './device-pins.ts'
import { createRefs, type DumpNode } from './device-tree.ts'
import type { Screen, ScreenAct } from './screens.ts'

const KEY_MS = 700, // between two key frames that viewers ask for: each starts the device's encoder anew
  KEY_LATE_MS = 2500, // none came: ask once more
  CHAIN = 10, // frames
  APP_MS = 1000, // between two looks at which app shows
  LOGS_MS = 2000,
  SHOWS_MS = 700, // an act's effect shows by then
  FOCUS_MS = 400, // a tapped field takes the keys by then
  REST_MS = 500, // after a change, before a look at where the pins stand
  PINS_MS = 3000 // between two such looks: each takes the device a second
export const OPEN_MS = 20_000
export const LOG_LINES = 200, // that a driver reads at most
  LOG_MAX = 1500 // characters of one
// Of an input's mods.
const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }

export interface Packet {
  key: boolean
  data: Uint8Array // annex B; a key's with its parameter sets before it
}
type Place = { x: number; y: number } // of the picture
interface DeviceDriver {
  units: number // an element's pixels in one of the picture's
  tellsFocus: boolean // its elements say which one takes the keys
  again(): void // a new key frame
  shot(size: { width: number; height: number }, quality: number): Promise<Uint8Array | undefined> // a JPEG of that size
  app(): Promise<{ pkg: string; title: string } | undefined> // that shows; none: not known now
  logs(pkg: string): Promise<ScreenLog[]> // of that app, and of no other: a phone's log tells much of its human
  dump(): Promise<DumpNode[]>
  touch(type: 'down' | 'move' | 'up' | 'cancel', at: Place): void
  wheel(at: Place, dx: number, dy: number): void // the picture's pixels; down and right are positive
  knows(key: string): boolean
  key(down: boolean, key: string, mods: number): void // one that it does not know: nothing
  type(text: string, byKey?: boolean): Promise<void> // byKey: the human typed it with one key
  clear(): void // what the field with the focus has
  go(to: 'back' | 'home' | 'apps'): void
  open(url: string): Promise<void>
  start(app: string): Promise<void>
  end(): void // leads to gone
  lost?(): void // it ended, by itself or not
}
// What a driver tells. size: before the first packet, and as it changes. moved: false if the picture is the same.
interface DeviceEvents {
  size(width: number, height: number, codec: string): void // the picture's pixels
  packet(p: Packet, moved?: boolean): void
  stirred(): void // something acts on the device
  gone(): void
}

type Out = Parameters<Screen['view']>[2]
interface Viewer {
  room: () => boolean
  out: Out
  h264: boolean
  lacks: boolean // a key frame: deltas mean nothing to it till one comes
  untold: boolean
  late: boolean // without H.264: the picture changed since its last one
  busy: boolean
  logs: boolean
  said: string // the log that it has
  pins: { id: string; pin: ScreenPin }[]
  pinned: string // the places that it has
}
const json = (x: unknown) => new TextEncoder().encode(JSON.stringify(x))

// By the device's id: the last read of its elements. A device does one at a time, whoever asks.
const reads = new Map<string, Promise<unknown>>()

export async function createDeviceScreen(
  id: string,
  start: (on: DeviceEvents) => Promise<DeviceDriver>,
): Promise<Screen> {
  const views = new Set<Viewer>(),
    ended = Promise.withResolvers<void>(),
    sized = Promise.withResolvers<void>()
  let state: ScreenState | undefined,
    app = { pkg: '', title: '' },
    over = false,
    askedAt = 0,
    chain: { key: boolean; data: Uint8Array }[] = [], // the last key frame and all after it, while short: a new viewer starts with it
    asking: Timer | undefined,
    again: Timer | undefined,
    looking: Timer | undefined,
    following: Timer | undefined,
    seen: { nodes: DumpNode[]; from: number } | undefined, // none: something acted since
    acts = 0,
    restsTill = 0, // no look at the pins before
    changedAt = 0

  const told = (next: Partial<ScreenState>) => {
    if (!state || Object.entries(next).every(([k, v]) => state![k as keyof ScreenState] === v)) return
    state = { ...state, ...next }
    for (const v of views) v.untold = true
    for (const v of views) pump(v)
  }
  const askKey = () => {
    asking ??= setTimeout(
      () => {
        asking = undefined
        askedAt = Date.now()
        if (over || ![...views].some((v) => v.h264 && v.lacks)) return
        device.again()
        clearTimeout(again)
        again = setTimeout(askKey, KEY_LATE_MS) // a starting encoder may miss the word, and a still screen sends nothing
      },
      Math.max(0, askedAt + KEY_MS - Date.now()),
    )
  }
  const pump = (v: Viewer) => {
    if (over || !views.has(v) || !state || !v.room()) return
    if (v.untold) {
      v.untold = false
      v.out(SCREEN_FRAME.state, json(state))
    }
    if (v.h264) {
      if (!v.lacks) return
      if (!chain.length) return askKey()
      v.lacks = false
      for (const f of chain) v.out(f.key ? SCREEN_FRAME.key : SCREEN_FRAME.delta, f.data)
      return
    }
    if (!v.late || v.busy) return
    v.late = false
    v.busy = true
    void device
      .shot(state, 70)
      .then((b) => b && views.has(v) && v.out(SCREEN_FRAME.jpeg, b))
      .catch(() => {}) // the next picture comes
      .finally(() => ((v.busy = false), pump(v)))
  }

  const foreground = async () => {
    app = (await device.app()) ?? app
    told({ url: `app://${app.pkg}`, title: app.title })
  }
  const changed = () => {
    looking ??= setTimeout(() => {
      void foreground()
        .catch(() => {})
        .finally(() => (looking = undefined))
    }, APP_MS)
  }

  const device = await start({
    size(width, height, codec) {
      const size = { width, height, codec }
      chain = []
      sized.resolve()
      if (state) return told(size)
      state = {
        ...size,
        url: `app://${app.pkg}`,
        title: '',
        loading: false,
        back: true,
        forward: false,
        touch: true,
        field: '',
        device: true,
      }
      for (const v of views) pump(v)
    },
    packet({ key, data }: Packet, moved = true) {
      if (key) chain = [{ key, data }]
      else if (chain.length) chain = chain.length < CHAIN ? [...chain, { key, data }] : []
      for (const v of views) {
        if (!v.h264) v.late = true
        else if (!v.lacks && !v.untold && v.room()) {
          v.out(key ? SCREEN_FRAME.key : SCREEN_FRAME.delta, data)
          continue
        } else v.lacks = true
        pump(v)
      }
      if (!moved) return
      changedAt = Date.now()
      follow()
      if (views.size) changed()
    },
    stirred: () => stirred(),
    gone: () => ended.resolve(),
  })
  const lost = () => {
    if (over) return
    over = true
    clearTimeout(asking)
    clearTimeout(again)
    clearTimeout(looking)
    clearTimeout(following)
    clearInterval(logging)
    device.lost?.()
  }
  void ended.promise.then(lost)

  const cut = (l: ScreenLog) => ({ ...l, text: l.text.slice(0, LOG_MAX) })
  const tellLogs = async () => {
    if (![...views].some((v) => v.logs)) return
    const lines = (await device.logs(app.pkg)).map(cut),
      now = JSON.stringify(lines)
    const x = json({ errors: lines.filter((l) => l.kind === 'error').length, lines, all: true })
    for (const v of views) if (v.logs && v.said !== now && v.room()) ((v.said = now), v.out(SCREEN_FRAME.logs, x))
  }
  const logging = setInterval(() => void tellLogs().catch(() => {}), LOGS_MS)

  let pressed: Place | undefined
  const press = (key: string, mods = 0) => {
    device.key(true, key, mods)
    device.key(false, key, mods)
  }
  const act = (x: ScreenAct) => {
    switch (x.do) {
      case 'pointer':
        if (x.type === 'down' ? pressed : !pressed) return // a finger touches nothing between two taps
        stirred()
        pressed = x.type === 'down' || x.type === 'move' ? { x: x.x, y: x.y } : undefined
        return device.touch(x.type, x)
      case 'wheel':
        stirred()
        return device.wheel(x, x.dx, x.dy)
      case 'key':
        stirred()
        // what types a character goes as text: a key's place differs between keyboards
        if (x.text && [...x.key].length === 1 && !((x.mods ?? 0) & ~8))
          return x.type === 'down' ? void device.type(x.text, true).catch(() => {}) : undefined
        return device.key(x.type === 'down', x.key, x.mods ?? 0)
      case 'text':
        stirred()
        return void device.type(x.text).catch(() => {})
      case 'go':
        stirred()
        return x.to === 'forward' || x.to === 'reload' ? undefined : device.go(x.to)
      case 'open':
        return void device.open(x.url).catch(() => {})
      case 'size': // the device's own
    }
  }

  const read = () => {
    const mine = (reads.get(id) ?? Promise.resolve()).then(async () => {
      if (over) throw new Error('the device is gone')
      const n = acts,
        from = Date.now(),
        nodes = await device.dump()
      seen = n === acts ? { nodes, from } : undefined
      return nodes
    })
    reads.set(
      id,
      mine.catch(() => {}),
    )
    return mine
  }
  const refs = createRefs(read)
  // The last read, while the picture is still the same: a pointer over it asks many times a second.
  const fresh = () => (seen && changedAt < seen.from ? seen.nodes : undefined)
  const spot = async (p: Omit<ScreenAt, 'do' | 'n'>) => {
    const n = acts,
      nodes = fresh() ?? (await read())
    return n === acts
      ? pinAt(nodes, p, { width: state!.width, height: state!.height, density: device.units }, app.pkg)
      : undefined
  }
  const place = (v: Viewer, nodes: DumpNode[]) => {
    const told = JSON.stringify(placesOf(nodes, v.pins, device.units, app.pkg))
    if (over || told === v.pinned) return
    v.pinned = told
    v.out(SCREEN_FRAME.pins, new TextEncoder().encode(told))
  }
  function follow() {
    if (over || following || ![...views].some((v) => v.pins.length)) return
    following = setTimeout(
      async () => {
        const from = Date.now(),
          n = acts
        const nodes = await read().catch(() => undefined)
        following = undefined
        if (n === acts) restsTill = Date.now() + PINS_MS
        if (n === acts) for (const v of views) place(v, nodes ?? []) // unread: a pin may stand on another element
        if (!nodes || n !== acts || changedAt >= from) follow()
      },
      Math.max(REST_MS, restsTill - Date.now()),
    )
  }
  // Something acts on the device: a pin would stay where its element was, so none shows till the next look.
  function stirred() {
    acts++
    seen = undefined
    restsTill = 0
    for (const v of views) place(v, [])
    follow()
  }
  const screenOf = (p: Place) => ({ x: p.x / device.units, y: p.y / device.units })
  await within(Promise.race([sized.promise, ended.promise]), OPEN_MS, () => undefined)
  if (!state) {
    device.end()
    throw new Error('the device sends no picture')
  }
  await foreground().catch(() => {})

  return {
    view(takes, room, out) {
      const v: Viewer = {
        room,
        out,
        h264: takes.codecs.includes('h264'),
        lacks: true,
        untold: true,
        late: true,
        busy: false,
        logs: false,
        said: '',
        pins: [],
        pinned: '',
      }
      views.add(v)
      pump(v)
      changed()
      return {
        pump: () => pump(v),
        again() {
          v.lacks = v.late = true
          pump(v)
        },
        scroll() {}, // a viewer scrolls only a page by itself
        at: ({ n, ...p }) =>
          void spot(p)
            .catch(() => undefined) // it keeps moving
            .then((found) => views.has(v) && out(SCREEN_FRAME.at, json({ n, ...(found && { found }) }))),
        logs(on) {
          v.logs = on
          v.said = ''
          if (on) void tellLogs().catch(() => {})
        },
        pins(list) {
          v.pins = list
          const nodes = fresh()
          if (nodes) place(v, nodes)
          else follow()
        },
        end() {
          views.delete(v)
          // its finger would stay on the screen
          if (pressed && !over) act({ do: 'pointer', type: 'cancel', ...pressed })
        },
      }
    },
    act,
    tree: (clean, under) => refs.tree(clean, under),
    async target({ do: what, ref, x, y }) {
      if (what === 'type' && ref === undefined && (x === undefined || y === undefined) && !device.tellsFocus)
        throw new Error('type: give ref, as this device does not tell which field has the focus')
      return refs.target({
        ...(ref !== undefined && { ref }),
        ...(x !== undefined && y !== undefined && { px: { x: x * device.units, y: y * device.units } }),
      })
    },
    shot: () => device.shot(state!, 80),
    async logs(clean) {
      await foreground()
      return clean(await device.logs(app.pkg)).map(cut)
    },
    async hand(x, go) {
      const at = x.ref === undefined ? undefined : (await refs.find(x.ref)).px,
        p = at
          ? screenOf({ x: at.x + at.width / 2, y: at.y + at.height / 2 })
          : x.x !== undefined && x.y !== undefined
            ? { x: x.x, y: x.y }
            : undefined
      const tap = (p: { x: number; y: number }) => {
        go(p)
        for (const type of ['down', 'up'] as const) act({ do: 'pointer', type, ...p, mods: 0 })
      }
      switch (x.do) {
        case 'click':
          if (!p) throw new Error('click: give ref, or x and y')
          return tap(p)
        case 'type':
          if (x.text === undefined) throw new Error('type: give text')
          if (x.ref !== undefined && (await refs.find(x.ref)).role !== 'textbox')
            throw new Error(`${x.ref} takes no text`)
          if (p) {
            tap(p)
            await Bun.sleep(FOCUS_MS)
          }
          go(p)
          stirred()
          if (x.ref !== undefined) device.clear() // the text replaces what the field has
          if (x.text) await device.type(x.text)
          return
        case 'key': {
          if (x.key === undefined) throw new Error('key: give key')
          const parts = x.key.split('+'),
            name = parts.pop()!
          if (!device.knows(name) || parts.some((m) => !MODS[m]))
            throw new Error(
              `key: no key ${JSON.stringify(x.key)}; name one as Enter, Escape, ArrowDown, a or Control+a`,
            )
          go()
          stirred()
          return press(
            name,
            parts.reduce((n, m) => n | MODS[m]!, 0),
          )
        }
        case 'scroll':
          if (x.dy === undefined) throw new Error('scroll: give dy')
          const mid = p ?? { x: state!.width / 2, y: state!.height / 2 }
          go(mid)
          act({ do: 'wheel', ...mid, dx: 0, dy: x.dy, mods: 0 })
      }
    },
    open: device.open,
    start: device.start,
    async settled(): Promise<ScreenPage> {
      await Bun.sleep(SHOWS_MS)
      await within(foreground(), OPEN_MS, () => undefined)
      const { url, title, loading, width, height, touch, device } = state!
      return { url, title, loading, width, height, touch, device }
    },
    url: () => '',
    close: () => device.end(),
    closed: ended.promise,
  }
}
