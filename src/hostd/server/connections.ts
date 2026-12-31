// The connections to hostd's socket: what each one holds, what is written to it, and its end. A connection is lines of
// JSON until a method makes it a raw stream (raw). requests.ts reads the lines.
import { existsSync, unlinkSync } from 'node:fs'

import type { Socket } from 'bun'

import { limits } from '../../node/limits.ts'
import { within } from '../../node/proc.ts'
import { ALIVE } from '../../protocol.ts'
import type { End } from '../splice.ts'

interface Conn {
  dec: TextDecoder
  buf: string
  out: Uint8Array[] // unsent messages, flushed on drain
  outBytes: number
  subs: Set<string>
  silence: Timer // ALIVE.deadMs without a byte from it: closed (a hung client); each chunk restarts it
  ours?: boolean // the client is a process this hostd started (peer.ts); asked once: a broadcast, or a method past AGENT_METHODS
  load?: 'shown' | 'idle' // it asked for the load notification (host.load); shown: a screen of its shows the load now
  here?: boolean // the human is at its computer (host.here)
  agent?: boolean // each method it called is an agent's (src/mcp/mcp.ts) or a machine's folders.join: it gets no broadcast
  forgot?: true // open when host.forget came: its vault.secrets is refused
  raw?: { push(b: Uint8Array): void; close(): void } // a raw stream's (term.attach, folders.pipe, box.join, screen.attach): its bytes are no RPC
  wake?: (closed?: boolean) => void // raw's write, waiting for the queue to fall: each flush and the close call it
}
const RAW_QUEUE = 1 << 20 // a raw connection's queue, each way, past which its writer waits
export type Sock = Socket<Conn>
// Bun's socket has its file descriptor at run time, but its types leave it out: ours() asks the kernel for its peer.
declare module 'bun' {
  interface Socket<Data> {
    readonly fd: number
  }
}

export function createConnections(o: {
  ours(fd: number): boolean // the process at the other end is one that this hostd started
  closed(s: Sock): void // what the domains keep for it ends
  here(on: boolean): void // presence's word changed
}) {
  const conns = new Set<Sock>()
  const flush = (s: Sock) => {
    const d = s.data
    while (d.out.length) {
      const c = d.out[0]!
      const n = Math.max(s.write(c), 0)
      d.outBytes -= n
      if (n < c.length) {
        d.out[0] = c.subarray(n)
        break
      }
      d.out.shift()
    }
    d.wake?.()
  }
  const encode = (msg: unknown) => new TextEncoder().encode(JSON.stringify(msg) + '\n')
  const write = (s: Sock, line: Uint8Array) => {
    s.data.out.push(line)
    s.data.outBytes += line.length
    flush(s)
    if (s.data.outBytes > limits.outBytes) drop(s)
  }
  // A notification to many: encoded once, the same bytes to each (flush only takes views of them).
  // ponytail: a notification over limits.outBytes is only logged here and in send; params schemas bound every known
  // source (board text, tracker args, mcp.relay params). A "dropped a" line in hostd.log means a new one: then add a
  // `dropped {method, ids}` notification so the client reads the lost state again.
  const notify = (to: (s: Sock) => boolean, msg: { method: string; params: unknown }) => {
    let line: Uint8Array | undefined
    for (const s of conns) {
      if (!to(s)) continue
      line ??= encode(msg)
      if (line.length > limits.outBytes)
        return console.warn(`duckdock hostd: dropped a ${line.length >> 20} MB ${msg.method} notification`)
      write(s, line)
    }
  }
  const send = (s: Sock, msg: unknown) => {
    if (!conns.has(s)) return
    let line = encode(msg)
    // One message over the cap would cut the connection again on every retry: an answer becomes an error saying
    // so, a notification is dropped (never an event: those come fitted, see fit).
    if (line.length > limits.outBytes) {
      const id = (msg as { id?: unknown }).id
      if (id === undefined)
        return console.warn(
          `duckdock hostd: dropped a ${line.length >> 20} MB ${(msg as { method?: string }).method} notification`,
        )
      line = encode({
        id,
        error: {
          code: -32000,
          message: `answer too large (${line.length >> 20} MB); ask for less (session.events takes limit)`,
        },
      })
    }
    write(s, line)
  }
  // Whether the human is at a computer of some connection (host.here); a change is told to all.
  let here = false
  const presence = () => {
    const now = [...conns].some((c) => c.data.here)
    if (now !== here) o.here((here = now))
    return { here }
  }
  // A connection gone, or closed by hostd: its offers and asks end now, not at Bun's close after terminate().
  const gone = (s: Sock) => {
    clearTimeout(s.data.silence)
    conns.delete(s)
    o.closed(s)
    presence()
  }
  const drop = (s: Sock) => (gone(s), s.terminate())
  // s as one end of a raw stream. Once its answer is written (answered), no RPC, ping or broadcast comes any more. A
  // client that does not keep up makes the stream wait, so tmux pauses its terminal; a stream that does not, s.
  // Its call may have waited: a connection that closed meanwhile, is raw already or sent more before the answer is no
  // stream, and its other end ends at once.
  const raw = (s: Sock): End => {
    if (!conns.has(s) || s.data.raw || s.data.buf) {
      drop(s)
      return { read: (async function* () {})(), write: () => undefined, end() {}, kill() {} }
    }
    // resolves once the queue is at most max bytes, or the connection is closed
    const below = (max: number) =>
      new Promise<void>((r) => {
        const d = s.data
        d.wake = (closed) => void ((closed || d.outBytes <= max) && ((d.wake = undefined), r()))
        d.wake(s.readyState <= 0)
      })
    const read = new ReadableStream<Uint8Array>(
      {
        start: (c) =>
          void (s.data.raw = {
            push: (b) => {
              c.enqueue(b)
              if (c.desiredSize! <= 0) s.pause()
            },
            close: () => c.close(),
          }),
        pull: () => void s.resume(),
        cancel: () => void (s.data.raw = { push() {}, close() {} }),
      },
      new ByteLengthQueuingStrategy({ highWaterMark: RAW_QUEUE }),
    )
    return {
      read,
      write(b) {
        if (s.readyState <= 0) return
        s.data.out.push(b)
        s.data.outBytes += b.length
        flush(s)
        if (s.data.outBytes > RAW_QUEUE) return below(RAW_QUEUE)
      },
      // Only this half closes, then the peer once it has read all. A full close loses the last bytes of a peer that is a
      // Bun process and does not keep up: its paused socket sees the close before them, as a reset.
      end: async () => {
        await below(0)
        if (s.readyState <= 0) return
        const closed = new Promise<void>((r) => (s.data.wake = (gone) => void (gone && r())))
        s.shutdown()
        await within(closed, ALIVE.deadMs, () => {})
      },
      kill: () => s.terminate(),
    }
  }
  // Whether a process that this hostd started is at the other end.
  const ours = (s: Sock) => (s.data.ours ??= o.ours(s.fd))
  // Takes connections on path, each line of theirs to handle. Returns its stop.
  const listen = (path: string, handle: (s: Sock, line: string) => void) => {
    const listener = Bun.listen<Conn>({
      unix: path,
      socket: {
        open(s) {
          const silence = setTimeout(() => drop(s), ALIVE.deadMs)
          silence.unref()
          s.data = { dec: new TextDecoder(), buf: '', out: [], outBytes: 0, subs: new Set(), silence }
          conns.add(s)
        },
        data(s, chunk) {
          if (s.data.raw) return s.data.raw.push(chunk)
          s.data.silence.refresh()
          const str = s.data.dec.decode(chunk, { stream: true })
          if (s.data.buf.length + str.length > limits.inBytes && !str.includes('\n')) {
            // No request is this long: the connection is broken (or hostile); it reconnects.
            send(s, { id: 0, error: { code: -32600, message: `request over ${limits.inBytes >> 20} MB` } })
            gone(s)
            return void s.end()
          }
          if (!str.includes('\n')) return void (s.data.buf += str) // a big line (images) comes in many chunks: split once
          const lines = (s.data.buf + str).split('\n')
          s.data.buf = lines.pop()!
          for (const [i, l] of lines.entries()) {
            if (l.trim()) handle(s, l)
            // a raw connection now: nothing may follow its request before the answer
            if (s.data.raw) return void ((i < lines.length - 1 || s.data.buf) && drop(s))
          }
        },
        drain: flush,
        close: (s) => (gone(s), s.data.raw?.close(), s.data.wake?.(true)),
      },
    })
    return () => {
      listener.stop(true)
      // Now, not after stopAll: no client connects to a hostd that winds down (a successor starts once the lock is free).
      if (existsSync(path)) unlinkSync(path)
      for (const s of conns) clearTimeout(s.data.silence)
      conns.clear()
    }
  }
  return { conns, notify, send, presence, gone, drop, raw, ours, listen }
}
export type Connections = ReturnType<typeof createConnections>
