// The page's end of `serve --rtc` (serve/rtc.ts, rtc-wire.ts): a machine it knows from its QR, asked and connected to over
// WebRTC. Browser-safe. RtcSocket is as much of a WebSocket as ws.ts uses.
import type { RtcAsk } from '../serve-schema.ts'
import { BIN, control, CTL, FIN, machineAnswer, piece, PIECE, SCREEN_CHANNEL, type Told, Z } from '../serve/rtc-wire.ts'

export type Machine = { fingerprint: string; port: number; addrs: string[] }

const OPEN_MS = 10_000 // for the channel to open, and for each answer; as the machine gives a page (rtc.ts loginMs)
const HIGH = 1 << 20 // what the channel holds before more is given to it

// lost: called once the connection is gone, unless closed from here.
type Link = {
  ask(m: RtcAsk): Promise<Told>
  ch: RTCDataChannel
  lossy(take: (b: ArrayBuffer) => void): void // opens SCREEN_CHANNEL
  close(): void
  lost: () => void
}
async function link(m: Machine): Promise<Link> {
  const pc = new RTCPeerConnection(),
    ch = pc.createDataChannel('duckdock')
  ch.binaryType = 'arraybuffer'
  const waiting: ((t: Told | Error) => void)[] = []
  const gone = (e = new Error('the machine closed the connection')) => waiting.splice(0).forEach((f) => f(e))
  const close = () => (pc.close(), gone())
  try {
    await pc.setLocalDescription(await pc.createOffer())
    await pc.setRemoteDescription({ type: 'answer', sdp: machineAnswer(pc.localDescription!.sdp, m) })
    await new Promise<void>((ok, no) => {
      const late = setTimeout(() => no(new Error('no answer from the machine')), OPEN_MS)
      ch.onopen = () => (clearTimeout(late), ok())
      pc.onconnectionstatechange = () =>
        pc.connectionState === 'failed' && (clearTimeout(late), no(new Error('cannot connect to the machine')))
    })
  } catch (e) {
    pc.close()
    throw e
  }
  ch.onmessage = (e) => {
    const b = new Uint8Array(e.data as ArrayBuffer)
    if (b[0]! & CTL) waiting.shift()?.(JSON.parse(new TextDecoder().decode(b.subarray(1))) as Told)
  }
  const l: Link = {
    ch,
    close,
    lost: () => {},
    lossy(take) {
      const x = pc.createDataChannel(SCREEN_CHANNEL, { ordered: false, maxRetransmits: 0 })
      x.binaryType = 'arraybuffer'
      x.onmessage = (e) => take((e.data as ArrayBuffer).slice(1)) // its flags: each is one whole message
    },
    ask: (q) =>
      new Promise((ok, no) => {
        if (ch.readyState !== 'open') return no(new Error('the machine closed the connection'))
        const late = setTimeout(() => (close(), no(new Error('no answer from the machine'))), OPEN_MS)
        waiting.push((t) => (clearTimeout(late), t instanceof Error ? no(t) : ok(t)))
        ch.send(control(q))
      }),
  }
  const lost = () => (close(), l.lost())
  ch.onclose = lost
  // disconnected too: a phone that woke or changed its network is back sooner on a new connection than on this one.
  pc.onconnectionstatechange = () => /^(disconnected|failed)$/.test(pc.connectionState) && lost()
  return l
}

// One question on a connection of its own.
export async function askMachine(m: Machine, q: RtcAsk): Promise<Told> {
  const l = await link(m)
  try {
    return await l.ask(q)
  } finally {
    l.close()
  }
}

export interface SocketLike {
  binaryType: BinaryType
  onopen: ((e: Event) => void) | null
  onmessage: ((e: MessageEvent) => void) | null
  onclose: ((e: CloseEvent) => void) | null
  send(data: string): void
  close(): void
}

// A message as the machine sent it. A compressed one lacks its end (RFC 7692, 7.2.2): the sync flush's last bytes, then
// an empty last block, without which DecompressionStream reports it cut.
const END = new Uint8Array([0, 0, 255, 255, 1, 0, 0, 255, 255])
async function inflate(b: Uint8Array<ArrayBuffer>) {
  const s = new Blob([b, END]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(s).arrayBuffer())
}

// The panel's socket. told: what the machine says as it opens (its version and addresses now).
export function rtcSocket(m: Machine, token: string, told: (t: Extract<Told, { op: 'open' }>) => void): SocketLike {
  let l: Link | undefined,
    ended = false
  const out: Uint8Array<ArrayBuffer>[] = []
  const end = (code: number, reason = '') => {
    if (ended) return
    ended = true
    l?.close()
    s.onclose?.(new CloseEvent('close', { code, reason }))
  }
  const pump = () => {
    while (out.length && l?.ch.readyState === 'open' && l.ch.bufferedAmount < HIGH) l.ch.send(out.shift()!)
  }
  const s: SocketLike = {
    binaryType: 'arraybuffer',
    onopen: null,
    onmessage: null,
    onclose: null,
    send(data) {
      const b = new TextEncoder().encode(data)
      for (let i = 0; i === 0 || i < b.length; i += PIECE)
        out.push(piece(i + PIECE >= b.length ? FIN : 0, b.subarray(i, i + PIECE)))
      pump()
    },
    close: () => end(1000),
  }
  let parts: Uint8Array[] = []
  // Messages and the close are told in the order they came: a compressed one takes a while.
  let turn = Promise.resolve()
  const next = (fn: () => void | Promise<void>) => void (turn = turn.then(fn).catch(reportError))
  const onPiece = (e: MessageEvent) => {
    const b = new Uint8Array(e.data as ArrayBuffer),
      flags = b[0]!
    if (flags & CTL) {
      const t = JSON.parse(new TextDecoder().decode(b.subarray(1))) as Told
      return t.op === 'close' ? next(() => end(t.code, t.reason)) : undefined
    }
    parts.push(b.subarray(1))
    if (!(flags & FIN)) return
    const whole = new Uint8Array(parts.reduce((n, x) => n + x.length, 0))
    let at = 0
    for (const x of parts) (whole.set(x, at), (at += x.length))
    parts = []
    next(async () => {
      const b = flags & Z ? await inflate(whole).catch(() => end(1006)) : whole
      if (!b || ended) return
      s.onmessage?.(new MessageEvent('message', { data: flags & BIN ? b.buffer : new TextDecoder().decode(b) }))
    })
  }
  void link(m).then(
    async (x) => {
      if (ended) return x.close()
      l = x
      // The panel's first frames follow the answer at once: taken from here on.
      const first = x.ch.onmessage!
      x.ch.onmessage = (e) => {
        const b = new Uint8Array(e.data as ArrayBuffer)
        if (b[0]! & CTL && !opened) first.call(x.ch, e)
        else onPiece(e)
      }
      let opened = false
      x.ch.bufferedAmountLowThreshold = HIGH / 4
      x.ch.onbufferedamountlow = pump
      x.lost = () => end(1006)
      const t = await x.ask({ op: 'open', token, z: 'DecompressionStream' in globalThis }).catch(() => undefined)
      opened = true
      if (t?.op !== 'open') return end(t?.op === 'close' ? t.code : 1006)
      told(t)
      x.lossy((data) => ended || s.onmessage?.(new MessageEvent('message', { data })))
      s.onopen?.(new Event('open'))
    },
    () => end(1006),
  )
  return s
}
