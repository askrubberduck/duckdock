// A stdio MCP server for tests: one tool, echo, answering its arguments and $ECHO_TAG; never one with hang.
let buf = ''
const out = (m: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  const lines = (buf + chunk).split('\n')
  buf = lines.pop()!
  for (const l of lines) {
    if (!l.trim()) continue
    const m = JSON.parse(l)
    if (m.id === undefined) continue
    if (m.method === 'initialize')
      out({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1' } } })
    else if (m.method === 'tools/list')
      out({ id: m.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] } })
    else if (m.method === 'tools/call' && m.params.arguments?.hang) continue
    else if (m.method === 'tools/call')
      out({
        id: m.id,
        result: { content: [{ type: 'text', text: `${JSON.stringify(m.params.arguments)} ${process.env.ECHO_TAG}` }] },
      })
    else out({ id: m.id, error: { code: -32601, message: 'no' } })
  }
})
