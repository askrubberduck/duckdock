import { dirname, join } from 'node:path'

import { gitDirs } from '../node/git.ts'
import { claudeJson } from '../node/proc.ts'
import type { AdapterStart, AgentMcp } from '../protocol.ts'
import { claudeMcpConfig, claudeProjectMcp } from '../schema/external/plugin.ts'
import { readConfig, stdioOf } from './agent-mcp.ts'

// The human's own stdio servers that the chat's relayed ones (AdapterStart.servers) stand for, by command. claude starts its
// own of a name and drops the one given beside it, so each chat had a process of its own. A name would deny the relayed one
// too. A command that a server of another name runs as well stays: denied, both would go. mcpOff's are denied by name.
type Denied = { serverName: string } | { serverCommand: [string, ...string[]] }
export type Start = AdapterStart & { deniedMcp?: Denied[] }
export async function denyOwn<T extends Pick<AdapterStart, 'cwd' | 'env' | 'trusted' | 'servers' | 'mcpOff'>>(
  o: T,
): Promise<T & Pick<Start, 'deniedMcp'>> {
  const { servers = {}, mcpOff = [] } = o
  const named = mcpOff.filter((n) => !Object.hasOwn(servers, n)).map((serverName) => ({ serverName }))
  if (!o.servers) return named.length ? { ...o, deniedMcp: named } : o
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
    relayed = (x: AgentMcp) => Object.hasOwn(servers, x.name),
    kept = new Set(own.filter((x) => !relayed(x)).map((x) => JSON.stringify(argv(x))))
  const twins = own
    .filter(relayed)
    .map(argv)
    .filter((x) => !kept.has(JSON.stringify(x)))
  return { ...o, deniedMcp: [...named, ...twins.map((serverCommand) => ({ serverCommand }))] }
}
