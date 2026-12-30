// Free of zod and node: hostd, the app and the TUI import it.
import type { AgentId, HostSettings } from '../protocol.ts'
import { agentSettingsOf } from '../protocol/host.ts'

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// The env layers of a process, lowest first; the one owner of their order.
type Env = Record<string, string>
export const envOver = (l: {
  process?: Record<string, string | undefined>
  shared?: Env // dock.env as it runs here (repoEnv's)
  host?: Pick<HostSettings, 'env' | 'agents'>
  agent?: AgentId
  repo?: Env
  file?: Env
  local?: Env
  own?: Env // the chat's, or an MCP server's
}) =>
  ({
    ...l.process,
    ...l.shared,
    ...l.host?.env,
    ...(l.agent && agentSettingsOf(l.host, l.agent)?.env),
    ...l.repo,
    ...l.file,
    ...l.local,
    ...l.own,
  }) as Env
