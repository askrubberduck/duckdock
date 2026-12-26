// What a source asks an executor (lend-link.ts): a stream for each ask, whose first line is the ask (lendAsk), then what
// goes with it, then the answer's line. This list is all that a source can do here: it never gets the Docker socket.
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { afterAnswer, rpcLine } from '../lines.ts'
import { type LendAsk, lendAsk } from '../params-lend-schema.ts'
import { HostError, type MachineId, type SandboxEngineState } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { imageBytes, pullImage } from './image-pull.ts'
import type { createLendBoxes } from './lend-boxes.ts'
import type { LendNeed } from './lend-docker.ts'
import type { LendFiles } from './lend-files.ts'
import { NET_BASE, serveNet } from './lend-net.ts'
import { limits } from './limits.ts'
import { loopbackPorts } from './ports.ts'
import { within } from './proc.ts'
import type { SandboxExec } from './sandbox-docker.ts'
import type { End } from './splice.ts'

const MAX_LINE = 1 << 20
const OUT_MS = 10 * 60_000
const text = new TextEncoder()

// The answers of each op.
type Answers = {
  state: SandboxEngineState
  place: { there: boolean }
  load: {}
  create: { need?: LendNeed; arch?: string }
  up: {}
  remove: {}
  exec: SandboxExec
  out: {}
  net: {}
  netImage: {}
}
type Op = keyof Answers & LendAsk['op']
type Ask<O extends Op> = Extract<LendAsk, { op: O }>

// A stream's bytes, taken a line or a count at a time.
function taker(s: End) {
  const it = s.read[Symbol.asyncIterator]()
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

// The executor's half.
export function createLendService(o: {
  home: string
  redact: (s: string) => string
  boxes: ReturnType<typeof createLendBoxes>
}) {
  const { allow, check, full } = o.boxes
  type Cx = {
    source: MachineId
    e: ReturnType<typeof o.boxes.engineOf>
    take: ReturnType<typeof taker>['take']
    cut: AbortSignal // the source went, or stopped this ask
    raw: (f: (s: End) => Promise<void>) => {} // after the answer the stream is f's
  }
  // What goes with an ask, as a file while f runs.
  async function spooled<T>(bytes: AsyncIterable<Uint8Array>, f: (file: string) => Promise<T>) {
    const file = join(o.home, 'tmp', `lend-${randomBytes(6).toString('hex')}`)
    try {
      const w = Bun.file(file).writer()
      for await (const b of bytes) (void w.write(b), await w.flush())
      await w.end()
      return await f(file)
    } finally {
      await rm(file, { force: true })
    }
  }
  const ok = async (p: Promise<unknown>) => (await p, {})
  const answers: { [O in Op]: (a: Ask<O>, x: Cx) => Answers[O] | Promise<Answers[O]> } = {
    state: async (_, { e }) => {
      const { error, ...s } = await e.state(true)
      return { ...s, ...(error && { error: o.redact(error) }) }
    },
    async place({ name, project }, { source, cut, raw }) {
      const { there, release } = await o.boxes.place(source, name, project, cut)
      raw(async () => {
        if (!cut.aborted) await new Promise((gone) => cut.addEventListener('abort', gone, { once: true }))
        release()
      })
      return { there }
    },
    load: ({ image, parts }, { e, take }) => ok(e.load(image, parts, take)),
    async create({ name, image, dir }, { source, e }) {
      check(source, name)
      const need = await e.need(image)
      if (need) return { need, arch: await e.arch() }
      await e.create(name, image, null, allow(), dir)
      return {}
    },
    async up({ name }, { source, e }) {
      check(source, name)
      await e.up(name, allow())
      await full(source, name)
      check(source, name)
      return {}
    },
    remove: ({ name }, { source }) => ok(o.boxes.remove(source, name)),
    async exec({ name, argv, stdin, op: _, ...x }, { source, e, take, cut }) {
      check(source, name)
      const run = (f?: string) => e.exec(name, argv, { ...x, signal: cut, ...(f && { stdin: Bun.file(f) }) })
      const r = await (stdin === undefined ? run() : spooled(take(stdin), run))
      if (!cut.aborted) check(source, name)
      return r
    },
    out: ({ name, argv, dir, stdin }, { e, take, raw }) =>
      new Promise((answer, fail) => {
        spooled(
          take(stdin),
          (f) => new Promise<void>((done) => answer(raw((s) => e.out(name, argv, dir, f, s).finally(done)))),
        ).catch(fail)
      }),
    net: ({ name }, { e, raw }) => raw((s) => e.net(name, s)),
    netImage: (_, { e, raw }) => raw((s) => e.netImage(s)),
  }
  return async function serve(source: MachineId, s: End) {
    const say = (m: object) => s.write(text.encode(rpcLine({ id: 1, ...m })))
    try {
      const { line, take, rest } = taker(s)
      const first = await line()
      const cut = new AbortController()
      let then: ((s: End) => Promise<void>) | undefined, gone: Promise<void> | undefined
      try {
        const a = parse(lendAsk, JSON.parse(first), '')
        const left = ('stdin' in a && a.stdin) || (a.op === 'load' ? imageBytes(a.parts) : 0)
        // The source sends nothing past what goes with the ask: the stream's end means that it waits no more.
        const watch = () => {
          gone ??= (async () => {
            for await (const _ of rest());
          })()
            .catch(() => {})
            .finally(() => cut.abort())
        }
        if (!left && a.op !== 'out' && a.op !== 'net' && a.op !== 'netImage') watch()
        const cx: Cx = {
          source,
          e: o.boxes.engineOf(source),
          async *take(n) {
            yield* take(n)
            if (a.op === 'exec') watch()
          },
          cut: cut.signal,
          raw: (f) => ((then = f), {}),
        }
        const result = await (answers[a.op] as (a: LendAsk, x: Cx) => unknown)(a, cx)
        void say({ result })
      } catch (e) {
        const kind = e instanceof HostError ? { kind: e.kind } : {}
        void say({ error: { message: o.redact((e as Error).message), ...kind } })
      }
      if (then) await then({ ...s, read: rest() })
      else await s.end()
    } catch {
      s.kill() // the source went away, or its network's image did not get made: its next ask says why
    }
  }
}

// The source's half: one ask on a stream of its own, with what goes with it; signal ends it there too.
async function ask<O extends Op>(
  s: End,
  a: Ask<O>,
  x: { body?: AsyncIterable<Uint8Array>; signal?: AbortSignal; ms?: number } = {},
): Promise<Answers[O]> {
  let result: unknown, failed: unknown
  x.signal?.addEventListener('abort', s.kill, { once: true })
  if (x.signal?.aborted) s.kill()
  try {
    void s.write(text.encode(JSON.stringify(a) + '\n'))
    if (x.body)
      void (async () => {
        for await (const b of x.body!) await s.write(b)
      })().catch((e: unknown) => ((failed = e), s.kill()))
    const next = afterAnswer(s.read, (r) => (result = r)).next()
    const first = await (x.ms ? within(next, x.ms, () => null) : next)
    if (!first || first.done) throw new HostError('disconnected', 'the host gave no answer')
    return result as Answers[O]
  } catch (e) {
    throw failed ?? e
  } finally {
    x.signal?.removeEventListener('abort', s.kill)
    s.kill()
  }
}
export const lendState = (s: End) => ask(s, { op: 'state' }, { ms: limits.folderDialMs })

// An executor's environments, for the source.
export type LendEngine = LendFiles & {
  // Waits for a place there, which the other calls need, until release or signal. there: the box is there already.
  place(name: string, project: string, signal: AbortSignal): Promise<{ there: boolean; release: () => void }>
  create(name: string, image: string): Promise<void>
  up(name: string): Promise<void>
  remove(name: string): Promise<void>
}
// open gives a stream to it, dir is where a box's files lie.
export function lendEngine(o: { open: () => Promise<End>; dir: (box: string) => string }): LendEngine {
  const call = async <O extends Op>(a: Ask<O>, x?: Parameters<typeof ask>[2]) => ask(await o.open(), a, x)
  // The bytes after the answer.
  const raw = async (a: Ask<'net' | 'netImage'>) => {
    const s = await o.open()
    void s.write(text.encode(JSON.stringify(a) + '\n'))
    return serveNet({ ...s, read: afterAnswer(s.read) })
  }
  const nets = new Map<string, Awaited<ReturnType<typeof serveNet>>>()
  const bring = async (image: string, arch: string) => {
    const ctl = new AbortController()
    try {
      const { parts, bytes } = await pullImage(image, arch, ctl.signal)
      await call({ op: 'load', image, parts }, { body: bytes() })
    } finally {
      ctl.abort()
    }
  }
  let making: Promise<unknown> = Promise.resolve() // one create at a time: two may need the same image
  return {
    async place(name, project, signal) {
      const s = await o.open()
      signal.addEventListener('abort', s.kill, { once: true })
      if (signal.aborted) s.kill()
      const a: Ask<'place'> = { op: 'place', name, project }
      void s.write(text.encode(JSON.stringify(a) + '\n'))
      const { there } = await new Promise<Answers['place']>((answered, fail) => {
        const gone = () => fail(new HostError('disconnected', 'the host gave no answer'))
        const read = afterAnswer(s.read, (r) => answered(r as Answers['place']))
        read.next().then((x) => x.done && gone(), fail)
      }).catch((e: unknown) => {
        s.kill()
        throw e
      })
      return { there, release: s.kill }
    },
    create(name, image) {
      const next = making.then(async () => {
        for (let was = ''; ;) {
          const { need, arch = '' } = await call({ op: 'create', name, image, dir: o.dir(name) })
          if (!need) return
          if (need === was) throw new Error(`the ${need === 'net' ? "network's image" : `image ${image}`} was not made`)
          was = need
          if (need === 'net')
            await raw({ op: 'netImage' }).then(
              (n) => n.closed,
              () => {}, // the next create says why
            )
          else await bring(need === 'base' ? NET_BASE : image, arch)
        }
      })
      making = next.catch(() => {})
      return next
    },
    async up(name) {
      await call({ op: 'up', name })
      let net = nets.get(name)
      if (!net) {
        const made = (net = await raw({ op: 'net', name }).catch(async (e: Error) => {
          await call({ op: 'up', name }) // says why
          throw e
        }))
        nets.set(name, made)
        void made.closed.then(() => nets.get(name) === made && nets.delete(name))
      }
      await net.ports(await loopbackPorts())
    },
    async remove(name) {
      nets.get(name)?.kill()
      await call({ op: 'remove', name })
    },
    async out(name, argv, stdin, signal) {
      const s = await o.open()
      const late = AbortSignal.any([signal, AbortSignal.timeout(OUT_MS)])
      late.addEventListener('abort', s.kill, { once: true })
      if (late.aborted) s.kill()
      void s.write(text.encode(JSON.stringify({ op: 'out', name, argv, dir: o.dir(name), stdin: stdin.size }) + '\n'))
      void (async () => {
        for await (const b of stdin.stream()) await s.write(b)
      })().catch(s.kill)
      return (async function* () {
        try {
          yield* afterAnswer(s.read)
        } finally {
          late.removeEventListener('abort', s.kill)
          s.kill()
        }
      })()
    },
    async exec(name, argv, { env = {}, stdin, ms, signal, keep }) {
      const a = { op: 'exec' as const, name, argv, env, ms, dir: o.dir(name), ...(keep && { keep }) }
      const r = call(stdin ? { ...a, stdin: stdin.size } : a, { signal, ...(stdin && { body: stdin.stream() }) })
      return r.catch((e: Error) => {
        if (signal?.aborted) return { code: null, output: '', timedOut: false }
        throw e
      })
    },
  }
}
