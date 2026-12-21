// The page and `serve --rtc` (rtc.ts) over WebRTC with no signalling (libp2p's WebRTC Direct, v2): the page writes the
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
export const toColons = (b64: string) =>
  [...atob(b64)].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':')
export const fromColons = (hex: string) =>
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
export function machineAnswer(offer: string, m: { addrs: string[]; port: number; fingerprint: string }) {
  const of = (k: string) => new RegExp(`^a=${k}:(.*)$`, 'm').exec(offer)?.[1]?.trim() ?? ''
  const ufrag = machineUfrag(of('ice-pwd'), fromColons(of('fingerprint').split(' ')[1] ?? ''))
  return sdp({ ufrag, pwd: ufrag, fingerprint: m.fingerprint }, m.port, of('mid'), [
    'a=ice-lite',
    'a=setup:passive',
    `a=max-message-size:${PIECE + 1}`,
    ...m.addrs.map((a, i) => `a=candidate:${i + 1} 1 udp ${2130706431 - i} ${a} ${m.port} typ host`),
    'a=end-of-candidates',
  ])
}

// A channel message: one byte of flags, then up to PIECE bytes. A WebSocket message is sent in pieces, the last with FIN,
// text unless BIN. CTL: a whole Ask or Told, JSON.
export const FIN = 1,
  BIN = 2,
  CTL = 4
export const PIECE = 16_000
export function piece(flags: number, data: Uint8Array) {
  const b = new Uint8Array(1 + data.length)
  b[0] = flags
  b.set(data, 1)
  return b
}
export const control = (m: object) => piece(CTL | FIN, new TextEncoder().encode(JSON.stringify(m)))

// What the machine tells: who and pair, the panel's /pair answers with its status; open, the panel's socket is this
// channel from now on (Ask: serve-schema.ts rtcAsk); close, that socket closed, and the channel with it.
export type Told =
  | { op: 'who'; status: number; version: string; body: unknown }
  | { op: 'pair'; status: number; body: unknown }
  | { op: 'open' }
  | { op: 'close'; code: number; reason: string }
