import type {
  AdapterFactory,
  AdapterStart,
  AgentKind,
  AgentLogin,
  ListCommands,
  ListModels,
  ListProviders,
  ListUsage,
  ReadLoginPolicy,
} from '../protocol.ts'

type Fork = Parameters<NonNullable<AdapterFactory['fork']>>
// Loaded lazily so hostd only pulls in the SDK of the agent it runs.
export const adapters: Record<AgentKind, AdapterFactory> = {
  claude: Object.assign(async (o: AdapterStart) => (await import('./claude.ts')).claude(o), {
    fork: async (...a: Fork) => (await import('./claude.ts')).fork(...a),
  }),
  codex: Object.assign(async (o: AdapterStart) => (await import('./codex.ts')).codex(o), {
    fork: async (...a: Fork) => (await import('./codex.ts')).fork(...a),
  }),
  opencode: Object.assign(async (o: AdapterStart) => (await import('./opencode.ts')).opencode(o), {
    fork: async (...a: Fork) => (await import('./opencode.ts')).fork(...a),
  }),
  antigravity: async (o) => (await import('./antigravity.ts')).antigravity(o),
}
export const listers: Record<AgentKind, ListModels> = {
  claude: async (o) => (await import('./claude.ts')).listModels(o),
  codex: async (o) => (await import('./codex.ts')).listModels(o),
  opencode: async (o) => (await import('./opencode.ts')).listModels(o),
  antigravity: async (o) => (await import('./antigravity.ts')).listModels(o),
}
export const commanders: Record<AgentKind, ListCommands> = {
  claude: async (o) => (await import('./claude.ts')).listCommands(o),
  codex: async (o) => (await import('./codex.ts')).listCommands(o),
  opencode: async (o) => (await import('./opencode.ts')).listCommands(o),
  antigravity: async () => [],
}
export const usages: Record<AgentKind, ListUsage> = {
  claude: async (o) => (await import('./claude.ts')).listUsage(o),
  codex: async (o) => (await import('./codex.ts')).listUsage(o),
  opencode: async (o) => (await import('./opencode.ts')).listUsage(o),
  antigravity: async (o) => (await import('./antigravity.ts')).listUsage(o),
}
// An agent without providers of its own (AGENT_TRAITS.providers false) lists none.
export const providerLists: Record<AgentKind, ListProviders> = {
  claude: async () => [],
  codex: async () => [],
  opencode: async (o) => (await import('./opencode.ts')).listProviders(o),
  antigravity: async () => [],
}
// The agents whose sign-in hostd runs itself (agent.login); the others sign in through their CLI in a terminal.
export const logins: Partial<Record<AgentKind, AgentLogin>> = {
  codex: async (o, how) => (await import('./codex.ts')).login(o, how),
}
// The agents whose config can limit their sign-in ways (AgentAuth.policy); the others' CLIs enforce their own.
export const loginPolicies: Partial<Record<AgentKind, ReadLoginPolicy>> = {
  codex: async (o) => (await import('./codex.ts')).loginPolicy(o),
}
