// What shared code knows of each agent, as data: hostd and the clients ask these, never `agent === '…'`. Behaviour
// that needs node lives in the agent's adapter (src/adapters/). Free of zod and node imports, as protocol.ts: the app
// bundles it.
import type { AgentKind } from './protocol.ts'

export interface AgentTraits {
  // Runs Anthropic's models: the other family (otherAgent) is codex, else claude.
  anthropic: boolean
  // Its config dir under $HOME when its AGENT_HOME var is unset; null: none hostd reads.
  home: string | null
  // Its chat can be a factory role's or the product's: read-only by its plan mode and denied tools (settings refuse
  // any other).
  roles: boolean
  // A factory decision (watch, decide: WATCH_MODEL's claude:<model>) runs on its models: one turn, no tools.
  decides: boolean
  // It lists slash commands (session.commands).
  commands: boolean
  // A command's context is steered into the command's turn; else it waits for the next plain send.
  steersCommand: boolean
  // It names no chat itself: duckdock asks for a title from the first long message.
  autoTitle: boolean
  // Its model id is provider/model.
  providerModel: boolean
}

export const AGENT_TRAITS = {
  claude: {
    anthropic: true,
    home: '.claude',
    roles: true,
    decides: true,
    commands: true,
    steersCommand: false,
    autoTitle: false,
    providerModel: false,
  },
  codex: {
    anthropic: false,
    home: '.codex',
    roles: false,
    decides: false,
    commands: false,
    steersCommand: true,
    autoTitle: true,
    providerModel: false,
  },
  opencode: {
    anthropic: false,
    home: null,
    roles: false,
    decides: false,
    commands: true,
    steersCommand: false,
    autoTitle: false,
    providerModel: true,
  },
  antigravity: {
    anthropic: false,
    home: null,
    roles: false,
    decides: false,
    commands: false,
    steersCommand: false,
    autoTitle: false,
    providerModel: false,
  },
} satisfies Record<AgentKind, AgentTraits>
