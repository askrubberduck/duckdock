// mcp.found: each agent's own stdio MCP servers on this host (AgentModule.mcpServers), with its agent. An agent whose
// module keeps none, or whose files do not read, gives none. Only a trusted project's own files are read (they are repo
// content); one whose settings do not read is not trusted. What leaves goes through redact: a known secret's value in a
// command, an argument or env is its ${secret:NAME}.
import { modules } from '../../adapters/index.ts'
import { envOf } from '../../node/proc.ts'
import { AGENTS, type FoundMcp } from '../../protocol.ts'
import type { Db } from '../db.ts'
import type { Settings } from '../settings/settings.ts'

export async function mcpFound(settings: Settings, db: Db): Promise<FoundMcp[]> {
  const ok = (id: Parameters<Settings['trusted']>[0]) => {
    try {
      return settings.trusted(id)
    } catch {
      return false
    }
  }
  const host = settings.get({}).host,
    projects = db
      .projects()
      .filter((p) => ok(p.id))
      .map((p) => p.path)
  const each = await Promise.all(
    AGENTS.map(async (agent) => {
      const read = (await modules[agent]()).mcpServers
      const xs = read ? await read({ env: envOf(host, agent), projects }).catch(() => []) : []
      return xs.map((x) => ({ ...x, agent }))
    }),
  )
  return settings.redact(each.flat())
}
