// duckdock's MCP server for one agent, and a project's one relayed: a process of its own over stdio (stdio.ts), or inside
// hostd for an agent whose adapter can take one there (adapters/claude.ts). Either way it calls hostd over its socket.
import { join } from 'node:path'

import { z } from 'zod'

import { duckdockHome } from '../node/home.ts'
import { SCREEN_AGENTS, type ScreenAgents, VERSION } from '../protocol.ts'
import { isObj } from '../schema/settings.ts'
import { listed } from './mcp.ts'
import { hostd, readAskFile } from './rpc.ts'

const VERSIONS = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']
// A JSON-RPC request from the agent: an id and a method (none: a notification or a reply, not answered). A field of
// params that is not what MCP says counts as unset.
const mcpRequest = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z
    .looseObject({
      protocolVersion: z.string().optional().catch(undefined),
      name: z.string().optional().catch(undefined),
      arguments: z.record(z.string(), z.unknown()).optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
})

// One MCP server for one agent. env: what hostd gave it (AdapterStart.mcp); out: a message to the agent.
// --relay <name>: a project MCP server (hostd/mcp/relay.ts), its tools/list and tools/call forwarded as mcp.relay.
export function mcpServer(args: string[], env: Record<string, string | undefined>, out: (m: object) => void) {
  // DUCKDOCK_MCP_TOKEN_FILE: a released chat's TUI (hostd sessions-agent nativeMcp), whose config the human's
  // terminal shows: the token stays in a file only the human reads
  const file = env.DUCKDOCK_MCP_TOKEN_FILE
  const token = env.DUCKDOCK_MCP_TOKEN ?? (file ? readAskFile(file).token : '')
  const write = env.DUCKDOCK_MCP_WRITE === '1',
    tickets = env.DUCKDOCK_MCP_TICKETS === '1',
    reviewer = env.DUCKDOCK_MCP_REVIEWER === '1',
    builder = env.DUCKDOCK_MCP_BUILDER === '1',
    doc = env.DUCKDOCK_MCP_DOC === '1',
    board = env.DUCKDOCK_MCP_BOARD === '1',
    boxed = env.DUCKDOCK_MCP_BOX,
    box = boxed === 'sandbox' ? boxed : boxed === '1',
    screen: false | ScreenAgents = SCREEN_AGENTS.find((x) => x === env.DUCKDOCK_MCP_SCREEN) ?? false,
    terms: false | ScreenAgents = SCREEN_AGENTS.find((x) => x === env.DUCKDOCK_MCP_TERMS) ?? false,
    noted = env.DUCKDOCK_MCP_MEMORY,
    memory: false | 'read' | 'write' = noted === 'read' || noted === 'write' ? noted : false,
    as = env.DUCKDOCK_MCP_BOT,
    bot: false | 'talk' | 'task' = as === 'talk' || as === 'task' ? as : false,
    labs = env.DUCKDOCK_MCP_SUBAGENTS,
    subagents: false | 'start' | 'wait' = labs === 'wait' || labs === 'start' ? labs : false,
    copy = env.DUCKDOCK_MCP_ARTIFACT_COPY,
    artifacts = env.DUCKDOCK_MCP_ARTIFACTS === '1' && { ...(copy && { copy }) }
  const home = env.DUCKDOCK_HOME ?? duckdockHome()
  const rpc = hostd(join(home, 'hostd.sock'))
  const flags = {
    write,
    tickets,
    reviewer,
    builder,
    doc,
    board,
    artifacts,
    subagents,
    box,
    screen,
    terms,
    memory,
    bot,
  }
  const at = args.indexOf('--relay'),
    relayed = at >= 0 ? args[at + 1] : undefined

  async function handle(line: unknown) {
    const { data: m } = mcpRequest.safeParse(line)
    if (!m) return // a notification (initialized, cancelled) or a reply
    const ok = (result: unknown) => out({ id: m.id, result })
    if (relayed && (m.method === 'tools/list' || m.method === 'tools/call'))
      try {
        return ok(
          await rpc('mcp.relay', {
            token,
            server: relayed,
            method: m.method,
            params: (isObj(line) ? line.params : undefined) ?? {},
          }),
        )
      } catch (e) {
        if (m.method === 'tools/call')
          return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true })
        return out({ id: m.id, error: { code: -32603, message: (e as Error).message } })
      }
    switch (m.method) {
      case 'initialize': {
        const asked = m.params?.protocolVersion
        return ok({
          protocolVersion: asked && VERSIONS.includes(asked) ? asked : VERSIONS.at(-1),
          capabilities: { tools: {} },
          serverInfo: { name: relayed ?? 'duckdock', version: VERSION },
        })
      }
      case 'ping':
        return ok({})
      case 'tools/list': // io input: no additionalProperties false, other keys pass as at hostd
        return ok({
          tools: listed(flags).map(({ args, run: _, ...t }) => ({
            ...t,
            inputSchema: (({ $schema: _, ...j }) => j)(z.toJSONSchema(args, { io: 'input' })),
          })),
        })
      case 'tools/call': {
        const t = listed(flags).find((x) => x.name === m.params?.name)
        if (!t) return out({ id: m.id, error: { code: -32602, message: `unknown tool ${m.params?.name}` } })
        // Some agents (codex, opencode) send null for an optional argument: it means unset.
        const raw = Object.fromEntries(Object.entries(m.params?.arguments ?? {}).filter(([, v]) => v !== null))
        try {
          return ok(await t.run(token, raw, rpc))
        } catch (e) {
          return ok({ content: [{ type: 'text', text: (e as Error).message }], isError: true })
        }
      }
    }
    out({ id: m.id, error: { code: -32601, message: `method not found: ${m.method}` } })
  }

  return {
    async take(m: unknown) {
      await handle(m)
        // unanswered, the agent works on without any of these tools
        .catch((e: Error) => {
          const { data } = mcpRequest.safeParse(m)
          console.error(`duckdock mcp: ${data?.method}: ${e.message}`)
          if (data) out({ id: data.id, error: { code: -32603, message: e.message } })
        })
    },
    close: rpc.close,
  }
}
