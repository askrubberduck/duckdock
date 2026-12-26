// What a source asks an executor (lend-link.ts): a stream for each ask, whose first line is the ask (lendAsk), then the
// answer's line. This list is all that a source can do here: it never gets the Docker socket.
import { afterAnswer, rpcLine } from '../lines.ts'
import { type LendAsk, lendAsk } from '../params-lend-schema.ts'
import { HostError, type MachineId, type SandboxEngineState } from '../protocol.ts'
import { parse } from '../settings-schema.ts'
import { limits } from './limits.ts'
import { within } from './proc.ts'
import { dockerEngine } from './sandbox-docker.ts'
import type { End } from './splice.ts'

const MAX_LINE = 1 << 20
const text = new TextEncoder()

// The answers of each op.
type Answers = { state: SandboxEngineState }
type Ask<O extends LendAsk['op']> = Extract<LendAsk, { op: O }>

// The executor's half.
export function createLendService({ home, redact }: { home: string; redact: (s: string) => string }) {
  // Trusted: this machine's human chose the sources, so Docker's own isolation is enough.
  const engine = dockerEngine({ id: '', engine: '', home, trusted: true })
  const answers: { [O in LendAsk['op']]: (source: MachineId, a: Ask<O>) => Promise<Answers[O]> } = {
    state: async () => {
      const { error, ...s } = await engine.state(true)
      return { ...s, ...(error && { error: redact(error) }) }
    },
  }
  return async function serve(source: MachineId, s: End) {
    try {
      const read = s.read[Symbol.asyncIterator]()
      let line = ''
      const dec = new TextDecoder()
      while (!line.includes('\n')) {
        const b = await read.next()
        if (b.done || line.length > MAX_LINE) return s.kill()
        line += dec.decode(b.value, { stream: true })
      }
      try {
        const a = parse(lendAsk, JSON.parse(line.slice(0, line.indexOf('\n'))), '')
        void s.write(text.encode(rpcLine({ id: 1, result: await answers[a.op](source, a) })))
      } catch (e) {
        const kind = e instanceof HostError ? { kind: e.kind } : {}
        void s.write(text.encode(rpcLine({ id: 1, error: { message: redact((e as Error).message), ...kind } })))
      }
      void s.end()
    } catch {} // the source went away
  }
}

// The source's half: one ask on a stream of its own.
export async function askLend<O extends LendAsk['op']>(s: End, a: Ask<O>): Promise<Answers[O]> {
  let result: unknown
  try {
    void s.write(text.encode(JSON.stringify(a) + '\n'))
    const first = await within(afterAnswer(s.read, (r) => (result = r)).next(), limits.folderDialMs, () => null)
    if (!first || first.done) throw new HostError('disconnected', 'the host gave no answer')
    return result as Answers[O]
  } finally {
    s.kill()
  }
}
