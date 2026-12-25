// A workspace's screen as an Android device that adb knows (ScreenPort): an emulator or a phone. The picture and the
// input go through scrcpy.ts, what an agent reads through uiautomator and logcat.
import { join } from 'node:path'

import { HostError, type ScreenLog } from '../protocol.ts'
import { readDump } from './android-tree.ts'
import { runFile, userHome } from './proc.ts'
import { type Adb, createAdb, createJar, quote, startScrcpy } from './scrcpy.ts'
import { createDeviceScreen, LOG_LINES, LOG_MAX, OPEN_MS } from './screen-device.ts'
import type { DevicePort, Screen } from './screens.ts'

const ID = 'android:',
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
const CONTROL = 2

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

// By «serial port»: how many screens use a port that the device reaches this host by. One that was there is not duckdock's.
type Reach = Map<string, number>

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
  return createDeviceScreen(o.serial, async ({ size, packet, stirred, gone }) => {
    const ports = new Set<number>() // of o.shared
    let ratio = density, // of the video's pixels to the picture's
      over = false
    const server = await startScrcpy({
      ...o,
      a,
      size(width, height, codec) {
        // scrcpy made a large screen's picture smaller: it is the same size in the page's pixels
        ratio = density * (real ? Math.max(width, height) / real : 1)
        size(Math.round(width / ratio), Math.round(height / ratio), codec)
      },
      packet,
      gone,
    })
    const press = (code: number, meta = 0) => {
      server.key(true, code, meta)
      server.key(false, code, meta)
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

    return {
      units: density,
      tellsFocus: true,
      again: server.again,
      async shot({ width, height }, quality) {
        const png = await a.bytes('screencap -p')
        return png.length ? new Bun.Image(png).resize(width, height).jpeg({ quality }).bytes() : undefined
      },
      async app() {
        const m = /ResumedActivity[:=].*?\su\d+\s([\w.]+)\/(\S+)/.exec(await a.shell('dumpsys activity activities'))
        return m ? { pkg: m[1]!, title: m[2]!.replace(/}$/, '').split('.').at(-1)! } : undefined
      },
      async logs(pkg) {
        const pid = (await a.shell(`pidof -s ${quote(pkg)}`).catch(() => '')).trim()
        if (!/^\d+$/.test(pid)) return []
        const kinds: Record<string, ScreenLog['kind']> = { E: 'error', F: 'error', W: 'warning' }
        return (await a.shell(`logcat -d -v tag -t ${LOG_LINES} --pid=${pid}`)).split('\n').flatMap((l) => {
          const m = /^([VDIWEF])\/(.*)/.exec(l)
          return m ? [{ kind: kinds[m[1]!] ?? 'log', text: m[2]!.slice(0, 2 * LOG_MAX) }] : []
        })
      },
      async dump() {
        // through a file: the dump has no other way out on every version. It holds the screen's words, so it goes at once.
        for (let i = 0; i < READS; i++) {
          const xml = await a.shell(`uiautomator dump ${DUMP} >/dev/null 2>&1; cat ${DUMP} 2>/dev/null; rm -f ${DUMP}`)
          if (xml.includes('<hierarchy')) return readDump(xml)
        }
        throw new Error('the screen keeps moving, so its elements do not read now: try again')
      },
      touch: (type, at) => server.touch(type, at.x * ratio, at.y * ratio),
      wheel: (at, dx, dy) => server.wheel(at.x * ratio, at.y * ratio, -dx / 100, -dy / 100),
      knows: (key) => codeOf(key) !== undefined,
      key(down, key, mods) {
        const code = codeOf(key)
        if (code !== undefined) server.key(down, code, metaOf(mods))
      },
      type: async (text) => server.type(text),
      clear() {
        press(codeOf('a')!, metaOf(CONTROL))
        press(KEYS.Backspace!)
      },
      go: (to) => press(GO[to]),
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
      end: server.end,
      lost() {
        over = true
        for (const p of ports) {
          const key = `${o.serial} ${p}`,
            left = o.shared.get(key)! - 1
          if (left) o.shared.set(key, left)
          else {
            o.shared.delete(key)
            void a.adb(['reverse', '--remove', `tcp:${p}`]).catch(() => {})
          }
        }
      },
    }
  })
}
