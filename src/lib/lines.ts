// A JSON-RPC line: one message, one '\n'. Node-free: client/hosts/conn.ts, mcp/mcp.ts, hostd and the app's bundle may import it.
import { HostError, rpcError, type RpcResponse } from '../protocol/rpc/rpc.ts'

export const rpcLine = (m: unknown) => JSON.stringify(m) + '\n'

// A stream's chunks as whole lines: push gives the lines a chunk completed and keeps the partial tail. A big line
// (session.image) comes in many chunks: it is split once. max: a longer line throws. clear: drop the tail (a dead connection's).
const tooLong = () => new HostError('disconnected', 'a line too long')
export function lineBuffer(max = Infinity) {
  let buf = ''
  return {
    push(chunk: string): string[] {
      if (!chunk.includes('\n')) {
        buf += chunk
        if (buf.length > max) throw tooLong()
        return []
      }
      const lines = (buf + chunk).split('\n')
      if (lines.some((l) => l.length > max)) throw tooLong()
      buf = lines.pop()!
      return lines
    },
    clear: () => void (buf = ''),
  }
}

const MAX_HEAD = 8 << 20 // what may come before that answer: the other side may be hostile
// A hostd connection whose call, id 1, makes it a raw stream (term.attach, folders.pipe). First one chunk, maybe empty, once
// hostd answered, then the bytes after the answer. A refusal throws; a connection that closes before it ends with no chunk. answered gets the
// call's result.
export async function* afterAnswer(
  read: AsyncIterable<Uint8Array>,
  answered?: (result: unknown) => void,
): AsyncGenerator<Uint8Array, void, undefined> {
  let head = new Uint8Array(0),
    seen = 0,
    open = false
  for await (const b of read) {
    if (open) {
      yield b
      continue
    }
    const all = new Uint8Array(head.length + b.length)
    ;(all.set(head), all.set(b, head.length))
    head = all
    if ((seen += b.length) > MAX_HEAD) throw new HostError('disconnected', 'no answer from the host')
    // other lines (a notification, a ping) may come before the answer
    for (let i = head.indexOf(10); i >= 0 && !open; i = head.indexOf(10)) {
      const l = new TextDecoder().decode(head.subarray(0, i)).trim()
      head = head.slice(i + 1)
      if (!l) continue
      const m = answer(l)
      if (m && m.id !== 1) continue
      if (!m) throw new HostError('disconnected', 'unreadable answer from the host')
      if (m.error) throw rpcError(m.error)
      answered?.(m.result)
      open = true
      yield head
    }
  }
}
// null: no line of hostd's (a login's banner).
function answer(l: string): Partial<RpcResponse> | null {
  try {
    const m = JSON.parse(l) as ReturnType<typeof answer>
    return typeof m === 'object' ? m : null
  } catch {
    return null
  }
}
