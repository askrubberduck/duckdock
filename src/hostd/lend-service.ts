// What an executor does for a source (lend-engine.ts asks), over their connection (lend-link.ts): a stream for each ask,
// whose first line is the ask (lendAsk), then what goes with it, then the answer's line. This list is all that a source can do here: it never gets the Docker socket.
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'

import { rpcLine } from '../lines.ts'
import { type LendAsk, lendAsk } from '../params-lend-schema.ts'
import { HostError, type MachineId, type SandboxEngineState } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { imageBytes } from './image-pull.ts'
import type { createLendBoxes } from './lend-boxes.ts'
import type { LendNeed } from './lend-docker.ts'
import type { SandboxExec } from './sandbox-docker.ts'
import { type End, taker } from './splice.ts'

const text = new TextEncoder()

// The answers of each op.
export type Answers = {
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
export type Op = keyof Answers & LendAsk['op']
export type Ask<O extends Op> = Extract<LendAsk, { op: O }>

export function createLendService(o: {
  home: string
  redact: (s: string) => string
  boxes: ReturnType<typeof createLendBoxes>
}) {
  const { allow, check, started } = o.boxes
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
      await started(source, name)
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
      const { line, take, rest } = taker(s.read)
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
