// The page's end of `serve --rtc` (serve/remote/rtc.ts, serve/remote/rtc-wire.ts): a machine it knows from its QR, asked and connected to over
// WebRTC. Browser-safe. RtcSocket is as much of a WebSocket as ws.ts uses.
import type { FromPhone, RelayNo, ToPhone } from '../schema/relay.ts'
import type { RtcAsk } from '../schema/serve.ts'
import { callMac, RELAY_HOST, relayUrl, roomOf, sha256 } from '../serve/remote/relay-wire.ts'
import {
  BIN,
  control,
  CTL,
  FIN,
  machineAnswer,
  piece,
  PIECE,
  SCREEN_CHANNEL,
  type Told,
  Z,
} from '../serve/remote/rtc-wire.ts'

// relay: the host of the meeting service it is on, as far as the page knows.
export type Machine = { fingerprint: string; port: number; addrs: string[]; relay?: string }

const OPEN_MS = 10_000 // for the channel to open, and for each answer; as the machine gives a page (serve/remote/rtc.ts loginMs)
export const FAR = {
  host: RELAY_HOST, // of a machine that names no other
  afterMs: 1000, // its own addresses first: at home nothing goes by the service
  askMs: 5000, // for the service to answer
  ms: 22_000, // then for the channel to open: a phone's network may hold its first packets for 10 s and more
  gatherMs: 2000, // for the page to find the rest of its addresses, after the first
  portMs: 500, // the machine's own requests go out before the page's
  againMs: 1000, // a silent service is asked again: a phone that woke has no network yet
}
// The longest that rtcSocket takes to open or to say why it cannot.
export const RTC_OPEN_MS = 40_000
const HIGH = 1 << 20 // what the channel holds before more is given to it

// lost: called once the connection is gone, unless closed from here.
type Link = {
  ask(m: RtcAsk): Promise<Told>
  ch: RTCDataChannel
  lossy(take: (b: ArrayBuffer) => void): void // opens SCREEN_CHANNEL
  close(): void
  lost: () => void
}
// Why the machine cannot be reached from another network. silent: no word from the service.
export type Why = RelayNo | { why: 'silent' }
export class Away extends Error {
  constructor(readonly reason: Why) {
    super(`cannot connect to the machine: ${reason.why}`)
  }
}

type Way = { pc: RTCPeerConnection; ch: RTCDataChannel }
// The service's word, checked here (no zod in the page): an address goes into the SDP, where a line break could name
// another machine's certificate; a limit goes on the screen. none: not one of ours.
function heard(data: string): ToPhone | undefined {
  try {
    const x = JSON.parse(data) as ToPhone
    if (x.op === 'challenge') return x
    if (x.op === 'turn')
      return /^[\da-f.:]+$/i.test(x.addr.ip) && Number.isInteger(x.addr.port) && Array.isArray(x.iceServers)
        ? x
        : undefined
    if (x.why !== 'limit') return x.why === 'absent' || x.why === 'refused' ? x : undefined
    const l = x.limit
    if (l.of === 'off') return x
    const till = typeof l.until === 'number' && !Number.isNaN(new Date(l.until).getTime())
    return till && (l.of === 'month' || (l.of === 'day' && typeof l.gb === 'number')) ? x : undefined
  } catch {
    return undefined
  }
}
const wait = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))
function way(servers?: RTCIceServer[]): Way {
  const pc = new RTCPeerConnection(servers && { iceServers: servers }),
    ch = pc.createDataChannel('duckdock')
  ch.binaryType = 'arraybuffer'
  return { pc, ch }
}
const opened = ({ pc, ch }: Way, ms: number, over: AbortSignal) =>
  new Promise<void>((ok, no) => {
    const late = setTimeout(() => no(new Error('no answer from the machine')), ms)
    ch.onopen = () => (clearTimeout(late), ok())
    over.addEventListener('abort', () => (clearTimeout(late), no(over.reason)))
    pc.onconnectionstatechange = () =>
      pc.connectionState === 'failed' && (clearTimeout(late), no(new Error('cannot connect to the machine')))
  })

// By the machine's own addresses: home, a VPN.
async function near(m: Machine, open: (w: Way) => void, over: AbortSignal) {
  const w = way()
  open(w)
  await w.pc.setLocalDescription(await w.pc.createOffer())
  await w.pc.setRemoteDescription({ type: 'answer', sdp: machineAnswer(w.pc.localDescription!.sdp, m) })
  await opened(w, OPEN_MS, over)
  return w
}
// By the meeting service: it asks the machine whether it knows this page, then gives keys for TURN. token: none, the page
// is not paired yet.
async function far(m: Machine, token: string | undefined, open: (w: Way) => void, over: AbortSignal) {
  const host = m.relay ?? FAR.host,
    room = await roomOf(m.fingerprint)
  over.throwIfAborted()
  const ws = new WebSocket(relayUrl(host, room, 'phone')),
    say = (x: FromPhone) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(x))
  const late = setTimeout(() => ws.close(), FAR.askMs)
  over.addEventListener('abort', () => ws.close())
  try {
    const turn = await new Promise<Extract<ToPhone, { op: 'turn' }>>((ok, no) => {
      ws.onclose = () => no(new Away({ why: 'silent' }))
      ws.onmessage = async (e) => {
        const x = heard(String(e.data))
        if (!x) return no(new Away({ why: 'silent' }))
        if (x.op === 'turn') return ok(x)
        if (x.op === 'no') return no(new Away(x))
        const key = token ? await sha256(token) : m.fingerprint
        say({ op: 'call', mac: await callMac(key, host, room, x.challenge), fresh: !token })
      }
    })
    clearTimeout(late)
    over.throwIfAborted()
    // Port 53: browsers wait on it for nothing.
    const servers = turn.iceServers
      .map((s) => ({ ...s, urls: [s.urls].flat().filter((u) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length)
    const w = way(servers),
      { pc } = w
    open(w)
    // This page's addresses, for the machine to send to: what it sends first opens its network.
    let mine = '',
      told = () => {}
    const first = new Promise<void>((ok) => (told = ok))
    const found: string[] = []
    const tell = (c: string) => {
      const [, , protocol, , ip = '', port] = c.split(' ')
      if (protocol!.toLowerCase() !== 'udp' || !/^[\d.]+$|:/.test(ip)) return // TCP, or a hidden <uuid>.local
      const { sdp } = pc.localDescription!,
        of = (k: string) => new RegExp(`^a=${k}:(.*)$`, 'm').exec(sdp)![1]!.trim()
      say({ op: 'cands', ufrag: of('ice-ufrag'), pwd: of('ice-pwd'), mine, list: [{ ip, port: Number(port) }] })
      told()
    }
    const gathered = new Promise<void>((ok) => {
      pc.onicecandidate = (e) => {
        const c = e.candidate?.candidate
        if (!c) return ok()
        if (mine) tell(c)
        else found.push(c)
      }
    })
    await pc.setLocalDescription(await pc.createOffer())
    // The TURN server lets in whom the page has named: the machine's address, by a port that is not its own. A packet
    // of the page's that reaches the real one before the machine's went out may shut the machine's network to it.
    const { ip, port } = turn.addr,
      aside = port === 40_009 ? 40_010 : 40_009
    const answer = machineAnswer(
      pc.localDescription!.sdp,
      { addrs: [ip], port: aside, fingerprint: m.fingerprint },
      true,
    )
    mine = /^a=ice-ufrag:(.*)$/m.exec(answer)![1]!.trim()
    await pc.setRemoteDescription({ type: 'answer', sdp: answer })
    found.forEach(tell)
    // Not all of them: a TURN server that this network keeps it from takes long to give up.
    // None yet: the machine has nowhere to send, so its network is still shut.
    void first
      .then(() => Promise.race([gathered, wait(FAR.gatherMs)]))
      .then(() => wait(FAR.portMs))
      .then(() =>
        pc.addIceCandidate({ candidate: `candidate:2 1 udp 2130706430 ${ip} ${port} typ host`, sdpMLineIndex: 0 }),
      )
      .catch(() => {}) // connected or closed meanwhile
    await opened(w, FAR.ms, over)
    return w
  } finally {
    clearTimeout(late)
    ws.close()
  }
}
// Asked anew while the service is silent, for as long as the machine's own addresses are tried.
async function farAgain(...a: Parameters<typeof far>): Promise<Way> {
  const [, , , over] = a,
    till = Date.now() + OPEN_MS - FAR.afterMs
  for (;;)
    try {
      return await far(...a)
    } catch (e) {
      if (!(e instanceof Away) || e.reason.why !== 'silent' || Date.now() + FAR.againMs > till) throw e
      await wait(FAR.againMs)
      over.throwIfAborted()
    }
}
// The first way to open, the other closed; both, once gone.
async function connect(m: Machine, token?: string, gone?: AbortSignal): Promise<Way> {
  const made: Way[] = [],
    stop = new AbortController(),
    over = stop.signal
  let won: Way | undefined
  const end = () => {
    stop.abort()
    for (const w of made) if (w !== won) w.pc.close()
  }
  gone?.addEventListener('abort', end, { signal: over })
  const open = (w: Way) => (over.aborted ? w.pc.close() : void made.push(w)),
    first = (w: Way) => ((won ??= w), end(), won)
  const direct = near(m, open, over)
  const other = Promise.race([
    wait(FAR.afterMs),
    direct.then(
      () => {},
      () => {},
    ),
  ]).then(() => (over.throwIfAborted(), farAgain(m, token, open, over)))
  // The machine itself said no: nothing to wait for. Any other word may still be beaten by a slow VPN.
  const refused = new Promise<never>((_, no) => {
    other.catch((e: unknown) => e instanceof Away && e.reason.why === 'refused' && no(e))
  })
  try {
    return await Promise.race([refused, Promise.any([direct.then(first), other.then(first)])])
  } catch (e) {
    throw e instanceof AggregateError ? e.errors[1] : e
  } finally {
    end()
  }
}
async function link(m: Machine, token?: string, gone?: AbortSignal): Promise<Link> {
  const { pc, ch } = await connect(m, token, gone)
  const waiting: ((t: Told | Error) => void)[] = []
  const fail = (e = new Error('the machine closed the connection')) => waiting.splice(0).forEach((f) => f(e))
  const close = () => (pc.close(), fail())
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
  const l = await link(m, q.op === 'pair' ? undefined : q.token)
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

// The panel's socket. told: what the machine says as it opens (its version and addresses now). failed: no way to it.
export function rtcSocket(
  m: Machine,
  token: string,
  told: (t: Extract<Told, { op: 'open' }>) => void,
  failed?: (why?: Why) => void,
): SocketLike {
  let l: Link | undefined,
    ended = false
  const out: Uint8Array<ArrayBuffer>[] = [],
    gone = new AbortController()
  const end = (code: number, reason = '') => {
    if (ended) return
    ended = true
    gone.abort()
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
  void link(m, token, gone.signal).then(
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
    (e: unknown) => {
      if (!ended) failed?.(e instanceof Away ? e.reason : undefined)
      end(1006)
    },
  )
  return s
}
