import type { AgentKind } from "../protocol.ts";

// The agent's own TUI resuming a released session; runs in the session's dir.
export const nativeCmd = (agent: AgentKind, id: string): string[] =>
  ({
    claude: ["claude", "--resume", id],
    codex: ["codex", "resume", "--no-daemon", id],
    opencode: ["opencode", "--session", id],
  })[agent];
