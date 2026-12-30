// A host's containers, for the chat's host: each ask (box/serve.ts) is a stream of its own, whose end ends it there too.
// The chat's own host is asked the same way. What the other host lacks goes there with the first create: the images, and
// the network's.
import { afterAnswer } from '../../lib/lines.ts'
import { Duration } from '../../lib/time.ts'
import { limits } from '../../node/limits.ts'
import { within } from '../../node/proc.ts'
import { HostError, type PoolRoom } from '../../protocol.ts'
import { loopbackPorts } from '../ports.ts'
import type { End } from '../splice.ts'
import type { BoxExec } from './engine.ts'
import { pullImage } from './image-pull.ts'
import { turns } from './in-turn.ts'
import { NET_BASE, type Reach, serveNet } from './net.ts'
import type { Answers, Ask, Op } from './serve.ts'

const OUT_MS = 10 * Duration.Minute
const SHUT_MAX = 20

// The ask is on its way; signal cuts the stream. off: it does no more.
function begin<O extends Op>(s: End, a: Ask<O>, signal?: AbortSignal) {
  signal?.addEventListener('abort', s.kill, { once: true })
  if (signal?.aborted) s.kill()
  void s.write(new TextEncoder().encode(JSON.stringify(a) + '\n'))
  return () => signal?.removeEventListener('abort', s.kill)
}
async function ask<O extends Op>(
  s: End,
  a: Ask<O>,
  x: { body?: AsyncIterable<Uint8Array>; signal?: AbortSignal; ms?: number } = {},
): Promise<Answers[O]> {
  let result: unknown, failed: unknown
  const off = begin(s, a, x.signal)
  try {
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
    off()
    s.kill()
  }
}
export const boxState = (s: End) => ask(s, { op: 'state' }, { ms: limits.folderDialMs })
export const boxThere = (s: End) => ask(s, { op: 'state', ping: true }, { ms: limits.folderDialMs })

// A container there. Its calls but remove need its place. dir: where its files lie.
export type BoxAt = {
  dir: string
  sandbox: boolean
  shut(): string[] // what was asked for since the last call, and is not open to it
  create(image: string, work?: string): Promise<void> // work: the folder that the image has the files in
  up(): Promise<void>
  remove(): Promise<void>
  // argv in dir. Past ms all in it is killed.
  exec(
    argv: string[],
    x: { env?: Record<string, string>; stdin?: Blob; ms: number; signal?: AbortSignal },
  ): Promise<BoxExec>
  // argv in a terminal, until either end goes: a BoxTyped a line there, what it shows back.
  tty(argv: string[], x: { cols: number; rows: number }): Promise<End>
  // What argv writes, as it comes; a failure or a cut throws.
  out(argv: string[], stdin: Blob, signal: AbortSignal): Promise<AsyncIterable<Uint8Array>>
  // Its files as an image, which image finds: those of tree.
  commit(image: string, project: string, tree: string): Promise<void>
}
export type BoxPort = {
  image(image: string): Promise<{ tree?: string }>
  room(): Promise<PoolRoom>
  leave(): Promise<unknown> // no chat here runs commands there any more
  // sites: what a sandbox may reach, null: the public internet.
  at(name: string, o: { dir: string; sandbox: boolean; sites?: () => ReadonlySet<string> | null }): BoxAt
  // Waits for a place there until release or signal. there: the container is there already.
  place(a: Omit<Ask<'place'>, 'op'>, signal: AbortSignal): Promise<{ there: boolean; release: () => void }>
  stop(): void // the networks that this host gives
}
// open gives a stream to that host.
export function boxPort(open: () => Promise<End>): BoxPort {
  const call = async <O extends Op>(a: Ask<O>, x?: Parameters<typeof ask>[2]) => ask(await open(), a, x)
  // The bytes after the answer are a network. What a sandbox may reach is decided here, never there.
  const net = async (a: Ask<'net' | 'netImage'>, reach: () => Reach) => {
    const s = await open()
    begin(s, a)
    return serveNet({ ...s, read: afterAnswer(s.read) }, reach)
  }
  const nets = new Map<string, Awaited<ReturnType<typeof serveNet>>>(),
    shuts = new Map<string, Set<string>>() // by container
  const shut = (name: string, what: string) => {
    const its = shuts.get(name) ?? new Set()
    shuts.set(name, its)
    // code that nobody trusts chose the words, and the agent reads them
    if (its.size < SHUT_MAX && /^[a-z0-9.:_-]{1,260}$/.test(what)) its.add(what)
  }
  const bring = async (image: string, arch: string) => {
    const ctl = new AbortController()
    try {
      const { parts, bytes } = await pullImage(image, arch, ctl.signal)
      await call({ op: 'load', image, parts }, { body: bytes() })
    } finally {
      ctl.abort()
    }
  }
  const making = turns<'create'>() // two may need the same image
  return {
    image: (image) => call({ op: 'image', image }),
    room: () => call({ op: 'room' }, { ms: limits.poolRoomMs }),
    leave: () => call({ op: 'leave' }),
    async place(a, signal) {
      const s = await new Promise<End>((got, fail) => {
        const cut = () => fail(signal.reason)
        signal.addEventListener('abort', cut, { once: true })
        if (signal.aborted) return cut()
        // one that opens past signal goes at once
        open()
          .then((x) => (signal.aborted ? x.kill() : got(x)), fail)
          .finally(() => signal.removeEventListener('abort', cut))
      })
      begin(s, { op: 'place', ...a }, signal)
      const { there } = await new Promise<Answers['place']>((answered, fail) => {
        const gone = () => fail(new HostError('disconnected', 'the host gave no answer'))
        const read = afterAnswer(s.read, (r) => answered(r as Answers['place']))
        read.next().then((x) => x.done && gone(), fail)
      }).catch((e: unknown) => {
        s.kill()
        throw signal.aborted ? signal.reason : e // the cut is this side's own
      })
      return { there, release: s.kill }
    },
    at: (name, { dir, sandbox, sites }) => ({
      dir,
      sandbox,
      shut() {
        const l = [...(shuts.get(name) ?? [])]
        shuts.delete(name)
        return l
      },
      create: (image, work) =>
        making('create', async () => {
          for (let was = ''; ;) {
            const { need, arch = '' } = await call({ op: 'create', name, image, dir, ...(work && { work }) })
            if (!need) return
            if (need === was)
              throw new Error(`the ${need === 'net' ? "network's image" : `image ${image}`} was not made`)
            was = need
            if (need === 'net')
              await net({ op: 'netImage' }, () => 'public').then(
                (n) => n.closed,
                () => {}, // the next create says why
              )
            else await bring(need === 'base' ? NET_BASE : image, arch)
          }
        }),
      async up() {
        const { network } = await call({ op: 'up', name })
        if (!network) return
        let on = nets.get(name)
        const reach = (): Reach => {
          const some = sandbox && sites?.()
          return some ? { sites: some, shut: (what) => shut(name, what) } : sandbox ? 'public' : 'all'
        }
        if (!on) {
          const made = (on = await net({ op: 'net', name }, reach).catch(async (e: Error) => {
            await call({ op: 'up', name }) // says why
            throw e
          }))
          nets.set(name, made)
          void made.closed.then(() => nets.get(name) === made && nets.delete(name))
        }
        if (!sandbox) await on.ports(await loopbackPorts())
      },
      async remove() {
        nets.get(name)?.kill()
        await call({ op: 'remove', name })
      },
      async out(argv, stdin, signal) {
        const s = await open()
        const late = AbortSignal.any([signal, AbortSignal.timeout(OUT_MS)])
        const off = begin(s, { op: 'out', name, argv, dir, stdin: stdin.size }, late)
        void (async () => {
          for await (const b of stdin.stream()) await s.write(b)
        })().catch(s.kill)
        return (async function* () {
          try {
            yield* afterAnswer(s.read)
          } finally {
            off()
            s.kill()
          }
        })()
      },
      async tty(argv, x) {
        const s = await open()
        begin(s, { op: 'tty', name, argv, dir, ...x })
        const read = afterAnswer(s.read)
        try {
          const first = await read.next()
          if (first.done) throw new HostError('disconnected', 'the host gave no answer')
          const all = async function* () {
            yield first.value
            yield* read
          }
          return { ...s, read: all() }
        } catch (e) {
          s.kill()
          throw e
        }
      },
      async exec(argv, { env = {}, stdin, ms, signal }) {
        const a = { op: 'exec' as const, name, argv, env, ms, dir }
        const r = call(stdin ? { ...a, stdin: stdin.size } : a, { signal, ...(stdin && { body: stdin.stream() }) })
        return r.catch((e: Error) => {
          if (signal?.aborted) return { code: null, output: '', timedOut: false }
          throw e
        })
      },
      commit: async (image, project, tree) => void (await call({ op: 'commit', name, image, project, tree })),
    }),
    stop() {
      for (const n of nets.values()) n.kill()
    },
  }
}
