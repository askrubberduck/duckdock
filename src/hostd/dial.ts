// A raw connection to another hostd: its bridge over ssh, one call, and from the answer on the bytes alone. Who dials
// whom and what the bytes are is the caller's (folders/link.ts).
import { afterAnswer, rpcLine } from '../lib/lines.ts'
import { limits } from '../node/limits.ts'
import { exitOf, within } from '../node/proc.ts'
import { HostError, isKind, type Method, type Params, type Result } from '../protocol.ts'
import { type End, type Program, programEnd } from './splice.ts'

// How this hostd reaches another one (client/hosts/route.ts): the argv of a connection to it, and Route.forget for it.
export type Way = { argv: string[]; forget?: () => void }

// tooOld: the words for a hostd there that does not know the call.
export function createDialer(tooOld: string) {
  const live = new Set<End>() // each process and connection made here, for stop
  const own = (e: End, gone: Promise<unknown>) => {
    live.add(e)
    void gone.then(() => live.delete(e))
    return e
  }
  // stop ends it.
  const program = (p: Program, stop?: AbortSignal) => {
    const e = own(programEnd(p), exitOf(p))
    stop?.addEventListener('abort', e.kill)
    void exitOf(p).then(() => stop?.removeEventListener('abort', e.kill))
    return e
  }
  // A connection of its own to another hostd, raw from the answer to its one call on. stop ends it, opened or not.
  async function dial<M extends Method>(
    way: Way,
    method: M,
    params: Params<M>,
    stop?: AbortSignal,
  ): Promise<End & { result: Result<M> }> {
    if (stop?.aborted) throw new HostError('disconnected', 'no longer wanted')
    let p
    try {
      p = Bun.spawn(way.argv, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    } catch (e) {
      throw new HostError('disconnected', (e as Error).message)
    }
    let result: unknown
    const c = program(p, stop),
      why = lastLine(p.stderr),
      bytes = afterAnswer(c.read, (r) => (result = r))
    try {
      void c.write(new TextEncoder().encode(rpcLine({ id: 1, method, params })))
      const first = await within<IteratorResult<Uint8Array> | null>(bytes.next(), limits.folderDialMs, () => null)
      if (!first) {
        way.forget?.()
        throw new HostError('disconnected', `no answer in ${limits.folderDialMs / 1000} s`)
      }
      if (first.done) {
        const said = await Promise.race([why, Bun.sleep(500).then(() => '')]) // ssh's shared connection may hold it open
        throw new HostError('disconnected', said || 'the connection closed')
      }
      const read = async function* () {
        yield first.value
        yield* bytes
      }
      return { ...c, read: read(), result: result as Result<M> }
    } catch (e) {
      c.kill()
      throw isKind(e, 'unknown_method') ? new HostError('unknown_method', tooOld) : e
    }
  }

  return {
    own,
    program,
    dial,
    stop: () => {
      for (const e of live) e.kill()
    },
  }
}

async function lastLine(err: ReadableStream<Uint8Array>) {
  const dec = new TextDecoder()
  let tail = ''
  for await (const b of err) tail = (tail + dec.decode(b, { stream: true })).slice(-4000)
  return tail.trim().split('\n').at(-1)!.trim()
}
