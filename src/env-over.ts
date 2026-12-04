// Free of zod and node: hostd, the app and the TUI import it.
import type { AgentKind, HostSettings } from './protocol.ts'

// The env layers of a process, lowest first; the one owner of their order.
type Env = Record<string, string>
export const envOver = (l: {
  process?: Record<string, string | undefined>
  shared?: Env // dock.env as it runs here (repoEnv's)
  host?: Pick<HostSettings, 'env' | 'agents'>
  agent?: AgentKind
  repo?: Env
  file?: Env
  local?: Env
  own?: Env // the chat's, or an MCP server's
}) =>
  ({
    ...l.process,
    ...l.shared,
    ...l.host?.env,
    ...(l.agent && l.host?.agents?.[l.agent]?.env),
    ...l.repo,
    ...l.file,
    ...l.local,
    ...l.own,
  }) as Env
