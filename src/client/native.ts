import type { AgentKind } from "../protocol.ts";

// argv run with its executable's dir first in PATH when that is a path: a terminal over `ssh host cmd` has no login
// shell's PATH, and an agent installed as a node script (nvm, bun) finds its node next to it.
export const withDir = (argv: string[]): string[] =>
  argv[0]!.includes("/") ? ["sh", "-c", 'PATH="${1%/*}:$PATH" exec "$@"', "sh", ...argv] : argv;

// exe: host.status's path for the agent (its settings path, else hostd's PATH lookup); the bare name when unknown.
// A remote login's browser runs here but goes through the host (hostlogin.ts): codex needs no --device-auth.
const LOGIN_ARGS: Record<AgentKind, string[]> = { claude: ["auth", "login"], codex: ["login"], opencode: ["auth", "login"] };
export const loginCmd = (a: AgentKind, exe: string = a) => [exe, ...LOGIN_ARGS[a]];

// The agent's own TUI resuming a released session; runs in the session's dir. exe: session.release's, which knows
// the host's settings path; the bare name (a PATH lookup) from an older hostd.
export const nativeCmd = (agent: AgentKind, id: string, exe: string = agent): string[] =>
  withDir({
    claude: [exe, "--resume", id],
    codex: [exe, "resume", "--no-daemon", id],
    opencode: [exe, "--session", id],
  }[agent]);
