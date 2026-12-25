// scrcpy-server on an Android device (Apache-2.0): its screen as H.264 and its input, over adb. One exact version: the
// protocol changes with each. No port of ours: adb forwards a socket file.
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'

import { download } from './download.ts'
import { runFile, within } from './proc.ts'

const VERSION = '5.2'
export const scrcpyRelease = {
  url: `https://github.com/Genymobile/scrcpy/releases/download/v${VERSION}/scrcpy-server-v${VERSION}`,
  sha256: '24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56',
}
const DOWNLOAD_MS = 60_000,
  START_MS = 15_000,
  ADB_MS = 20_000
export const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'` // for the device's shell

export function createAdb(exe: string, serial: string) {
  const adb = async (args: string[], timeoutMs = ADB_MS) => {
    const r = await runFile([exe, '-s', serial, ...args], { timeoutMs })
    if (r.code !== 0) throw new Error(`adb: ${(r.stderr.trim() || r.stdout.trim()).slice(0, 300) || 'no answer'}`)
    return r.stdout
  }
  return {
    adb,
    shell: (cmd: string, timeoutMs?: number) => adb(['shell', cmd], timeoutMs),
    async bytes(cmd: string) {
      const p = Bun.spawn([exe, '-s', serial, 'exec-out', cmd], { stdout: 'pipe', stderr: 'ignore', timeout: ADB_MS })
      return new Uint8Array(await new Response(p.stdout).arrayBuffer())
    },
  }
}
export type Adb = ReturnType<typeof createAdb>

// The server's file on this host, from its official release.
export function createJar(home: string) {
  const file = join(home, 'scrcpy', VERSION)
  let getting: Promise<string> | undefined
  return () => {
    if (existsSync(file)) return Promise.resolve(file)
    return (getting ??= (async () => {
      const to = join(home, 'tmp', `scrcpy-${randomInt(2 ** 32)}`)
      for (const d of ['tmp', 'scrcpy']) mkdirSync(join(home, d), { recursive: true })
      try {
        await download(scrcpyRelease.url, {
          ...scrcpyRelease,
          to,
          maxBytes: 8 << 20,
          signal: AbortSignal.timeout(DOWNLOAD_MS),
        })
        renameSync(to, file)
        return file
      } catch (e) {
        throw new Error(`scrcpy-server did not install: ${e instanceof Error ? e.message : String(e)}`)
      } finally {
        rmSync(to, { force: true })
        getting = undefined
      }
    })())
  }
}

const connected = (path: string) =>
  new Promise<Socket>((done, fail) => {
    const s = connect(path)
    s.once('connect', () => done(s))
    s.once('error', fail)
  })
// adb takes a connection though nobody listens on the device yet, and ends it: the server's first byte says it is there.
async function answered(path: string, still: () => boolean): Promise<{ s: Socket; rest: Buffer }> {
  for (const end = Date.now() + START_MS; still() && Date.now() < end; await Bun.sleep(50)) {
    const s = await connected(path).catch(() => undefined)
    const said = new Promise<Buffer | undefined>((r) => {
      if (!s) return r(undefined)
      s.once('data', (b: Buffer) => (s.pause(), r(b)))
      s.once('close', () => r(undefined))
      s.on('error', () => r(undefined))
    })
    const rest = await within(said, end - Date.now(), () => undefined)
    if (s && rest) return { s, rest: rest.subarray(1) }
    s?.destroy()
  }
  throw new Error('scrcpy-server does not start on the device')
}

export interface Packet {
  key: boolean
  data: Uint8Array // annex B; a key's with its parameter sets before it
}
export async function startScrcpy(o: {
  a: Adb
  exe: string
  serial: string
  jar: string
  home: string
  size(width: number, height: number, codec: string): void // before the first packet, and as it changes
  packet(p: Packet): void
  gone(): void
}) {
  const scid = randomInt(2 ** 31)
      .toString(16)
      .padStart(8, '0'),
    path = join(o.home, 'tmp', `adb-${scid}`), // a hostd's start empties tmp
    there = `/data/local/tmp/duckdock-${scid}.jar`, // of this start alone
    unjar = () => void o.a.shell(`rm -f ${there}`).catch(() => {})
  mkdirSync(join(o.home, 'tmp'), { recursive: true })
  await o.a.adb(['push', o.jar, there])
  // what a hostd that was killed left with adb: its socket files went at the next start
  for (const [, was] of (await o.a.adb(['forward', '--list'])).matchAll(/localfilesystem:(\S+)/g))
    if (was!.startsWith(join(o.home, 'tmp', 'adb-')) && !existsSync(was!))
      await o.a.adb(['forward', '--remove', `localfilesystem:${was}`]).catch(() => {})
  await o.a.adb(['forward', `localfilesystem:${path}`, `localabstract:scrcpy_${scid}`])
  const args = [
    `scid=${scid}`,
    'log_level=error',
    'tunnel_forward=true',
    'audio=false',
    'max_fps=30',
    'max_size=1920',
    'video_bit_rate=4000000',
    'clipboard_autosync=false', // what the human copies on the device stays there
    'send_device_meta=false',
    'cleanup=false',
  ]
  const p = Bun.spawn(
    [
      o.exe,
      '-s',
      o.serial,
      'shell',
      `CLASSPATH=${there} app_process / com.genymobile.scrcpy.Server ${VERSION} ${args.join(' ')}`,
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  )
  let over = false
  const socks: Socket[] = []
  const end = () => {
    if (over) return
    over = true
    for (const s of socks) s.destroy()
    p.kill()
    unjar()
    void o.a.adb(['forward', '--remove', `localfilesystem:${path}`]).catch(() => {})
    rmSync(path, { force: true })
    o.gone()
  }
  void p.exited.then(end)
  try {
    const { s: video, rest } = await answered(path, () => !over)
    socks.push(video)
    unjar() // it is loaded
    const control = await connected(path)
    socks.push(control)
    if (over) throw new Error('scrcpy-server ended')
    control.resume() // its words (a clipboard, an ack) are of no use here
    control.on('error', () => {})
    for (const s of socks) s.on('close', end)

    let buf = rest,
      head = true, // the codec's name comes first
      width = 0,
      height = 0,
      config: Buffer = Buffer.alloc(0)
    const read = (b: Buffer) => {
      buf = buf.length ? Buffer.concat([buf, b]) : b
      if (head) {
        if (buf.length < 4) return
        head = false
        buf = buf.subarray(4)
      }
      while (buf.length >= 12) {
        const flags = buf[0]!
        if (flags & 0x80) {
          width = buf.readUInt32BE(4)
          height = buf.readUInt32BE(8)
          buf = buf.subarray(12)
          continue
        }
        const to = 12 + buf.readUInt32BE(8)
        if (buf.length < to) return
        const data = buf.subarray(12, to)
        buf = buf.subarray(to)
        if (flags & 0x40) {
          config = Buffer.from(data)
          const at = config.indexOf(Buffer.from([0, 0, 1])) + 4 // past the first set's type: the profile and the level
          o.size(width, height, `avc1.${config.subarray(at, at + 3).toString('hex')}`)
        } else {
          const key = !!(flags & 0x20)
          o.packet({ key, data: key ? Buffer.concat([config, data]) : Buffer.from(data) })
        }
      }
    }
    read(Buffer.alloc(0))
    video.on('data', read)
    video.resume()

    const send = (type: number, ...parts: Uint8Array[]) => {
      if (!over) control.write(Buffer.concat([byte(type), ...parts]))
    }
    const byte = (n: number) => Buffer.from([n])
    const int = (n: number) => {
      const b = Buffer.alloc(4)
      b.writeInt32BE(n)
      return b
    }
    const short = (n: number) => {
      const b = Buffer.alloc(2)
      b.writeUInt16BE(n & 0xffff)
      return b
    }
    const place = (x: number, y: number) =>
      Buffer.concat([int(Math.round(x)), int(Math.round(y)), short(width), short(height)])
    const text = (s: string) => {
      const b = Buffer.from(s)
      return Buffer.concat([int(b.length), b])
    }
    const FINGER = Buffer.from('fffffffffffffffe', 'hex') // scrcpy's own pointer id of one finger
    return {
      end,
      // Places are the video's pixels.
      touch: (type: 'down' | 'up' | 'move' | 'cancel', x: number, y: number) =>
        send(
          2,
          byte(['down', 'up', 'move', 'cancel'].indexOf(type)),
          FINGER,
          place(x, y),
          short(type === 'down' || type === 'move' ? 0xffff : 0),
          int(0),
          int(0),
        ),
      // In steps of a mouse's wheel, up to 16.
      wheel: (x: number, y: number, dx: number, dy: number) => {
        const step = (n: number) => short(Math.round((Math.max(-16, Math.min(16, n)) / 16) * 0x7fff))
        send(3, place(x, y), step(dx), step(dy), int(0))
      },
      key: (down: boolean, code: number, meta: number) => send(0, byte(down ? 0 : 1), int(code), int(0), int(meta)),
      type(s: string) {
        // the server types only what a US keyboard has; the rest goes by the device's clipboard
        if (/^[\x20-\x7e\n]*$/.test(s)) for (let i = 0; i < s.length; i += 300) send(1, text(s.slice(i, i + 300)))
        else send(9, Buffer.alloc(8), byte(1), text(s))
      },
      again: () => send(17), // a new key frame
    }
  } catch (e) {
    end()
    throw e
  }
}
export type Scrcpy = Awaited<ReturnType<typeof startScrcpy>>
