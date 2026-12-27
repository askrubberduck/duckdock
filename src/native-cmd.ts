// An agent's own TUI, as hostd (term.attach) and the clients run it. Zod- and node-free: the app bundles it.
import { builtIn, traitsOf } from './agents.ts'
import type { AgentId, AgentKind, NativeMcp } from './protocol.ts'

// argv run with its executable's dir first in PATH when that is a path: a terminal over `ssh host cmd` has no login
// shell's PATH, and an agent installed as a node script (nvm, bun) finds its node next to it.
export const withDir = (argv: string[]): string[] =>
  argv[0]!.includes('/') ? ['sh', '-c', 'PATH="${1%/*}:$PATH" exec "$@"', 'sh', ...argv] : argv

// The agent's own TUI resuming a released session; runs in the session's dir. exe: hostd's, which knows the
// host's settings path; else the bare name (a PATH lookup). mcp: the chat's MCP servers as its module adds them.
export const nativeCmd = (
  agent: AgentId,
  id: string,
  exe: string = traitsOf(agent).exe,
  mcp: NativeMcp = {},
): string[] => {
  const env = Object.entries(mcp.env ?? {}).map(([k, v]) => `${k}=${v}`)
  const a = mcp.args ?? []
  const cmds: Record<AgentKind, string[]> = {
    claude: [exe, '--resume', id, ...a],
    codex: [exe, 'resume', '--no-daemon', ...a, id],
    opencode: [exe, '--standalone', '--session', id, ...a],
    antigravity: [exe, '--conversation', id, ...a],
    grok: [exe, '--resume', id, ...a],
  }
  const argv = withDir(cmds[builtIn(agent)])
  return env.length ? ['env', ...env, ...argv] : argv
}
