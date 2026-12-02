// An agent's own TUI, as hostd (term.attach) and the clients run it. Zod- and node-free: the app bundles it.
import { AGENT_TRAITS } from './agents.ts'
import type { AgentKind } from './protocol.ts'

// argv run with its executable's dir first in PATH when that is a path: a terminal over `ssh host cmd` has no login
// shell's PATH, and an agent installed as a node script (nvm, bun) finds its node next to it.
export const withDir = (argv: string[]): string[] =>
  argv[0]!.includes('/') ? ['sh', '-c', 'PATH="${1%/*}:$PATH" exec "$@"', 'sh', ...argv] : argv

// The agent's own TUI resuming a released session; runs in the session's dir. exe: hostd's, which knows the
// host's settings path; else the bare name (a PATH lookup).
export const nativeCmd = (agent: AgentKind, id: string, exe: string = AGENT_TRAITS[agent].exe): string[] =>
  withDir(
    {
      claude: [exe, '--resume', id],
      codex: [exe, 'resume', '--no-daemon', id],
      opencode: [exe, '--standalone', '--session', id],
      antigravity: [exe, '--conversation', id],
      grok: [exe, '--resume', id],
    }[agent],
  )
