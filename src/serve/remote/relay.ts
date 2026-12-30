// A machine's end of the meeting service (protocol/relay-wire.ts), in `serve --rtc` while "remoteAnywhere" is on: it holds the
// machine's room, says yes to the phones that the panel knows, and opens this network's NAT to each by asking its
// addresses first. All UDP goes by the socket of remote/rtc.ts, whose outer address is what a phone is told.
import { createHash, randomBytes, sign } from 'node:crypto'
import type { Socket } from 'node:dgram'
import { lookup } from 'node:dns/promises'
import { isIPv4 } from 'node:net'

import { classes, Message, methods, parseMessage } from 'werift'

import { Duration } from '../../lib/time.ts'
import { isPublic } from '../../node/public-ip.ts'
import { proof, relayUrl, roomOf } from '../../protocol/relay-wire.ts'
import { type FromMachine, toMachine, type ToMachine } from '../../schema/relay.ts'
import type { RelayTrouble } from '../../schema/serve.ts'
import { APP_ORIGIN } from './front-rtc.ts'

const limits = {
  againMs: 2000, // doubled up to againMaxMs
  againMaxMs: 1 * Duration.Minute,
  silentMs: 8000, // without the room, before it is said
  aliveMs: 30_000,
  outerMs: 25_000, // NATs forget a mapping in 30 s
  calls: 60, // a minute; of them
  strangers: 10, // not paired yet
  peers: 8, // a call's addresses
  asks: 20, // to each, each askMs
  askMs: 250,
}

type Address = { ip: string; port: number }
export function relay(o: {
  host: string
  outer: Socket
  id: { certPem: string; keyPem: string }
  panel: number
  shaken(ufrag: string): boolean // that page is connected, or gone
  tell(t: RelayTrouble | null): void // when it changes
}) {
  const der = Buffer.from(o.id.certPem.replace(/-----.*?-----|\s/g, ''), 'base64'),
    room = roomOf(createHash('sha256').update(der).digest('base64').replace(/=+$/, '')),
    local = o.host.startsWith('127.0.0.1:'), // a test's: its STUN server is on the same port
    [stun, stunPort] = (local ? o.host : 'stun.cloudflare.com:3478').split(':') as [string, string]
  let over = false,
    ws: WebSocket | undefined,
    retry: Timer | undefined,
    again = limits.againMs,
    heard = 0
  const timers = new Set<Timer>()

  // What the human is told: the service first, then this network, then the traffic.
  let inside = false,
    limit: Extract<ToMachine, { op: 'in' }>['limit'],
    outside = Date.now(), // since when without the room
    missed = 0, // STUN answers in a row
    said = ''
  const trouble = (): RelayTrouble | null => {
    if (!inside) return { kind: Date.now() - outside > limits.silentMs ? 'silent' : 'checking' }
    if (missed > 1) return { kind: 'udp' }
    if (!outer) return { kind: 'checking' }
    return limit ? { kind: 'limit', limit } : null
  }
  const look = () => {
    const t = trouble(),
      s = JSON.stringify(t)
    if (s !== said) ((said = s), o.tell(t))
  }

  const send = (m: Message, a: Address) =>
    o.outer.send(
      m.bytes,
      a.port,
      o.outer.address().family === 'IPv6' && isIPv4(a.ip) ? `::ffff:${a.ip}` : a.ip,
      () => {},
    )

  // This network's outer address of the shared socket.
  let outer: Address | undefined
  const asked = new Map<string, (a: Address) => void>()
  let learning: Promise<void> | undefined
  const learn = () => (learning ??= find().finally(() => (learning = undefined)))
  async function find(): Promise<void> {
    const ip = await lookup(stun, 4).then(
      (x) => x.address,
      () => undefined,
    )
    if (over) return
    const m = new Message(methods.BINDING, classes.REQUEST),
      key = m.transactionId.toString('hex')
    const got =
      ip
      && (await new Promise<Address | undefined>((ok) => {
        asked.set(key, ok)
        for (const ms of [0, 300, 900]) setTimeout(() => asked.has(key) && send(m, { ip, port: Number(stunPort) }), ms)
        setTimeout(ok, 2500, undefined)
      }))
    asked.delete(key)
    if (over) return
    // Its last address is no longer sure to be open.
    if (got) ((outer = got), (missed = 0))
    else if (++missed > 1) outer = undefined
    look()
    if (!outer && missed === 1) await find() // the first: whether UDP gets out, the human is told soon
  }

  // Calls of the last minute, and those let in: their phones' addresses may follow.
  let minute = 0,
    calls = 0,
    strangers = 0
  const inCall = new Map<string, number>() // addresses it may still name
  async function known(m: Extract<ToMachine, { op: 'call' }>) {
    const now = Math.floor(Date.now() / Duration.Minute)
    if (now !== minute) ((minute = now), (calls = strangers = 0))
    if (++calls > limits.calls || (m.fresh && ++strangers > limits.strangers)) return
    const r = await fetch(`http://127.0.0.1:${o.panel}/call`, {
      method: 'POST',
      headers: { Origin: APP_ORIGIN },
      body: JSON.stringify({ mac: m.mac, fresh: m.fresh, host: o.host, room: await room, challenge: m.challenge }),
    }).catch(() => undefined)
    return r?.ok ? true : r?.status === 403 ? false : undefined
  }
  async function answer(m: Extract<ToMachine, { op: 'call' }>): Promise<FromMachine> {
    const yes = await known(m)
    if (yes === false) return { op: 'answer', id: m.id }
    if (!yes || !outer) return { op: 'answer', id: m.id, absent: true }
    inCall.set(m.id, limits.peers)
    setTimeout(() => inCall.delete(m.id), limits.aliveMs).unref()
    return { op: 'answer', id: m.id, addr: outer }
  }
  // The first packet out makes this network take the phone's.
  function ask(m: Extract<ToMachine, { op: 'cands' }>) {
    const left = inCall.get(m.id) ?? 0,
      to = m.list.filter((a) => local || isPublic(a.ip)).slice(0, left)
    if (!to.length) return
    inCall.set(m.id, left - to.length)
    let n = 0
    const round = () => {
      for (const a of to) {
        const q = new Message(methods.BINDING, classes.REQUEST)
        q.setAttribute('USERNAME', `${m.ufrag}:${m.mine}`)
          .setAttribute('PRIORITY', 1862270975) // a peer-reflexive one's
          .setAttribute('ICE-CONTROLLED', randomBytes(8).readBigUInt64BE())
        q.addMessageIntegrity(Buffer.from(m.pwd)).addFingerprint()
        send(q, a)
      }
      if (++n < limits.asks && !over && !o.shaken(m.mine)) setTimeout(round, limits.askMs)
    }
    round()
  }

  async function on(m: ToMachine, tell: (x: FromMachine) => void) {
    switch (m.op) {
      case 'challenge': {
        const text = proof(o.host, await room, m.challenge)
        const sig = sign('sha256', Buffer.from(text), { key: o.id.keyPem, dsaEncoding: 'ieee-p1363' })
        return tell({ op: 'prove', cert: der.toString('base64'), sig: sig.toString('base64') })
      }
      case 'in':
        // Back from a sleep, or in another network.
        if (!inside) ((outer = undefined), (missed = 0), void learn())
        ;((inside = true), (limit = m.limit), (again = limits.againMs))
        return look()
      case 'call':
        return tell(await answer(m))
      case 'cands':
        return ask(m)
    }
  }
  async function connect() {
    const url = relayUrl(o.host, await room, 'machine')
    if (over) return
    const s = (ws = new WebSocket(url))
    heard = Date.now()
    s.onmessage = (e) => {
      heard = Date.now()
      if (e.data === 'pong') return
      try {
        const m = toMachine.parse(JSON.parse(String(e.data)))
        on(m, (x) => s.readyState === WebSocket.OPEN && s.send(JSON.stringify(x))).catch(() => s.close())
      } catch {} // a newer service's message
    }
    s.onclose = (e) => {
      if (over || ws !== s) return
      if (inside) outside = Date.now()
      inside = false
      // The panel runs elsewhere with the same key now: two would push each other out for good.
      if (e.code === 4001) again = limits.againMaxMs
      retry = setTimeout(() => void connect(), again * (0.5 + Math.random() / 2))
      again = Math.min(again * 2, limits.againMaxMs)
      look()
    }
  }
  const every = (ms: number, fn: () => void) => timers.add(setInterval(fn, ms))
  every(limits.aliveMs, () => {
    if (!ws || ws.readyState > WebSocket.OPEN) return
    // No answer since the ping before, or none to the connection: this machine slept, or its network changed.
    if (Date.now() - heard > limits.aliveMs * 1.5) {
      const dead = ws
      ;((ws = undefined), (outside = inside ? Date.now() : outside), (inside = false))
      dead.close()
      return void connect()
    }
    if (ws.readyState === WebSocket.OPEN) ws.send('ping')
  })
  every(limits.outerMs, () => void learn())
  every(1000, look)
  void connect()
  void learn()

  return {
    // An answer to a request from here: true, not a page's packet.
    took(b: Buffer) {
      if (b.length < 20 || b.readUInt32BE(4) !== 0x2112a442 || (b.readUInt16BE(0) & 0x110) < 0x100) return false
      const ok = asked.get(b.toString('hex', 8, 20)),
        a = ok && (parseMessage(b)?.getAttributeValue('XOR-MAPPED-ADDRESS') as [string, number] | undefined)
      if (a) ok({ ip: a[0], port: a[1] })
      return true
    },
    stop() {
      over = true
      timers.forEach(clearInterval)
      clearTimeout(retry)
      ws?.close()
    },
  }
}
