import { dirname, join } from 'node:path'

import { gitDirs } from '../node/git.ts'
import { claudeJson } from '../node/proc.ts'
import type { AdapterStart, AgentMcp } from '../protocol.ts'
import { claudeMcpConfig, claudeProjectMcp } from '../schema/external/plugin.ts'
import { readConfig, stdioOf } from './agent-mcp.ts'

// The commands of the human's own stdio servers that do not start in the chat: those turned off (AdapterStart.mcpOff) and
// those that the chat's relayed ones (AdapterStart.servers) stand for. claude
// starts its own of a name and drops the one given beside it, so each chat had a process of its own. Denied by command: a
// name would deny the relayed one too. A command that a server of another name runs as well stays: denied, both would go.
export type Start = AdapterStart & { twins?: [string, ...string[]][] }
export async function twin<T extends Pick<AdapterStart, 'cwd' | 'env' | 'trusted' | 'servers' | 'mcpOff'>>(
  o: T,
): Promise<T & Pick<Start, 'twins'>> {
  const { servers = {}, mcpOff = [] } = o
  if (!o.servers && !mcpOff.length) return o
  const c = await readConfig(claudeJson({ ...process.env, ...o.env }), JSON.parse, claudeMcpConfig),
    git = gitDirs(o.cwd)?.common
  const own = [
    c?.mcpServers,
    // its local scope: a worktree has its repo's
    ...[...new Set([o.cwd, ...(git ? [dirname(git)] : [])])].map((p) => c?.projects?.[p]?.mcpServers),
    // approved or not: claude asks nobody here, and runs them
    o.trusted ? (await readConfig(join(o.cwd, '.mcp.json'), JSON.parse, claudeProjectMcp))?.mcpServers : null,
  ].flatMap((x) => stdioOf('', x))
  const argv = (x: AgentMcp): [string, ...string[]] => [x.command, ...(x.args ?? [])],
    gone = (x: AgentMcp) => Object.hasOwn(servers, x.name) || mcpOff.includes(x.name),
    kept = new Set(own.filter((x) => !gone(x)).map((x) => JSON.stringify(argv(x))))
  return {
    ...o,
    twins: own
      .filter(gone)
      .map(argv)
      .filter((x) => !kept.has(JSON.stringify(x))),
  }
}
