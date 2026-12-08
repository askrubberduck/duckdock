import { AGENT_TRAITS } from '../agents.ts'
import type { AdapterFactory, AgentKind, AgentLogin, AgentModule } from '../protocol.ts'

// Each agent's module, loaded lazily so hostd only pulls in the SDK of the agent it runs.
export const modules: Record<AgentKind, () => Promise<AgentModule>> = {
  claude: async () => (await import('./claude.ts')).module,
  codex: async () => (await import('./codex.ts')).module,
  opencode: async () => (await import('./opencode.ts')).module,
  antigravity: async () => (await import('./antigravity.ts')).module,
  grok: async () => (await import('./grok.ts')).module,
}

// An agent's chats as hostd starts them. Its fork loads the module first: one without a fork fails, and the chat
// takes the transcript instead (sessions-agent.ts nativeFork).
export const adapterOf = (a: AgentKind): AdapterFactory =>
  Object.assign(async (o: Parameters<AdapterFactory>[0]) => (await modules[a]()).start(o), {
    fork: async (...f: Parameters<NonNullable<AdapterFactory['fork']>>) => {
      const fork = (await modules[a]()).fork
      if (!fork) throw new Error(`${a} has no fork`)
      return fork(...f)
    },
    warm: async (o: Parameters<NonNullable<AdapterFactory['warm']>>[0]) => {
      const warm = (await modules[a]()).warm
      if (!warm) throw new Error(`${a} cannot keep warm`)
      return warm(o)
    },
  })
// The sign-in hostd runs for an agent (AGENT_TRAITS.hostLogin, agent.login); undefined: it signs in through its CLI.
export const loginOf = (a: AgentKind): AgentLogin | undefined =>
  AGENT_TRAITS[a].hostLogin
    ? async (o, how, ways) => {
        const login = (await modules[a]()).login
        if (!login) throw new Error(`${a} has no sign-in of hostd's`)
        return login(o, how, ways)
      }
    : undefined
