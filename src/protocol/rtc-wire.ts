// The page and `serve --rtc` (serve/remote/rtc.ts) over WebRTC with no signalling (libp2p's WebRTC Direct, v2): the page writes the
// machine's answer itself from what its QR carried. Shared with the app bundle: no zod, no node.
//
// The machine's ufrag, which is its password too, is made by the page: it carries the page's own ice-pwd and certificate
// fingerprint, so the first STUN request tells the machine all of the offer, and the page's description stays as the browser made it.
const TAG = '/dd1/'
export const machineUfrag = (pwd: string, fingerprint: string) => `${TAG}${pwd}${TAG}${fingerprint}`
export function readUfrag(ufrag: string): { pwd: string; fingerprint: string } | undefined {
  const m = /^\/dd1\/([A-Za-z0-9+/]{22,200})\/dd1\/([A-Za-z0-9+/]{43})$/.exec(ufrag)
  return m ? { pwd: m[1]!, fingerprint: m[2]! } : undefined
}

// A certificate's sha256 fingerprint: unpadded base64 here, colon hex in an SDP.
const toColons = (b64: string) =>
  [...atob(b64)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':')
const fromColons = (hex: string) =>
  btoa(String.fromCharCode(...hex.split(':').map((x) => parseInt(x, 16)))).replace(/=+$/, '')

type Side = { ufrag: string; pwd: string; fingerprint: string }
const sdp = (side: Side, port: number, mid: string, lines: string[]) =>
  [
    'v=0',
    'o=- 1 1 IN IP4 0.0.0.0',
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mid}`,
    `m=application ${port} UDP/DTLS/SCTP webrtc-datachannel`,
    'c=IN IP4 0.0.0.0',
    `a=mid:${mid}`,
    `a=ice-ufrag:${side.ufrag}`,
    `a=ice-pwd:${side.pwd}`,
    `a=fingerprint:sha-256 ${toColons(side.fingerprint)}`,
    'a=sctp-port:5000',
    ...lines,
    '',
  ].join('\r\n')
// The page's offer as the machine rebuilds it.
export const pageOffer = (page: Side) => sdp(page, 9, '0', ['a=setup:active', 'a=max-message-size:262144'])
// The machine's answer as the page writes it, to the offer its browser made: every address is tried at once.
// more: others may follow (addIceCandidate).
export function machineAnswer(offer: string, m: { addrs: string[]; port: number; fingerprint: string }, more = false) {
  const of = (k: string) => new RegExp(`^a=${k}:(.*)$`, 'm').exec(offer)?.[1]?.trim() ?? ''
  const ufrag = machineUfrag(of('ice-pwd'), fromColons(of('fingerprint').split(' ')[1] ?? ''))
  return sdp({ ufrag, pwd: ufrag, fingerprint: m.fingerprint }, m.port, of('mid'), [
    'a=ice-lite',
    'a=setup:passive',
    `a=max-message-size:${PIECE + 1}`,
    ...m.addrs.map((a, i) => `a=candidate:${i + 1} 1 udp ${2130706431 - i} ${a} ${m.port} typ host`),
    ...(more ? [] : ['a=end-of-candidates']),
  ])
}

// A channel message: one byte of flags, then up to PIECE bytes. A WebSocket message is sent in pieces, the last with FIN,
// text unless BIN. CTL: a whole Ask or Told, JSON. Z, on each piece: the message is compressed, as the panel's
// permessage-deflate left it (each message by itself), only to a page that asked (rtcAsk z).
export const FIN = 1,
  BIN = 2,
  CTL = 4,
  Z = 8
export const PIECE = 16_000
export function piece(flags: number, data: Uint8Array) {
  const b = new Uint8Array(1 + data.length)
  b[0] = flags
  b.set(data, 1)
  return b
}
export const control = (m: object) => piece(CTL | FIN, new TextEncoder().encode(JSON.stringify(m)))

// The page's second channel, unordered and without a retry: whole messages of a screen that may get lost (wire.ts
// LOSSY). A lost one costs less than the wait for it. A page without it gets them on the first.
export const SCREEN_CHANNEL = 'screen'

// What the machine tells: who and pair, the panel's /pair answers with its status; open, the panel's socket is this
// channel from now on (Ask: schema/serve.ts rtcAsk); with the build and the addresses the machine has now, and the meeting service's
// host (protocol/relay-wire.ts) while access from any network is on; close, that socket closed, and the channel with it.
export type Told =
  | { op: 'who'; status: number; version: string; body: unknown }
  | { op: 'pair'; status: number; body: unknown }
  | { op: 'open'; version: string; port: number; addrs: string[]; relay?: string }
  | { op: 'close'; code: number; reason: string }

// What a QR carries, as base64url after "#p=": a version byte, the fingerprint, the port, the pairing code, then the
// addresses, each its kind (4 or 6) and bytes. Before them the human's own meeting service: 7, its host's length, the host.
// QR_BYTES: with https://app.duckdock.dev/#p= before it, a code easy to scan (version 5), and with a service the most
// that qr.ts draws; addresses past it are left out, but the first.
type Invite = { fingerprint: string; port: number; code: string; addrs: string[]; relay?: string }
const QR_BYTES = 79,
  QR_BYTES_RELAY = 123
const bytesOf = (b64: string) => [...atob(b64)].map((c) => c.charCodeAt(0))
function v6Bytes(a: string) {
  const [head = '', tail] = a.split('::')
  const words = (x: string) => (x ? x.split(':').map((w) => parseInt(w, 16)) : [])
  const h = words(head),
    t = words(tail ?? '')
  return [...h, ...new Array<number>(8 - h.length - t.length).fill(0), ...t].flatMap((w) => [w >> 8, w & 255])
}
export function writeInvite(v: Invite) {
  const b = [1, ...bytesOf(v.fingerprint), v.port >> 8, v.port & 255, ...[...v.code].map((c) => c.charCodeAt(0))]
  if (v.relay) b.push(7, v.relay.length, ...[...v.relay].map((c) => c.charCodeAt(0)))
  for (const [i, a] of v.addrs.entries()) {
    const x = a.includes(':') ? [6, ...v6Bytes(a)] : [4, ...a.split('.').map(Number)]
    if (!i || b.length + x.length <= (v.relay ? QR_BYTES_RELAY : QR_BYTES)) b.push(...x)
  }
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}
// none: not one of ours, or cut.
export function readInvite(s: string): Invite | undefined {
  if (!/^[\w-]{60,}$/.test(s) || s.length % 4 === 1) return
  const b = bytesOf(s.replace(/-/g, '+').replace(/_/g, '/')),
    code = String.fromCharCode(...b.slice(35, 43)),
    port = b[33]! * 256 + b[34]!,
    addrs: string[] = []
  if (b[0] !== 1 || !port || !/^[A-Z2-9]{8}$/.test(code)) return
  let from = 43,
    relay: string | undefined
  if (b[43] === 7) {
    from = 45 + (b[44] ?? 0)
    relay = String.fromCharCode(...b.slice(45, from))
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(relay)) return
  }
  for (let i = from; i < b.length;) {
    const n = b[i] === 4 ? 4 : 16,
      x = b.slice(i + 1, i + 1 + n)
    if ((b[i] !== 4 && b[i] !== 6) || x.length < n) return
    addrs.push(
      n === 4
        ? x.join('.')
        : Array.from({ length: 8 }, (_, w) => (x[w * 2]! * 256 + x[w * 2 + 1]!).toString(16)).join(':'),
    )
    i += 1 + n
  }
  if (!addrs.length) return
  return {
    fingerprint: btoa(String.fromCharCode(...b.slice(1, 33))).replace(/=+$/, ''),
    port,
    code,
    addrs,
    ...(relay && { relay }),
  }
}
