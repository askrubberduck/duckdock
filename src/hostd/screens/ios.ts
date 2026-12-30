// A workspace's screen as an iOS simulator that runs on this Mac (ScreenPort). simctl lists it, opens addresses and apps
// and reads the log. The picture, the input and the elements go through serve-sim's addon (Apache-2.0), in a process of
// its own (screens/sim-helper.ts) behind a pipe: no server and no port.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { self } from '../../node/bridge.ts'
import { exitOf, pipeWrite, runFile } from '../../node/proc.ts'
import { HostError, type ScreenLog, SCREEN_LOG_MAX } from '../../protocol.ts'
import { kept } from '../download.ts'
import { createDeviceScreen, LOG_LINES, OPEN_MS } from './device.ts'
import { readSimNodes } from './ios-tree.ts'
import type { DevicePort, Screen } from './screens.ts'
import { SIM_FRAME, type SimAsk, type SimFront, type SimNode } from './sim-helper.ts'

const VERSION = '0.1.50'
export const simRelease = {
  url: `https://registry.npmjs.org/serve-sim/-/serve-sim-${VERSION}.tgz`,
  sha256: 'a87a73d9435fd2dd7a245779bba6842491d6b03f0390ae3ce3180c368fe6f7f0',
}
const ADDON = 'package/dist/native/serve-sim-native.node'
const ID = 'ios:',
  THERE_MS = 10_000, // between two looks at whether the simulator still runs
  ANSWER_MS = 20_000,
  LOG_SPAN = '1m'

// USB's numbers of the keys: a US keyboard's.
const KEYS: Record<string, number> = {
  Enter: 40,
  Escape: 41,
  Backspace: 42,
  Tab: 43,
  Space: 44,
  Home: 74,
  PageUp: 75,
  Delete: 76,
  End: 77,
  PageDown: 78,
  ArrowRight: 79,
  ArrowLeft: 80,
  ArrowDown: 81,
  ArrowUp: 82,
}
const PLAIN = "-=[]\\ ;'`,./",
  SHIFTED = '_+{}| :"~<>?',
  DIGITS = ')!@#$%^&*('
const SHIFT = 8,
  COMMAND = 4
const MODS = [226, 224, 227, 225] // Alt, Ctrl, Command, Shift: an input's mods, bit by bit
function keyOf(name: string): { usage: number; mods: number } | undefined {
  const at = (usage: number, mods = 0) => ({ usage, mods })
  if (name === ' ' || name === '\n') return at(KEYS[name === ' ' ? 'Space' : 'Enter']!)
  if (KEYS[name]) return at(KEYS[name])
  if (/^[a-z]$/i.test(name)) return at(name.toLowerCase().charCodeAt(0) - 93, /[A-Z]/.test(name) ? SHIFT : 0)
  if (/^\d$/.test(name)) return at(name === '0' ? 39 : 29 + Number(name))
  if (name.length !== 1) return
  const digit = DIGITS.indexOf(name)
  if (digit >= 0) return at(digit ? 29 + digit : 39, SHIFT)
  const i = Math.max(PLAIN.indexOf(name), SHIFTED.indexOf(name))
  // 50 is no key of a US keyboard
  return i < 0 ? undefined : at(45 + i, PLAIN[i] === name ? 0 : SHIFT)
}

// By its path: /usr/bin/xcrun would ask the human to install Xcode on a Mac without it.
async function findSimctl() {
  if (process.platform !== 'darwin') return
  const dir = process.env.DEVELOPER_DIR || (await runFile(['xcode-select', '-p'], { timeoutMs: 5000 })).stdout.trim(),
    exe = join(dir, 'usr/bin/simctl')
  return dir && existsSync(exe) ? exe : undefined
}
type Booted = { udid: string; name: string; system: string }
async function booted(simctl: string): Promise<Booted[] | undefined> {
  const r = await runFile([simctl, 'list', 'devices', 'booted', '-j'], { timeoutMs: 10_000 })
  if (r.code !== 0) return
  const { devices } = JSON.parse(r.stdout) as { devices: Record<string, { udid: string; name: string }[]> }
  return Object.entries(devices).flatMap(([runtime, list]) => {
    const [, system, version] = /SimRuntime\.(iOS)-(.+)$/.exec(runtime) ?? []
    return system ? list.map(({ udid, name }) => ({ udid, name, system: `iOS ${version!.replaceAll('-', '.')}` })) : []
  })
}

export function createIosScreens(home: string): DevicePort {
  const open = new Set<Screen>()
  const addon = kept({
    home,
    name: 'serve-sim',
    version: `${VERSION}.node`,
    release: simRelease,
    maxBytes: 16 << 20,
    what: 'the simulator helper',
    async unpack(from, to) {
      const r = await runFile(['sh', '-c', 'tar -xzOf "$1" "$2" > "$3"', 'sh', from, ADDON, to], { timeoutMs: 30_000 })
      if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 200) || 'tar failed')
    },
  })
  return {
    async list() {
      const simctl = await findSimctl()
      return ((simctl && (await booted(simctl))) || []).map((d) => ({
        id: ID + d.udid,
        name: d.name,
        serial: d.system,
      }))
    },
    async open(_project, _size, _url, device = '') {
      const simctl = await findSimctl(),
        udid = device.slice(ID.length)
      if (!simctl || !device.startsWith(ID) || !(await booted(simctl))?.some((d) => d.udid === udid))
        throw new HostError('absent', `no simulator ${device} runs`)
      const s = await createScreen({ simctl, udid, addon: await addon() })
      open.add(s)
      void s.closed.then(() => open.delete(s))
      return s
    },
    clear: async () => {},
    sweep() {},
    stop: () => open.forEach((s) => s.close()),
  }
}

const START = Buffer.from([0, 0, 0, 1])
// AVCC as annex B: each unit's length gives way to a start code.
function annexB(b: Buffer) {
  const units: Buffer[] = []
  for (let at = 0; at + 4 <= b.length;) {
    const to = at + 4 + b.readUInt32BE(at)
    units.push(START, b.subarray(at + 4, to))
    at = to
  }
  return Buffer.concat(units)
}
// An avcC: the decoder's name of the stream, and its parameter sets.
function avcConfig(b: Buffer) {
  const units: Buffer[] = []
  let at = 5
  for (const mask of [0x1f, 0xff])
    for (let n = b[at++]! & mask; n > 0; n--) {
      const to = at + 2 + b.readUInt16BE(at)
      units.push(START, b.subarray(at + 2, to))
      at = to
    }
  return { codec: `avc1.${b.subarray(1, 4).toString('hex')}`, sets: Buffer.concat(units) }
}

async function createScreen({ simctl, udid, addon }: { simctl: string; udid: string; addon: string }): Promise<Screen> {
  const sim = (args: string[], o: { stdin?: string; timeoutMs?: number } = {}) =>
    runFile([simctl, ...args], { timeoutMs: OPEN_MS, env: { LC_ALL: 'en_US.UTF-8' }, ...o }) // pbcopy reads by it
  const scale = Number((await sim(['getenv', udid, 'SIMULATOR_MAINSCREEN_SCALE'])).stdout) || 2
  return createDeviceScreen(`${ID}${udid}`, async ({ size, packet, stirred, gone }) => {
    const p = Bun.spawn([...self(), 'hostd', '--sim', addon, udid], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
    const tell = (a: SimAsk) => void pipeWrite(p, `${JSON.stringify(a)}\n`)
    const waits = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>()
    let asked = 0,
      width = 1, // of the picture
      height = 1,
      sets: Buffer = Buffer.alloc(0),
      over = false
    const ask = <T>(what: 'front' | 'dump' | 'shot') => {
      const n = ++asked
      return new Promise<T>((done, fail) => {
        if (over) return fail(new Error('the simulator is gone'))
        const late = setTimeout(() => settle(n, undefined, 'the simulator does not answer'), ANSWER_MS)
        waits.set(n, {
          done: (v) => (clearTimeout(late), done(v as T)),
          fail: (e) => (clearTimeout(late), fail(e)),
        })
        tell({ do: what, n })
      })
    }
    const settle = (n: number, value: unknown, error?: string) => {
      const w = waits.get(n)
      waits.delete(n)
      if (error === undefined) w?.done(value)
      else w?.fail(new Error(error))
    }
    const on = (kind: number, b: Buffer) => {
      switch (kind) {
        case SIM_FRAME.size: {
          const px = JSON.parse(b.toString()) as { width: number; height: number }
          width = Math.round(px.width / scale)
          height = Math.round(px.height / scale)
          return
        }
        case SIM_FRAME.config: {
          const c = avcConfig(b)
          sets = c.sets
          return size(width, height, c.codec)
        }
        case SIM_FRAME.key:
        case SIM_FRAME.delta: {
          const key = kind === SIM_FRAME.key,
            data = annexB(b.subarray(1))
          return packet({ key, data: key ? Buffer.concat([sets, data]) : data }, b[0] === 1)
        }
        case SIM_FRAME.answer: {
          const a = JSON.parse(b.toString()) as { n: number; value?: unknown; error?: string }
          return settle(a.n, a.value, a.error)
        }
        case SIM_FRAME.shot:
          return settle(b.readUInt32BE(0), b.subarray(4))
      }
    }
    const end = () => p.kill('SIGKILL') // Apple's code in it may hang
    void (async () => {
      let rest: Buffer = Buffer.alloc(0)
      try {
        for await (const chunk of p.stdout) {
          rest = rest.length ? Buffer.concat([rest, chunk]) : Buffer.from(chunk)
          for (let end; rest.length >= 5 && (end = 4 + rest.readUInt32BE(0)) <= rest.length; rest = rest.subarray(end))
            on(rest[4]!, rest.subarray(5, end))
        }
      } catch {} // cut
      end()
      gone()
    })()
    void exitOf(p).then(gone) // Bun can lose the end of its output
    // A simulator that shuts down leaves its last picture: nothing else tells.
    const there = setInterval(async () => {
      const list = await booted(simctl).catch(() => undefined)
      if (list && !list.some((d) => d.udid === udid)) end()
    }, THERE_MS)

    // One input after another: a paste takes a while, and a tap after it comes after it.
    let turn = Promise.resolve()
    const inTurn = (f: () => void | Promise<void>): Promise<void> => {
      const mine = turn.then(f)
      turn = mine.catch(() => {})
      return mine
    }
    const send = (a: SimAsk) => void inTurn(() => tell(a))
    const held = new Map<number, number>() // the modifiers that each key went down with: they go up with it
    const chord = (usage: number, mods: number) => {
      const held = MODS.filter((_, i) => mods & (1 << i))
      return {
        down: [...held, usage].map((u) => [true, u] as [boolean, number]),
        up: [usage, ...held.toReversed()].map((u) => [false, u] as [boolean, number]),
      }
    }
    const press = (usage: number, mods = 0) => {
      const { down, up } = chord(usage, mods)
      tell({ do: 'keys', keys: [...down, ...up] })
    }
    const ran = async (args: string[], what: string) => {
      stirred()
      const r = await sim(args)
      stirred()
      if (r.code !== 0) throw new Error(`the simulator did not open ${what}: ${r.stderr.trim().slice(0, 200)}`)
    }
    const front = () => ask<SimFront>('front')
    let reading: { pkg: string; lines: Promise<ScreenLog[]> } | undefined
    return {
      units: 1,
      tellsFocus: false,
      again: () => tell({ do: 'again' }),
      async shot(to, quality) {
        const b = await ask<Buffer>('shot')
        return b?.length ? new Bun.Image(b).resize(to.width, to.height).jpeg({ quality }).bytes() : undefined
      },
      async app() {
        const { bundleId } = await front()
        return { pkg: bundleId, title: bundleId.split('.').at(-1)! }
      },
      logs(pkg) {
        if (reading?.pkg === pkg) return reading.lines
        const read = async () => {
          const { bundleId, pid } = await front()
          if (!pid || bundleId !== pkg) return []
          // the system's libraries write a thousand lines a minute into each app's log
          const which = `processID == ${Number(pid)} AND eventType == logEvent AND NOT subsystem BEGINSWITH "com.apple."`
          const r = await sim(['spawn', udid, 'log', 'show', '--last', LOG_SPAN, '--style', 'ndjson', '--predicate', which]) // prettier-ignore
          if (r.code !== 0) throw new Error("the simulator's log does not read now")
          return readLog(r.stdout)
        }
        const mine = {
          pkg,
          lines: read().finally(() => {
            if (reading === mine) reading = undefined
          }),
        }
        reading = mine
        return mine.lines
      },
      async dump() {
        const { front, nodes } = await ask<{ front: SimFront; nodes: SimNode[] }>('dump')
        const all = nodes[0]?.frame
        // Its picture stays upright when it is turned, and the elements' places do not: an act would hit another one.
        if (all && all.width > all.height !== width > height)
          throw new Error('the simulator is turned on its side: turn it upright first')
        return readSimNodes(nodes, front.bundleId)
      },
      touch: (type, at) =>
        send({ do: 'touch', type: type === 'cancel' ? 'up' : type, x: at.x / width, y: at.y / height }),
      wheel: (at, dx, dy) => send({ do: 'wheel', x: at.x / width, y: at.y / height, dx: dx / width, dy: dy / height }),
      knows: (key) => !!keyOf(key),
      key(down, name, mods) {
        const k = keyOf(name)
        if (!k) return
        const by = down ? mods | k.mods : (held.get(k.usage) ?? 0)
        if (down) held.set(k.usage, by)
        else held.delete(k.usage)
        send({ do: 'keys', keys: chord(k.usage, by)[down ? 'down' : 'up'] })
      },
      type(text, byKey) {
        // The simulator reads a key by the keyboard that is on there, so any other text goes through its clipboard.
        const k = byKey ? keyOf(text) : undefined
        return inTurn(async () => {
          if (k) return press(k.usage, k.mods)
          if ((await sim(['pbcopy', udid], { stdin: text })).code !== 0)
            throw new Error('the simulator did not take the text')
          press(keyOf('v')!.usage, COMMAND)
        })
      },
      clear: () =>
        void inTurn(() => {
          press(keyOf('a')!.usage, COMMAND)
          press(KEYS.Backspace!)
        }),
      go: (to) => send({ do: 'go', to }),
      open: (url) => ran(['openurl', udid, new URL(url).href], 'it'),
      start: (app) => ran(['launch', udid, app], app),
      end,
      lost() {
        over = true
        clearInterval(there)
        for (const n of waits.keys()) settle(n, undefined, 'the simulator is gone')
      },
    }
  })
}

const KINDS: Record<string, ScreenLog['kind']> = { Error: 'error', Fault: 'error' }
function readLog(ndjson: string): ScreenLog[] {
  return ndjson
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .flatMap((l) => {
      const x = JSON.parse(l) as { eventMessage?: string; messageType?: string } // its last line only counts them
      return x.eventMessage
        ? [{ kind: KINDS[x.messageType ?? ''] ?? 'log', text: x.eventMessage.slice(0, 2 * SCREEN_LOG_MAX) }]
        : []
    })
    .slice(-LOG_LINES)
}
