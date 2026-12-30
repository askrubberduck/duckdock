// A machine's room: one proven machine and the phones that call it. Runs in a Durable Object (index.ts) and, in the
// tests, in Bun. A socket's state is in the socket (tag): the object sleeps between messages.
import { createHash, randomBytes, X509Certificate } from 'node:crypto'

import { proof, roomOf } from '../src/protocol/relay-wire.ts'
import {
  type FromMachine,
  fromMachine,
  type FromPhone,
  fromPhone,
  type RelayLimit,
  type RelayNo,
  type ToMachine,
  type ToPhone,
} from '../src/schema/relay.ts'

type Tag = {
  as: 'machine' | 'phone'
  host: string // the service's name, as this side called it
  room: string
  net: string // the network that it came from (meter.ts netOf)
  id: string
  challenge: string
  ok: boolean // the machine proved itself; the phone got its keys
  left: number // messages a phone may still send
}
export type Sock = { tag(): Tag; keep(t: Tag): void; send(s: string): void; close(code: number, why: string): void }
export type Keys = Pick<Extract<ToPhone, { op: 'turn' }>, 'iceServers'> | { limit: RelayLimit }
export type Port = {
  sockets(): Sock[]
  keys(room: string, net: string): Promise<Keys> // net: the machine's
  limit(room: string, net: string): Promise<RelayLimit | undefined>
}

const MAX_MESSAGE = 8192
const PHONES = 16 // at once in a room: one more takes the oldest's place
const UNPROVEN = 4
const MESSAGES = 24 // of one phone: its call, then its addresses as its browser finds them

async function proven(t: Tag, cert: string, sig: string) {
  const der = Buffer.from(cert, 'base64')
  if ((await roomOf(createHash('sha256').update(der).digest('base64').replace(/=+$/, ''))) !== t.room) return false
  try {
    const spki = new X509Certificate(der).publicKey.export({ type: 'spki', format: 'der' }),
      key = await crypto.subtle.importKey('spki', new Uint8Array(spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, [
        'verify',
      ])
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      Buffer.from(sig, 'base64'),
      new TextEncoder().encode(proof(t.host, t.room, t.challenge)),
    )
  } catch {
    return false // not a certificate, or not of our kind
  }
}

export function room(port: Port) {
  const tell = (s: Sock, m: ToMachine | ToPhone) => s.send(JSON.stringify(m))
  const no = (s: Sock, why: RelayNo) => (tell(s, { op: 'no', ...why }), s.close(1000, why.why))
  const all = (as: Tag['as'], ok?: boolean) =>
    port.sockets().filter((s) => s.tag().as === as && (ok === undefined || s.tag().ok === ok))
  const machine = () => all('machine', true)[0]

  async function heardMachine(s: Sock, t: Tag, m: FromMachine) {
    if (m.op === 'prove') {
      if (t.ok || !(await proven(t, m.cert, m.sig))) return s.close(4003, 'not this machine')
      const limit = await port.limit(t.room, t.net).catch(() => undefined)
      for (const old of all('machine', true))
        (old.keep({ ...old.tag(), ok: false }), old.close(4001, 'another connection'))
      s.keep({ ...t, ok: true })
      return tell(s, { op: 'in', limit })
    }
    if (!t.ok) return
    const waiting = () => all('phone', false).find((x) => x.tag().id === m.id)
    let phone = waiting()
    if (!phone) return
    if (!m.addr) return no(phone, { why: m.absent ? 'absent' : 'refused' })
    const k = await port.keys(t.room, t.net).catch(() => undefined)
    if (k && 'limit' in k) tell(s, { op: 'in', limit: k.limit })
    phone = waiting() // it may have gone meanwhile
    if (!phone) return
    if (!k || 'limit' in k) return no(phone, { why: 'limit', limit: k?.limit ?? { of: 'off' } })
    phone.keep({ ...phone.tag(), ok: true })
    tell(phone, { op: 'turn', addr: m.addr, iceServers: k.iceServers })
  }
  function heardPhone(s: Sock, t: Tag, m: FromPhone) {
    const to = machine()
    if (!to) return no(s, { why: 'absent' })
    if (t.left <= 0) return s.close(1008, 'too many messages')
    s.keep({ ...t, left: t.left - 1 })
    if (m.op === 'cands') return t.ok ? tell(to, { ...m, id: t.id }) : undefined
    if (t.left === MESSAGES) tell(to, { op: 'call', id: t.id, challenge: t.challenge, mac: m.mac, fresh: m.fresh })
  }

  return {
    // A socket that just came: what it is asked. Its place is made first.
    greet(s: Sock, as: Tag['as'], host: string, name: string, net: string) {
      const crowd = as === 'phone' ? all('phone') : all('machine', false)
      for (const old of crowd.slice(0, Math.max(0, crowd.length + 1 - (as === 'phone' ? PHONES : UNPROVEN))))
        old.close(1013, 'too many here')
      const random = (n: number) => randomBytes(n).toString('hex')
      const t: Tag = { as, host, room: name, net, id: random(8), challenge: random(32), ok: false, left: MESSAGES }
      s.keep(t)
      tell(s, { op: 'challenge', challenge: t.challenge })
    },
    async heard(s: Sock, raw: string | ArrayBuffer) {
      const t = s.tag()
      let m: { machine: FromMachine } | { phone: FromPhone }
      try {
        if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) throw new Error('not a message')
        const x: unknown = JSON.parse(raw)
        m = t.as === 'machine' ? { machine: fromMachine.parse(x) } : { phone: fromPhone.parse(x) }
      } catch {
        return s.close(1007, 'not a message')
      }
      if ('machine' in m) await heardMachine(s, t, m.machine)
      else heardPhone(s, t, m.phone)
    },
    // The limit came, or is over: the machine shows it.
    limited(limit?: RelayLimit) {
      const s = machine()
      if (s) tell(s, { op: 'in', limit })
    },
  }
}
