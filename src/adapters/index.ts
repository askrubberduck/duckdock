import type { AdapterFactory, AgentKind, ListModels } from "../protocol.ts";

// Loaded lazily so hostd only pulls in the SDK of the agent it runs.
export const adapters: Record<AgentKind, AdapterFactory> = {
  claude: async (o) => (await import("./claude.ts")).claude(o),
  codex: async (o) => (await import("./codex.ts")).codex(o),
  opencode: async (o) => (await import("./opencode.ts")).opencode(o),
};
export const listers: Record<AgentKind, ListModels> = {
  claude: async (o) => (await import("./claude.ts")).listModels(o),
  codex: async (o) => (await import("./codex.ts")).listModels(o),
  opencode: async (o) => (await import("./opencode.ts")).listModels(o),
};
