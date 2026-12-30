// Many byte streams over one connection between two hostds (box/link.ts). Each has a window of its own, so one that
// nobody reads holds no other up, and they send in turns, so a small one does not wait behind a big one. Either side
// opens a stream. The other side may be hostile: what it can make this one hold is bounded, and a frame that breaks the
// rules ends the connection.
//
// A frame: the stream's id (u32), its kind (u8), its length (u32), its bytes.
import { ALIVE, HostError } from '../../protocol.ts'
import type { End } from '../splice.ts'

const OPEN = 1,
  DATA = 2,
  FIN = 3, // no more comes; the other way stays open
  RESET = 4, // the stream is over, both ways
  ACK = 5, // u32: so many bytes were read, room for as many more
  PING = 6
const HEAD = 9,
  CHUNK = 32 << 10,
  WINDOW = 4 << 20, // at 300 ms there and back, some 13 MB/s for one stream
  MAX_STREAMS = 1024,
  MAX_HELD = 256 << 20, // bytes that nobody read yet, of all streams
  MAX_PARTS = 4096, // chunks of one stream that nobody read yet: past that they become one
  MAX_URGENT = 10_000
const NONE = new Uint8Array(0)

type Stream = {
  id: number
  credit: number // bytes that the other side still has room for
  held: number // bytes here that nobody read yet
  out: { b: Uint8Array; sent: () => void }[]
  fin?: 'asked' | 'sent' // ours
  over: () => void // both ways ended, or a cut: end's promise
  inq: Uint8Array[]
  ended: boolean // theirs
  cut: boolean
  gone: PromiseWithResolvers<void> // with cut
  wake: () => void // the reader
}

export type Mux = { open(): End; closed: Promise<void>; kill(): void }

// first: whether this side dialed (each side numbers its streams apart). accept: a stream that the other side opened.
// idleMs: with no stream for so long, the connection ends.
export function createMux(c: End, first: boolean, accept: (s: End) => void, idleMs = Infinity): Mux {
  const all = new Map<number, Stream>()
  const turns: Stream[] = [] // those with bytes and room, each once
  const urgent: Uint8Array[] = [] // the frames without data
  let next = first ? 1 : 2,
    over = false,
    wake = () => {},
    heard = Date.now(),
    used = heard,
    held = 0
  const { promise: closed, resolve: done } = Promise.withResolvers<void>()

  const frame = (id: number, kind: number, b: Uint8Array = NONE) => {
    const f = new Uint8Array(HEAD + b.length),
      v = new DataView(f.buffer)
    v.setUint32(0, id)
    f[4] = kind
    v.setUint32(5, b.length)
    f.set(b, HEAD)
    return f
  }
  const tell = (id: number, kind: number, b?: Uint8Array) => {
    if (over) return
    if (urgent.length > MAX_URGENT) return kill() // the other side asks and reads no answer
    urgent.push(frame(id, kind, b))
    wake()
  }
  const cut = (x: Stream) => {
    x.cut = true
    x.gone.resolve()
    all.delete(x.id)
    for (const o of x.out.splice(0)) o.sent()
    x.over()
    x.inq.length = 0
    held -= x.held
    x.held = 0
    x.wake()
  }
  function kill() {
    if (over) return
    over = true
    clearInterval(beat)
    for (const x of [...all.values()]) cut(x)
    c.kill()
    wake()
    done()
  }
  const beat = setInterval(() => {
    const now = Date.now()
    if (all.size) used = now
    if (now - heard > ALIVE.deadMs || now - used > idleMs) kill()
    else tell(0, PING)
  }, ALIVE.pingMs)
  beat.unref?.()

  const ready = (x: Stream) => {
    if (!x.cut && !turns.includes(x) && ((x.out.length && x.credit > 0) || (!x.out.length && x.fin === 'asked')))
      turns.push(x)
    wake()
  }
  const finished = (x: Stream) => {
    if (!x.ended || x.fin !== 'sent') return
    all.delete(x.id)
    x.over()
  }

  // The one writer: a frame at a time, once the connection has room.
  void (async () => {
    while (!over) {
      let f = urgent.shift()
      const x = f ? undefined : turns.shift()
      if (x && !x.cut) {
        const o = x.out[0]
        if (o) {
          const n = Math.min(o.b.length, CHUNK, x.credit)
          f = frame(x.id, DATA, o.b.subarray(0, n))
          x.credit -= n
          if (n < o.b.length) o.b = o.b.subarray(n)
          else (x.out.shift(), o.sent())
        } else {
          x.fin = 'sent'
          f = frame(x.id, FIN)
          finished(x)
        }
        ready(x)
      }
      if (f) await c.write(f)
      else if (!x) await new Promise<void>((r) => (wake = r))
    }
  })().catch(kill)

  function endOf(x: Stream): End {
    return {
      // Throws if the stream was cut: the bytes so far are not all.
      read: (async function* () {
        for (;;) {
          const b = x.inq.shift()
          if (b) {
            yield b
            if (!x.cut) ((x.held -= b.length), (held -= b.length))
            const n = new Uint8Array(4)
            new DataView(n.buffer).setUint32(0, b.length)
            if (!x.cut && !x.ended) tell(x.id, ACK, n)
          } else if (x.cut) throw new HostError('disconnected', 'the stream was cut')
          else if (x.ended) return
          else await new Promise<void>((r) => (x.wake = r))
        }
      })(),
      write: (b) => {
        if (x.cut || x.fin || !b.length) return
        return new Promise<void>((sent) => {
          x.out.push({ b, sent })
          ready(x)
        })
      },
      end: () => {
        if (x.cut || x.fin) return
        x.fin = 'asked'
        return new Promise<void>((r) => {
          x.over = r
          ready(x)
        })
      },
      cut: x.gone.promise,
      kill: () => {
        if (x.cut || !all.has(x.id)) return
        cut(x)
        tell(x.id, RESET)
      },
    }
  }
  const make = (id: number) => {
    const x: Stream = {
      id,
      credit: WINDOW,
      held: 0,
      out: [],
      inq: [],
      ended: false,
      cut: false,
      gone: Promise.withResolvers(),
      wake: () => {},
      over: () => {},
    }
    all.set(id, x)
    return x
  }

  const bad = (why: string): never => {
    throw new Error(`a bad frame: ${why}`)
  }
  function take(id: number, kind: number, b: Uint8Array) {
    if (kind === PING) return
    const x = all.get(id)
    if (kind === OPEN) {
      if (x || id % 2 === (first ? 1 : 0)) bad('a stream that is there')
      if (all.size >= MAX_STREAMS) return tell(id, RESET)
      return accept(endOf(make(id)))
    }
    if (!x) return // cut here, while this was on its way
    if (kind === DATA) {
      held += b.length
      if (x.ended || !b.length || (x.held += b.length) > WINDOW || held > MAX_HELD) bad('more than there is room for')
      if (x.inq.push(b) > MAX_PARTS) x.inq = [Buffer.concat(x.inq)]
      x.wake()
    } else if (kind === FIN) {
      x.ended = true
      finished(x)
      x.wake()
    } else if (kind === RESET) cut(x)
    else if (kind === ACK && b.length === 4) {
      x.credit += new DataView(b.buffer, b.byteOffset).getUint32(0)
      if (x.credit > WINDOW) bad('more read than was sent')
      ready(x)
    } else bad(`kind ${kind}`)
  }
  void (async () => {
    let parts: Uint8Array[] = [],
      size = 0,
      want = HEAD
    for await (const chunk of c.read) {
      if (over) return
      heard = Date.now()
      parts.push(chunk)
      size += chunk.length
      if (size < want) continue
      const buf = parts.length === 1 ? parts[0]! : Buffer.concat(parts)
      let at = 0
      for (want = HEAD; size - at >= HEAD;) {
        const v = new DataView(buf.buffer, buf.byteOffset + at),
          n = v.getUint32(5)
        if (n > CHUNK) bad('too long')
        if (size - at < HEAD + n) {
          want = HEAD + n
          break
        }
        // a copy: what waits for its reader does not hold the whole chunk
        take(v.getUint32(0), buf[at + 4]!, new Uint8Array(buf.subarray(at + HEAD, at + HEAD + n)))
        at += HEAD + n
      }
      parts = at < size ? [buf.subarray(at)] : []
      size -= at
    }
  })()
    .catch(() => {})
    .finally(kill)

  return {
    open() {
      const x = make(next)
      next += 2
      if (over) cut(x)
      else tell(x.id, OPEN)
      return endOf(x)
    },
    closed,
    kill,
  }
}
