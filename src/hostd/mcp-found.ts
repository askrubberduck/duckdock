// mcp.found: each agent's own stdio MCP servers on this host (AgentModule.mcpServers), with its agent. An agent whose
// module keeps none, or whose files do not read, gives none. projects: the trusted ones' paths (a project's own file
// is repo content). What leaves goes through redact: a known secret's value in a command, an argument or env is its
// ${secret:NAME}.
import { modules } from '../adapters/index.ts'
import { AGENTS, type FoundMcp, type HostSettings } from '../protocol.ts'
import { envOf } from './remote.ts'

export async function mcpFound(host: HostSettings, projects: string[], redact: <T>(v: T) => T): Promise<FoundMcp[]> {
  const each = await Promise.all(
    AGENTS.map(async (agent) => {
      const read = (await modules[agent]()).mcpServers
      const xs = read ? await read({ env: envOf(host, agent), projects }).catch(() => []) : []
      return xs.map((x) => ({ ...x, agent }))
    }),
  )
  return redact(each.flat())
}
