// A workspace's screen as an Android device that adb knows (ScreenPort): an emulator or a phone. The picture and the
// input go through scrcpy.ts, what an agent reads through uiautomator and logcat.
import { join } from 'node:path'

import {
  HostError,
  type ScreenLog,
  type ScreenAt,
  type ScreenPage,
  type ScreenPin,
  type ScreenState,
  SCREEN_FRAME,
} from '../protocol.ts'
import { pinAt, placesOf } from './android-pins.ts'
import { createRefs, type DumpNode, readDump } from './android-tree.ts'
import { runFile, userHome, within } from './proc.ts'
import { type Adb, createAdb, createJar, quote, startScrcpy } from './scrcpy.ts'
import type { DevicePort, Screen, ScreenAct } from './screens.ts'

const ID = 'android:',
  KEY_MS = 700, // between two key frames that viewers ask for: each starts the device's encoder anew
  KEY_LATE_MS = 2500, // none came: ask once more
  CHAIN = 10, // frames
  APP_MS = 1000, // between two looks at which app shows
  LOGS_MS = 2000,
  LOG_LINES = 200,
  LOG_MAX = 1500, // characters of one
  SHOWS_MS = 700, // an act's effect shows by then
  FOCUS_MS = 400, // a tapped field takes the keys by then
  OPEN_MS = 20_000,
  REST_MS = 500, // after a change, before a look at where the pins stand
  PINS_MS = 3000, // between two such looks: each takes the device a second
  READS = 3 // of a screen that moves: each waits for it to rest

const DUMP = '/data/local/tmp/duckdock-screen.xml'
const KEYS: Record<string, number> = {
  Enter: 66,
  Tab: 61,
  Escape: 111,
  Backspace: 67,
  Delete: 112,
  Space: 62,
  PageUp: 92,
  PageDown: 93,
  End: 123,
  Home: 122,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
}
const GO = { home: 3, back: 4, apps: 187 }
const codeOf = (name: string) =>
  KEYS[name === ' ' ? 'Space' : name]
  ?? (/^[a-z]$/i.test(name)
    ? 29 + name.toLowerCase().charCodeAt(0) - 97
    : /^\d$/.test(name)
      ? 7 + Number(name)
      : undefined)
// Of an input's mods (1 Alt, 2 Ctrl, 4 Meta, 8 Shift): Android's, each with its left key.
const META = [0x12, 0x3000, 0x30000, 0x41]
const metaOf = (mods: number) => META.reduce((n, m, i) => (mods & (1 << i) ? n | m : n), 0)
const MODS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }

const findAdb = () =>
  Bun.which('adb', { PATH: process.env.PATH ?? '' })
  ?? [process.env.ANDROID_HOME, join(userHome(), 'Android/Sdk'), join(userHome(), 'Library/Android/sdk')]
    .flatMap((d) => (d ? [Bun.which(join(d, 'platform-tools/adb'))] : []))
    .find(Boolean)

export function createAndroidScreens(home: string): DevicePort {
  const jar = createJar(home),
    open = new Set<Screen>(),
    shared: Reach = new Map()
  return {
    async list() {
      const exe = findAdb()
      if (!exe) return []
      const r = await runFile([exe, 'devices', '-l'], { timeoutMs: 10_000 })
      // adb finds an emulator by its port on its own, and lists one that it was told to connect to twice
      const twice = (serial: string) => {
        const n = /^emulator-(\d+)$/.exec(serial)?.[1]
        return !!n && new RegExp(`^(127\\.0\\.0\\.1|localhost):${Number(n) + 1}\\s+device\\b`, 'm').test(r.stdout)
      }
      return r.stdout.split('\n').flatMap((l) => {
        const m = /^(\S+)\s+device\b(.*)/.exec(l),
          model = m && /\bmodel:(\S+)/.exec(m[2]!)?.[1]?.replaceAll('_', ' ')
        return m && !twice(m[1]!) ? [{ id: ID + m[1]!, name: model ?? m[1]!, serial: m[1]! }] : []
      })
    },
    async open(_project, _size, _url, device = '') {
      const exe = findAdb(),
        serial = device.slice(ID.length)
      if (!exe || !device.startsWith(ID) || !serial) throw new HostError('absent', `no device ${device}`)
      const s = await createScreen({ exe, serial, home, jar: await jar(), shared })
      open.add(s)
      void s.closed.then(() => open.delete(s))
      return s
    },
    clear: async () => {},
    sweep() {},
    stop: () => open.forEach((s) => s.close()),
  }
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

// By «serial port»: how many screens use a port that the device reaches this host by. One that was there is not duckdock's.
type Reach = Map<string, number>

// By serial: the last read of its elements. A device does one at a time, whoever asks.
const reads = new Map<string, Promise<unknown>>()

async function createScreen(o: {
  exe: string
  serial: string
  home: string
  jar: string
  shared: Reach
}): Promise<Screen> {
  const a: Adb = createAdb(o.exe, o.serial),
    // the last one: an override comes after the device's own
    density = Number((await a.shell('wm density')).match(/\d+/g)?.at(-1) ?? 160) / 160,
    real = Math.max(...((await a.shell('wm size')).match(/\d+x\d+/g)?.at(-1) ?? '0').split('x').map(Number))
  const views = new Set<Viewer>(),
    ended = Promise.withResolvers<void>(),
    sized = Promise.withResolvers<void>(),
    ports = new Set<number>() // of o.shared
  let state: ScreenState | undefined,
    app = { pkg: '', title: '' },
    ratio = density, // of the video's pixels to the picture's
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
        server.again()
        clearTimeout(again)
        again = setTimeout(askKey, KEY_LATE_MS) // a starting encoder may miss the word, and a still screen sends nothing
      },
      Math.max(0, askedAt + KEY_MS - Date.now()),
    )
  }
  const shot = async (quality: number) => {
    const png = await a.bytes('screencap -p')
    if (!png.length || !state) return
    return new Bun.Image(png).resize(state.width, state.height).jpeg({ quality }).bytes()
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
    void shot(70)
      .then((b) => b && views.has(v) && v.out(SCREEN_FRAME.jpeg, b))
      .catch(() => {}) // the next picture comes
      .finally(() => ((v.busy = false), pump(v)))
  }

  const foreground = async () => {
    const m = /ResumedActivity[:=].*?\su\d+\s([\w.]+)\/(\S+)/.exec(await a.shell('dumpsys activity activities'))
    if (m) app = { pkg: m[1]!, title: m[2]!.replace(/}$/, '').split('.').at(-1)! }
    told({ url: `app://${app.pkg}`, title: app.title })
  }
  const changed = () => {
    looking ??= setTimeout(() => {
      void foreground()
        .catch(() => {})
        .finally(() => (looking = undefined))
    }, APP_MS)
  }

  const server = await startScrcpy({
    ...o,
    a,
    size(width, height, codec) {
      // scrcpy made a large screen's picture smaller: it is the same size in the page's pixels
      ratio = density * (real ? Math.max(width, height) / real : 1)
      const size = { width: Math.round(width / ratio), height: Math.round(height / ratio), codec }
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
    packet({ key, data }) {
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
      changedAt = Date.now()
      follow()
      if (views.size) changed()
    },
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
    for (const p of ports) {
      const key = `${o.serial} ${p}`,
        left = o.shared.get(key)! - 1
      if (left) o.shared.set(key, left)
      else {
        o.shared.delete(key)
        void a.adb(['reverse', '--remove', `tcp:${p}`]).catch(() => {})
      }
    }
  }
  void ended.promise.then(lost)

  // The log of the app that shows, and of no other: a phone's log tells much of its human.
  const logs = async (): Promise<ScreenLog[]> => {
    const pid = (await a.shell(`pidof -s ${quote(app.pkg)}`).catch(() => '')).trim()
    if (!/^\d+$/.test(pid)) return []
    const kinds: Record<string, ScreenLog['kind']> = { E: 'error', F: 'error', W: 'warning' }
    return (await a.shell(`logcat -d -v tag -t ${LOG_LINES} --pid=${pid}`)).split('\n').flatMap((l) => {
      const m = /^([VDIWEF])\/(.*)/.exec(l)
      return m ? [{ kind: kinds[m[1]!] ?? 'log', text: m[2]!.slice(0, 2 * LOG_MAX) }] : []
    })
  }
  const cut = (l: ScreenLog) => ({ ...l, text: l.text.slice(0, LOG_MAX) })
  const tellLogs = async () => {
    if (![...views].some((v) => v.logs)) return
    const lines = (await logs()).map(cut),
      now = JSON.stringify(lines)
    const x = json({ errors: lines.filter((l) => l.kind === 'error').length, lines, all: true })
    for (const v of views) if (v.logs && v.said !== now && v.room()) ((v.said = now), v.out(SCREEN_FRAME.logs, x))
  }
  const logging = setInterval(() => void tellLogs().catch(() => {}), LOGS_MS)

  let pressed: { x: number; y: number } | undefined
  const press = (code: number, meta = 0) => {
    server.key(true, code, meta)
    server.key(false, code, meta)
  }
  const act = (x: ScreenAct) => {
    switch (x.do) {
      case 'pointer':
        if (x.type === 'down' ? pressed : !pressed) return // a finger touches nothing between two taps
        stirred()
        pressed = x.type === 'down' || x.type === 'move' ? { x: x.x, y: x.y } : undefined
        return server.touch(x.type, x.x * ratio, x.y * ratio)
      case 'wheel':
        stirred()
        return server.wheel(x.x * ratio, x.y * ratio, -x.dx / 100, -x.dy / 100)
      case 'key': {
        stirred()
        const code = codeOf(x.key)
        // what types a character goes as text: a key's place differs between keyboards
        if (x.text && [...x.key].length === 1 && !((x.mods ?? 0) & ~8))
          return x.type === 'down' ? server.type(x.text) : undefined
        return code === undefined ? undefined : server.key(x.type === 'down', code, metaOf(x.mods ?? 0))
      }
      case 'text':
        stirred()
        return server.type(x.text)
      case 'go':
        stirred()
        return x.to === 'forward' || x.to === 'reload' ? undefined : press(GO[x.to])
      case 'open':
        return void openUrl(x.url).catch(() => {})
      case 'size': // the device's own
    }
  }
  const started = async (intent: string) => {
    stirred()
    const r = await a.shell(`am start -W ${intent} 2>&1`, OPEN_MS)
    stirred()
    const why = /^Error.*$/m.exec(r)?.[0]
    if (why) throw new Error(`the device did not open it: ${why.slice(0, 200)}`)
  }
  async function openUrl(url: string) {
    const u = new URL(url),
      port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
    // localhost is this host, as on every screen. A device lets nobody take a port below 1024.
    if (/^(localhost|127\.0\.0\.1)$/.test(u.hostname) && port >= 1024 && !ports.has(port)) {
      const key = `${o.serial} ${port}`,
        there = new RegExp(`\\stcp:${port}\\s`).test(await a.adb(['reverse', '--list']))
      if (!there) await a.adb(['reverse', `tcp:${port}`, `tcp:${port}`])
      if (over) {
        if (!there) void a.adb(['reverse', '--remove', `tcp:${port}`]).catch(() => {})
        throw new Error('the device is gone')
      }
      if ((!there || o.shared.has(key)) && !ports.has(port)) {
        o.shared.set(key, (o.shared.get(key) ?? 0) + 1)
        ports.add(port)
      }
    }
    await started(`-a android.intent.action.VIEW -d ${quote(u.href)}`)
  }

  const dump = async () => {
    // through a file: the dump has no other way out on every version. It holds the screen's words, so it goes at once.
    for (let i = 0; i < READS; i++) {
      const xml = await a.shell(`uiautomator dump ${DUMP} >/dev/null 2>&1; cat ${DUMP} 2>/dev/null; rm -f ${DUMP}`)
      if (xml.includes('<hierarchy')) return readDump(xml)
    }
    throw new Error('the screen keeps moving, so its elements do not read now: try again')
  }
  const read = () => {
    const mine = (reads.get(o.serial) ?? Promise.resolve()).then(async () => {
      if (over) throw new Error('the device is gone')
      const n = acts,
        from = Date.now(),
        nodes = await dump()
      seen = n === acts ? { nodes, from } : undefined
      return nodes
    })
    reads.set(
      o.serial,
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
    return n === acts ? pinAt(nodes, p, { width: state!.width, height: state!.height, density }, app.pkg) : undefined
  }
  const place = (v: Viewer, nodes: DumpNode[]) => {
    const told = JSON.stringify(placesOf(nodes, v.pins, density, app.pkg))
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
  const screenOf = (p: { x: number; y: number }) => ({ x: p.x / density, y: p.y / density })
  await within(Promise.race([sized.promise, ended.promise]), OPEN_MS, () => undefined)
  if (!state) {
    server.end()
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
    target: ({ ref, x, y }) =>
      refs.target({
        ...(ref !== undefined && { ref }),
        ...(x !== undefined && y !== undefined && { px: { x: x * density, y: y * density } }),
      }),
    shot: () => shot(80),
    async logs(clean) {
      await foreground()
      return clean(await logs()).map(cut)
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
          if (x.ref !== undefined) {
            press(codeOf('a')!, metaOf(MODS.Control!)) // it replaces what the field has
            press(KEYS.Backspace!)
          }
          if (x.text) server.type(x.text)
          return
        case 'key': {
          if (x.key === undefined) throw new Error('key: give key')
          const parts = x.key.split('+'),
            name = parts.pop()!,
            code = codeOf(name)
          if (code === undefined || parts.some((m) => !MODS[m]))
            throw new Error(
              `key: no key ${JSON.stringify(x.key)}; name one as Enter, Escape, ArrowDown, a or Control+a`,
            )
          go()
          stirred()
          return press(code, metaOf(parts.reduce((n, m) => n | MODS[m]!, 0)))
        }
        case 'scroll':
          if (x.dy === undefined) throw new Error('scroll: give dy')
          const mid = p ?? { x: state!.width / 2, y: state!.height / 2 }
          go(mid)
          act({ do: 'wheel', ...mid, dx: 0, dy: x.dy, mods: 0 })
      }
    },
    open: openUrl,
    async start(app) {
      const to = (
        await a.shell(`cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${quote(app)}`)
      )
        .trim()
        .split('\n')
        .at(-1)!
      if (!to.includes('/')) throw new Error(`the device has no app ${app}`)
      await started(`-n ${quote(to)}`)
    },
    async settled(): Promise<ScreenPage> {
      await Bun.sleep(SHOWS_MS)
      await within(foreground(), OPEN_MS, () => undefined)
      const { url, title, loading, width, height, touch, device } = state!
      return { url, title, loading, width, height, touch, device }
    },
    url: () => '',
    close: () => server.end(),
    closed: ended.promise,
  }
}
