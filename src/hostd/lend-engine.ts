// An executor's environments, for the source: each ask of the executor (lend-service.ts) is a stream of its own, whose
// end ends it there too. What the executor lacks goes there with the first create: the images, and the network's.
import { afterAnswer } from '../lines.ts'
import { HostError } from '../protocol.ts'
import { pullImage } from './image-pull.ts'
import { turns } from './in-turn.ts'
import { NET_BASE, serveNet } from './lend-net.ts'
import type { LendFiles } from './lend-scan.ts'
import type { Answers, Ask, Op } from './lend-service.ts'
import { limits } from './limits.ts'
import { loopbackPorts } from './ports.ts'
import { within } from './proc.ts'
import type { End } from './splice.ts'

const OUT_MS = 10 * 60_000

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
    begin(s, a)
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
  const making = turns<'create'>() // two may need the same image
  return {
    async place(name, project, signal) {
      const s = await o.open()
      begin(s, { op: 'place', name, project }, signal)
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
    create: (name, image) =>
      making('create', async () => {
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
      }),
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
      const off = begin(s, { op: 'out', name, argv, dir: o.dir(name), stdin: stdin.size }, late)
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
    async exec(name, argv, { env = {}, stdin, ms, signal }) {
      const a = { op: 'exec' as const, name, argv, env, ms, dir: o.dir(name) }
      const r = call(stdin ? { ...a, stdin: stdin.size } : a, { signal, ...(stdin && { body: stdin.stream() }) })
      return r.catch((e: Error) => {
        if (signal?.aborted) return { code: null, output: '', timedOut: false }
        throw e
      })
    },
  }
}
