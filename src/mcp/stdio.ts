// `duckdock mcp`: an agent's MCP server (server.ts) over its stdin and stdout.
import { lineBuffer, rpcLine } from '../lib/lines.ts'
import { mcpServer } from './server.ts'

export async function main() {
  const out = (m: object) => process.stdout.write(rpcLine({ jsonrpc: '2.0', ...m }))
  const server = mcpServer(process.argv, process.env, out)
  const buf = lineBuffer()
  const inflight = new Set<Promise<unknown>>()
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    for (const l of buf.push(chunk)) {
      if (!l.trim()) continue
      let m: unknown
      try {
        m = JSON.parse(l)
      } catch {
        out({ id: null, error: { code: -32700, message: 'parse error' } })
        continue
      }
      const h = server.take(m).finally(() => inflight.delete(h))
      inflight.add(h)
    }
  })
  process.stdin.on('end', () => void Promise.allSettled(inflight).then(() => process.exit(0))) // answers still due go out first
}
