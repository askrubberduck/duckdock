// A WebSocket client to the panel on this machine that streams: each frame's bytes are given on as they come, and the
// panel is held back (pause) while they can't be sent on. Bun's WebSocket has no pause: a state snapshot is up to ~100 MB, and
// the panel's own limits (handlers.ts BACKPRESSURE, TERM_MAX) count only what it can't write.
import { connect } from 'node:net'

import { BIN, FIN, PIECE, Z } from '../../protocol/rtc-wire.ts'
import { PROTOCOL } from '../wire.ts'

const TEXT = 1,
  BINARY = 2,
  CLOSE = 8,
  PING = 9,
  PONG = 10
// What waits for the panel to read; past it the socket is closed.
const MAX_WAITING = 64 << 20

// A client's frame. Its mask is zero, which leaves the bytes as they are: masks guard proxies, and there is none here.
function frame(op: number, fin: boolean, data: Uint8Array) {
  const long = data.length > 125,
    h = Buffer.alloc(long ? 8 : 6)
  h[0] = (fin ? 0x80 : 0) | op
  h[1] = 0x80 | (long ? 126 : data.length)
  if (long) h.writeUInt16BE(data.length, 2) // PIECE at most
  return Buffer.concat([h, data])
}

export function panelSocket(
  o: { port: number; origin: string; token: string; z?: boolean }, // z: compressed messages are taken, and given on as they are
  on: { open(): void; piece(flags: number, data: Uint8Array): void; close(code: number, reason: string): void },
) {
  const s = connect(o.port, '127.0.0.1')
  let buf: Buffer = Buffer.alloc(0),
    up = false,
    ended = false
  const end = (code: number, reason = '') => {
    if (ended) return
    ended = true
    s.destroy()
    on.close(code, reason)
  }
  s.on('error', () => end(1006))
  s.on('close', () => end(1006))
  s.write(
    `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${o.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nOrigin: ${o.origin}\r\n`
      + `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')}\r\n`
      + (o.z
        ? 'Sec-WebSocket-Extensions: permessage-deflate; server_no_context_takeover; client_no_context_takeover\r\n'
        : '')
      + `Sec-WebSocket-Protocol: ${PROTOCOL}, ${o.token}\r\n\r\n`,
  )

  let left = 0, // of the data frame under way
    fin = false,
    kind = 0 // BIN or 0 (text), and Z: a message's first frame says them for all of it
  // One step over buf; false: more bytes are needed.
  function step(): boolean {
    if (!up) {
      const i = buf.indexOf('\r\n\r\n')
      if (i < 0) return false
      if (!buf.toString('latin1', 0, i).startsWith('HTTP/1.1 101')) return (end(1006), false)
      buf = buf.subarray(i + 4)
      up = true
      on.open()
      return true
    }
    if (left) {
      if (!buf.length) return false
      const data = buf.subarray(0, Math.min(left, PIECE))
      buf = buf.subarray(data.length)
      left -= data.length
      on.piece(kind | (fin && !left ? FIN : 0), data)
      return true
    }
    if (buf.length < 2) return false
    const op = buf[0]! & 15,
      short = buf[1]! & 127,
      head = short === 127 ? 10 : short === 126 ? 4 : 2
    if (buf.length < head) return false
    const n = short === 127 ? Number(buf.readBigUInt64BE(2)) : short === 126 ? buf.readUInt16BE(2) : short
    if (op >= CLOSE) {
      if (buf.length < head + n) return false
      const data = buf.subarray(head, head + n)
      buf = buf.subarray(head + n)
      if (op === CLOSE) return (end(n >= 2 ? data.readUInt16BE(0) : 1005, data.toString('utf8', 2)), false)
      if (op === PING) s.write(frame(PONG, true, data))
      return true
    }
    if (op) kind = (op === BINARY ? BIN : 0) | (buf[0]! & 0x40 ? Z : 0)
    fin = !!(buf[0]! & 0x80)
    left = n
    buf = buf.subarray(head)
    if (!n) on.piece(kind | (fin ? FIN : 0), new Uint8Array())
    return true
  }
  s.on('data', (d: Buffer) => {
    buf = buf.length ? Buffer.concat([buf, d]) : d
    while (!ended && step());
  })

  let inside = false // a message to the panel is under way
  return {
    send(flags: number, data: Uint8Array) {
      if (ended) return
      s.write(frame(inside ? 0 : flags & BIN ? BINARY : TEXT, !!(flags & FIN), data))
      inside = !(flags & FIN)
      if (s.writableLength > MAX_WAITING) end(1009)
    },
    pause: () => void s.pause(),
    resume: () => void s.resume(),
    close: () => end(1000),
  }
}
