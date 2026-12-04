// A JSON-RPC line: one message, one '\n'. Node-free: conn.ts, mcp.ts, hostd and the app's bundle may import it.
export const rpcLine = (m: unknown) => JSON.stringify(m) + '\n'

// A stream's chunks as whole lines: push gives the lines a chunk completed and keeps the partial tail. A big line
// (session.image) comes in many chunks: it is split once. clear: drop the tail (a dead connection's).
export function lineBuffer() {
  let buf = ''
  return {
    push(chunk: string): string[] {
      if (!chunk.includes('\n')) {
        buf += chunk
        return []
      }
      const lines = (buf + chunk).split('\n')
      buf = lines.pop()!
      return lines
    },
    clear: () => void (buf = ''),
  }
}
