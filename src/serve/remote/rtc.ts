// `duckdock serve --rtc <panel port> <udp port>`: the remote panel for a browser that connects to this machine directly,
// over WebRTC (protocol/rtc-wire.ts). Started and stopped by serve --remote (remote/front-rtc.ts), a process apart from it: only this one
// parses packets from the network. The panel sees a WebSocket from 127.0.0.1, its rules unchanged.
// One UDP port for all pages: a page's first STUN request names it (its ufrag), and each remote address then has a loopback
// socket to that page's own ICE socket. Nothing is behind the handshake but a pairing code or a device's token.
import { createSocket, type Socket } from 'node:dgram'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

import { CipherContext, type RTCDataChannel, RTCPeerConnection } from 'werift'

import { VERSION } from '../../protocol.ts'
import {
  BIN,
  control,
  CTL,
  FIN,
  pageOffer,
  piece,
  readUfrag,
  SCREEN_CHANNEL,
  type Told,
} from '../../protocol/rtc-wire.ts'
import { rtcAsk } from '../../schema/serve.ts'
import { isLossy } from '../wire.ts'
import { addresses, APP_ORIGIN, BUSY, fingerprint, IDENTITY, relayHost } from './front-rtc.ts'
import { panelSocket } from './panel-socket.ts'
import { relay } from './relay.ts'

const rtcLimits = {
  loginMs: 10_000, // from the first packet to an open panel socket
  pending: 32, // pages before that, at once: one more takes the place of the oldest with no handshake yet
  perSecond: 50, // new pages: each costs over 1 ms of the one thread, and a browser asks again
  ask: 4096, // bytes of a message before it
  // Bytes from the network before it, the handshake included: the library holds a message's pieces without a limit.
  bytes: 64 << 10,
  paths: 16, // a page's remote addresses
  forgetMs: 30_000, // a closed page's late packets start no new one
  byeMs: 5000, // for the page to close first, once told why
}
// What the channel holds before the panel is held back, and where it reads on.
const HIGH = 1 << 20,
  LOW = 1 << 18

// The machine's certificate: its fingerprint is what a QR carries, so it is made once and kept.
type Identity = { certPem: string; keyPem: string }
const SIGNED = { hash: 4, signature: 3 } as const // sha256, ecdsa
async function identity(): Promise<Identity> {
  const f = IDENTITY()
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e // a broken file is not replaced: every device knows its fingerprint
  }
  const { certPem, keyPem } = await CipherContext.createSelfSignedCertificateWithKey(SIGNED)
  writeFileSync(`${f}.tmp`, JSON.stringify({ certPem, keyPem }), { mode: 0o600 })
  chmodSync(`${f}.tmp`, 0o600)
  renameSync(`${f}.tmp`, f)
  return { certPem, keyPem }
}
// The USERNAME of a STUN request, "<machine's ufrag>:<page's ufrag>"; none: another packet.
function stunUser(b: Buffer) {
  if (b.length < 20 || b.readUInt16BE(0) !== 1 || b.readUInt32BE(4) !== 0x2112a442) return
  for (let o = 20; o + 4 <= b.length;) {
    const n = b.readUInt16BE(o + 2)
    if (b.readUInt16BE(o) === 6) return b.toString('utf8', o + 4, o + 4 + n)
    o += 4 + ((n + 3) & ~3)
  }
}

type Page = {
  port: Promise<number>
  paths: Set<string>
  pending: boolean
  shaken: boolean
  bytes: number
  close(): void
}

export async function main([panelPort, udpPort]: string[]) {
  const panel = Number(panelPort),
    host = relayHost(),
    id = await identity(),
    outer = await bind(Number(udpPort)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EADDRINUSE') throw e
      console.error(`serve --rtc: another program has UDP port ${udpPort}`)
      process.exit(BUSY)
    })
  // One page's bad packet must not end the others' sessions.
  let said = 0
  const log = (e: unknown) => {
    if (Date.now() - said < 1000) return
    said = Date.now()
    console.error(`serve --rtc: ${(e as Error)?.message ?? e}`)
  }
  process.on('uncaughtException', log)
  process.on('unhandledRejection', log)

  const pages = new Map<string, Page>() // by the machine's ufrag, which is each connection's own
  let second = 0,
    made = 0 // pages in that second
  const closed = new Set<string>() // the same, for forgetMs
  const paths = new Map<string, Promise<{ sock: Socket; port: number; page: Page }>>() // by remote address
  const pending = () => [...pages.values()].filter((p) => p.pending)

  function page(ufrag: string, pageUfrag: string, { pwd, fingerprint }: { pwd: string; fingerprint: string }): Page {
    const pc = new RTCPeerConnection({
      iceLite: true,
      iceServers: [],
      iceUseIpv6: false,
      iceInterfaceAddresses: { udp4: '127.0.0.1' },
      dtls: { keys: { ...id, signatureHash: SIGNED } },
    })
    let socket: ReturnType<typeof panelSocket> | undefined, lossy: RTCDataChannel | undefined // SCREEN_CHANNEL
    const close = () => {
      if (!pages.delete(ufrag)) return
      closed.add(ufrag)
      setTimeout(() => closed.delete(ufrag), rtcLimits.forgetMs).unref()
      clearTimeout(late)
      socket?.close()
      pc.close().catch(log)
      for (const k of p.paths) {
        void paths.get(k)?.then((x) => x.sock.close())
        paths.delete(k)
      }
    }
    const late = setTimeout(close, rtcLimits.loginMs)
    const start = async () => {
      await pc.setRemoteDescription({ type: 'offer', sdp: pageOffer({ ufrag: pageUfrag, pwd, fingerprint }) })
      const ice = pc.iceTransports[0]!.connection
      ice.commitLocalCredentials!(ufrag, ufrag)
      await pc.setLocalDescription(await pc.createAnswer())
      return ice.localCandidates.find((c) => c.type === 'host')!.port
    }
    const p: Page = { port: start(), paths: new Set(), pending: true, shaken: false, bytes: 0, close }
    p.port.catch((e) => (log(e), close()))
    pc.connectionStateChange.subscribe((s) => {
      if (s === 'connected') p.shaken = true
      if (s === 'closed' || s === 'failed') close()
    })
    pc.onDataChannel.subscribe((ch) => {
      if (ch.label === SCREEN_CHANNEL) {
        if (p.pending) return ch.close() // only after the login
        lossy = ch
        return void ch.onMessage.subscribe(() => close()) // nothing goes up on it
      }
      const tell = (m: Told) => ch.send(Buffer.from(control(m)))
      let asking = false,
        over = false
      // Told first, and the page closes: closed from here, the word of why could be lost with one packet.
      const bye = (code: number, reason: string) => {
        if (over) return
        over = true
        tell({ op: 'close', code, reason })
        setTimeout(close, rtcLimits.byeMs)
      }
      const open = (token: string, z?: boolean) => {
        let inside = false // the panel's message is under way
        socket = panelSocket(
          { port: panel, origin: APP_ORIGIN, token, z },
          {
            open() {
              p.pending = false
              clearTimeout(late)
              tell({ op: 'open', version: VERSION, port: outer.address().port, addrs: addresses(), relay: host })
            },
            piece(flags, data) {
              // One that came in several pieces is too large to go unasked.
              const one = !inside && flags === (BIN | FIN) && isLossy(data)
              inside = !(flags & FIN)
              if (one && lossy?.readyState === 'open') return void lossy.send(Buffer.from(piece(flags, data)))
              ch.send(Buffer.from(piece(flags, data)))
              if (ch.bufferedAmount > HIGH) socket!.pause()
            },
            close: bye,
          },
        )
      }
      ch.bufferedAmountLowThreshold = LOW
      ch.bufferedAmountLow.subscribe(() => socket?.resume())
      ch.stateChanged.subscribe((s) => s === 'closed' && close())
      ch.onMessage.subscribe((m) => {
        const b = Buffer.from(m),
          flags = b[0] ?? 0
        if (over) return
        if (socket) return flags & CTL ? bye(1002, 'a request after open') : socket.send(flags, b.subarray(1))
        if (flags !== (CTL | FIN) || b.length > rtcLimits.ask || asking) return bye(1002, 'not a request')
        asking = true // one at a time
        ask(b.subarray(1), tell, open)
          .catch((e) => (log(e), bye(1002, 'not a request')))
          .finally(() => (asking = false))
      })
    })
    return p
  }

  // Before the panel's socket: who (GET /pair), pair (POST /pair), open.
  async function ask(b: Buffer, tell: (m: Told) => void, open: (token: string, z?: boolean) => void) {
    const m = rtcAsk.parse(JSON.parse(b.toString()))
    if (m.op === 'open') return open(m.token, m.z)
    const r = await fetch(`http://127.0.0.1:${panel}/pair`, {
      headers: { Origin: APP_ORIGIN, ...(m.op === 'who' && m.token && { Authorization: `Bearer ${m.token}` }) },
      ...(m.op === 'pair' && { method: 'POST', body: JSON.stringify({ code: m.code, name: m.name }) }),
    })
    const body = r.ok ? await r.json() : null
    tell(
      m.op === 'who' ? { op: 'who', status: r.status, version: VERSION, body } : { op: 'pair', status: r.status, body },
    )
  }

  // A remote address's way to its page, made by its first STUN request.
  function pathOf(key: string, b: Buffer, address: string, port: number) {
    const known = paths.get(key)
    if (known) return known
    const user = stunUser(b),
      i = user?.lastIndexOf(':') ?? -1
    if (!user || i < 0) return
    const ufrag = user.slice(0, i),
      offer = readUfrag(ufrag),
      name = user.slice(i + 1)
    if (!offer || closed.has(ufrag) || !/^[A-Za-z0-9+/]{4,256}$/.test(name)) return
    let p = pages.get(ufrag)
    if (!p) {
      const now = Math.floor(Date.now() / 1000)
      if (now !== second) ((second = now), (made = 0))
      if (++made > rtcLimits.perSecond) return
      const waiting = pending()
      if (waiting.length >= rtcLimits.pending) {
        const old = waiting.find((x) => !x.shaken)
        if (!old) return
        old.close()
      }
      pages.set(ufrag, (p = page(ufrag, name, offer)))
    }
    if (p.paths.size >= rtcLimits.paths) return
    const own = p
    const path = own.port.then(async (to) => {
      const sock = await bindLoopback()
      sock.on('message', (d) => outer.send(d, port, address))
      return { sock, port: to, page: own }
    })
    path.catch(() => paths.delete(key))
    p.paths.add(key)
    paths.set(key, path)
    return path
  }
  const meet =
    host === undefined
      ? undefined
      : relay({
          host,
          outer,
          id,
          panel,
          shaken: (ufrag) => pages.get(ufrag)?.shaken ?? closed.has(ufrag),
          tell: (t) => console.log(JSON.stringify({ relay: t })),
        })
  outer.on('message', (b, r) => {
    if (meet?.took(b)) return
    const key = `${r.address}|${r.port}`
    void pathOf(key, b, r.address, r.port)?.then(
      ({ sock, port, page: p }) => {
        if (p.pending && (p.bytes += b.length) > rtcLimits.bytes) return p.close()
        if (paths.has(key)) sock.send(b, port, '127.0.0.1')
      },
      () => {},
    )
  })

  const stop = () => {
    meet?.stop()
    for (const p of [...pages.values()]) p.close()
    process.exit(0)
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  process.stdin.on('end', stop).resume() // serve --remote gone, however it ended
  // The first line: remote/relay.ts says nothing before its first timer.
  console.log(JSON.stringify({ port: outer.address().port, fingerprint: fingerprint() }))
}

const bound = (s: Socket, port: number, address: string) =>
  new Promise<Socket>((ok, no) => {
    s.once('error', no)
    s.bind(port, address, () => {
      s.off('error', no)
      s.on('error', (e) => console.error(`serve --rtc: ${e.message}`))
      ok(s)
    })
  })
const bindLoopback = () => bound(createSocket('udp4'), 0, '127.0.0.1')
// IPv6 and IPv4 at once; a machine without IPv6: IPv4.
const bind = (port: number) =>
  bound(createSocket({ type: 'udp6', ipv6Only: false }), port, '::').catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') throw e
    return bound(createSocket('udp4'), port, '0.0.0.0')
  })
