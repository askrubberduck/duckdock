// Two ends of a raw byte stream joined both ways: a terminal's connection and its tmux, a synced folder's hops. A
// reader that does not keep up is waited for, so its writer stops. Either end closing ends the other.
import type { Socket } from 'node:net'

import { limits } from '../node/limits.ts'
import { exitOf, pipeWrite } from '../node/proc.ts'
import { HostError } from '../protocol/rpc/rpc.ts'

export interface End {
  read: AsyncIterable<Uint8Array> // ends as the other side closes
  write(b: Uint8Array): Promise<unknown> | undefined // once there is room for more, if there is none now
  end(): unknown // no more comes: once the other side has it all
  kill(): void // now
  cut?: Promise<void> // it was killed, here or there, however little is read or written then
}

// stallMs: an end that takes nothing for so long is dead.
export async function splice(a: End, b: End, stallMs?: number) {
  const stalled = async (p: unknown) => {
    if (!p || !stallMs) return void (await p)
    let timer: Timer | undefined
    const late = new Promise<true>((r) => (timer = setTimeout(() => r(true), stallMs)))
    return Promise.race([Promise.resolve(p).then(() => false), late]).finally(() => clearTimeout(timer))
  }
  let over = false
  const one = async (from: End, to: End) => {
    try {
      for await (const x of from.read) if (over || (await stalled(to.write(x)))) return
    } catch {} // cut: what came before it still goes
    if (!over) await stalled(to.end())
  }
  await Promise.race([one(a, b), one(b, a)])
  over = true
  a.kill()
  b.kill()
}

const MAX_LINE = 1 << 20
// A stream's bytes, taken a line or a count at a time. rest: those that are left.
export function taker(read: AsyncIterable<Uint8Array>) {
  const it = read[Symbol.asyncIterator]()
  let left: Uint8Array = new Uint8Array(0)
  const more = async () => {
    const b = await it.next()
    if (b.done) throw new Error('the stream ended early')
    return b.value
  }
  async function* take(n: number) {
    while (n > 0) {
      if (!left.length) left = await more()
      const b = left.subarray(0, n)
      left = left.subarray(b.length)
      n -= b.length
      yield b
    }
  }
  return {
    take,
    async line() {
      const parts: Uint8Array[] = []
      for (let size = 0; size <= MAX_LINE;) {
        if (!left.length) left = await more()
        const i = left.indexOf(10)
        parts.push(i < 0 ? left : left.subarray(0, i))
        size += left.length
        left = i < 0 ? left.subarray(left.length) : left.subarray(i + 1)
        if (i >= 0) return Buffer.concat(parts).toString()
      }
      throw new Error('a line too long')
    },
    rest: async function* () {
      if (left.length) yield left
      yield* { [Symbol.asyncIterator]: () => it }
    },
  }
}

// As splice, but with each way on its own: one that ends leaves the other open. A cut of either ends both.
export async function through(a: End, b: End) {
  // a write that waits for room there does not see the other end go
  void a.cut?.then(b.kill)
  void b.cut?.then(a.kill)
  const one = async (from: End, to: End) => {
    for await (const x of from.read) await to.write(x)
    await to.end()
  }
  await Promise.all([one(a, b), one(b, a)]).catch(() => {})
  a.kill()
  b.kill()
}

// Two ends of one stream inside this process. A writer waits until its bytes are taken; a kill cuts both ways.
export function endPair(): [End, End] {
  type Way = { q: { b: Uint8Array; took: () => void }[]; over: boolean; wake: () => void }
  let cut = false
  const way = (): Way => ({ q: [], over: false, wake() {} })
  const ways = [way(), way()] as const
  const kill = () => {
    cut = true
    for (const w of ways) {
      for (const x of w.q.splice(0)) x.took()
      w.wake()
    }
  }
  async function* read(w: Way) {
    for (;;) {
      const x = w.q.shift()
      if (x) {
        x.took()
        yield x.b
      } else if (w.over) return
      else if (cut) throw new HostError('disconnected', 'the stream was cut')
      else await new Promise<void>((r) => (w.wake = r))
    }
  }
  const end = (from: Way, to: Way): End => ({
    read: read(from),
    write(b) {
      if (cut || to.over) return
      return new Promise<void>((took) => (to.q.push({ b, took }), to.wake()))
    },
    end: () => ((to.over = true), to.wake()),
    kill,
  })
  return [end(ways[0], ways[1]), end(ways[1], ways[0])]
}

export type Program = Pick<Bun.Subprocess<'pipe', 'pipe'>, 'pid' | 'exited' | 'stdin' | 'stdout' | 'kill'>

const END_MS = 2000 // what a program gets to finish once its stdin ends
export const programEnd = (p: Program): End => ({
  read: outputOf(p, p.stdout.getReader()), // now: until a reader is there, Bun takes in all it writes
  write: (b) => pipeWrite(p, b),
  end: () => {
    try {
      void Promise.resolve(p.stdin.end()).catch(() => {})
    } catch {} // gone
    return Promise.race([exitOf(p), Bun.sleep(END_MS)])
  },
  kill: () => p.kill('SIGKILL'),
})
// Until its end, or limits.eofMs of silence once the program is gone: Bun can lose the end (node/proc.ts). That counts only
// while a read waits, so a slow taker still gets all of it.
async function* outputOf(p: Program, out: ReadableStreamDefaultReader<Uint8Array>) {
  let exited = false,
    arm = () => {}
  void exitOf(p).then(() => ((exited = true), arm()))
  try {
    for (;;) {
      let timer: Timer | undefined
      const lost = new Promise<null>((r) => (arm = () => void (timer = setTimeout(() => r(null), limits.eofMs))))
      if (exited) arm()
      const x = await Promise.race([out.read(), lost]).finally(() => ((arm = () => {}), clearTimeout(timer)))
      if (!x || x.done) return
      yield x.value
    }
  } finally {
    out.cancel().catch(() => {}) // a read whose end got lost still holds the pipe
  }
}

// The socket's own iterator would close it at the other side's end, with what is still to be written.
async function* bytesOf(x: Socket) {
  const q: Uint8Array[] = []
  let over = x.destroyed,
    wake = () => {}
  const end = () => ((over = true), wake())
  x.on('data', (b: Uint8Array) => (q.push(b), x.pause(), wake()))
    .on('end', end)
    .on('close', end)
  for (;;) {
    const b = q.shift()
    if (b) yield b
    else if (over) break
    else {
      x.resume()
      await new Promise<void>((r) => (wake = r))
    }
  }
  if (x.errored) throw x.errored
}

// closed: it is gone, whoever ended it.
export function socketEnd(x: Socket) {
  const closed = new Promise<void>((r) => x.once('close', () => r()))
  x.on('error', () => {}) // the reader throws it: a write to a cut socket must not end hostd
  return {
    closed,
    read: bytesOf(x), // one: what reads its first line leaves the rest
    write(b: Uint8Array) {
      if (x.destroyed || x.write(b)) return
      return new Promise<void>((r) => {
        const go = () => (x.off('drain', go), x.off('close', go), r())
        x.on('drain', go).on('close', go)
      })
    },
    end: () => (x.end(), closed),
    kill: () => x.destroy(),
  }
}

// All of bytes, as they come, into file.
export async function toFile(file: string, bytes: AsyncIterable<Uint8Array>) {
  const w = Bun.file(file).writer()
  for await (const b of bytes) (void w.write(b), await w.flush())
  await w.end()
}
