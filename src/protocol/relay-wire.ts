// The meeting service (relay/): a phone outside the machine's networks finds the machine there and gets keys for
// Cloudflare's TURN. Shared by the service, the machine (serve/remote/relay.ts) and the page (client/rtc-socket.ts): no zod, no node.
// The service is trusted with addresses and traffic volume, never with a token or a pairing code.
export const RELAY_HOST = 'relay.duckdock.dev'
export const relayUrl = (host: string, room: string, as: 'machine' | 'phone') =>
  // A test's service has no certificate.
  `${/^127\.0\.0\.1:\d+$/.test(host) ? 'ws' : 'wss'}://${host}/room/${room}?as=${as}`

const enc = new TextEncoder()
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')
export const sha256 = async (text: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)))
// The machine's room, from its certificate's fingerprint: what a QR carries already.
export const roomOf = (fingerprint: string) => sha256(`duckdock room ${fingerprint}`)
// What is signed for a challenge names the service and the room: one service cannot use the answer at another.
export const proof = (host: string, room: string, challenge: string) =>
  `duckdock machine\n${host}\n${room}\n${challenge}`
const callText = (host: string, room: string, challenge: string) => `duckdock call\n${host}\n${room}\n${challenge}`
// A phone's right to call. key: sha256(token) in hex, as remote.db holds it; of one not paired yet, the fingerprint.
export async function callMac(key: string, host: string, room: string, challenge: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(callText(host, room, challenge))))
}
