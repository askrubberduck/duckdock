import type { AdapterFactory, AgentKind } from "../protocol.ts";

// Loaded lazily so hostd only pulls in the SDK of the agent it runs.
export const adapters: Record<AgentKind, AdapterFactory> = {
  claude: async (o) => (await import("./claude.ts")).claude(o),
  codex: async (o) => (await import("./codex.ts")).codex(o),
  opencode: async (o) => (await import("./opencode.ts")).opencode(o),
};
