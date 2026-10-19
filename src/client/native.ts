import type { AgentKind } from "../protocol.ts";

// argv run with its executable's dir first in PATH when that is a path: a terminal over `ssh host cmd` has no login
// shell's PATH, and an agent installed as a node script (nvm, bun) finds its node next to it.
export const withDir = (argv: string[]): string[] =>
  argv[0]!.includes("/") ? ["sh", "-c", 'PATH="${1%/*}:$PATH" exec "$@"', "sh", ...argv] : argv;

// The agent's own TUI resuming a released session; runs in the session's dir. exe: session.release's, which knows
// the host's settings path; the bare name (a PATH lookup) from an older hostd.
export const nativeCmd = (agent: AgentKind, id: string, exe: string = agent): string[] =>
  withDir({
    claude: [exe, "--resume", id],
    codex: [exe, "resume", "--no-daemon", id],
    opencode: [exe, "--session", id],
  }[agent]);
