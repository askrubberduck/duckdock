// What shared code knows of each agent, as data: hostd and the clients ask these, never `agent === '…'`. Behaviour
// that needs node lives in the agent's adapter (src/adapters/). Free of zod and node imports, as protocol.ts: the app
// bundles it.
import type { AgentKind } from './protocol.ts'

export interface AgentTraits {
  // The executable a PATH lookup finds it by.
  exe: string
  // The env var naming its own home dir (its login and config). hostd's sign-in check and the app's login use the
  // agent env's value too, so they see the login its chats use.
  homeEnv: string
  // Its config dir under $HOME when homeEnv is unset; null: none hostd reads.
  homeDir: string | null
  // Runs Anthropic's models: the other family (otherAgent) is codex, else claude.
  anthropic: boolean
  // It has a plan mode: it reads and plans, and changes nothing until it ends.
  plan: boolean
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
  // It runs other providers' models: its model id is provider/model, and its sign-in is a key per provider.
  providers: boolean
  // Its usage: plan limits; key: only with an OpenRouter key; null: none (no usage API).
  usage: 'plan' | 'key' | null
  // The console an API key's per-token usage is billed on.
  console: string
  // Its sign-in offers a choice of the CLI's login or an API key.
  apiChoice: boolean
  // Its CLI can log in with a device code (a remote host has no browser).
  deviceLogin: boolean
  // Only its v2 works: a v1 is reinstalled.
  needsV2: boolean
}

export const AGENT_TRAITS = {
  claude: {
    exe: 'claude',
    homeEnv: 'CLAUDE_CONFIG_DIR',
    homeDir: '.claude',
    anthropic: true,
    plan: true,
    roles: true,
    decides: true,
    commands: true,
    steersCommand: false,
    autoTitle: false,
    providers: false,
    usage: 'plan',
    console: 'console.anthropic.com',
    apiChoice: true,
    deviceLogin: false,
    needsV2: false,
  },
  codex: {
    exe: 'codex',
    homeEnv: 'CODEX_HOME',
    homeDir: '.codex',
    anthropic: false,
    plan: true,
    roles: false,
    decides: false,
    commands: false,
    steersCommand: true,
    autoTitle: true,
    providers: false,
    usage: 'plan',
    console: 'platform.openai.com',
    apiChoice: true,
    deviceLogin: true,
    needsV2: false,
  },
  // homeEnv is its config dir; its history is under $XDG_DATA_HOME/opencode (usage-scan.ts vendorData).
  opencode: {
    exe: 'opencode',
    homeEnv: 'OPENCODE_CONFIG_DIR',
    homeDir: null,
    anthropic: false,
    plan: false,
    roles: false,
    decides: false,
    commands: true,
    steersCommand: false,
    autoTitle: false,
    providers: true,
    usage: 'key',
    console: 'console.anthropic.com',
    apiChoice: false,
    deviceLogin: false,
    needsV2: true,
  },
  // homeEnv is read off the agy binary's strings: no Antigravity doc names a home variable, and agy 1.5.2 keeps its
  // login and conversations in ~/.gemini/antigravity-cli whatever ANTIGRAVITY_APP_DATA_DIR says (tried), so for agy
  // the setting moves nothing. Kept until a documented one exists.
  antigravity: {
    exe: 'agy',
    homeEnv: 'ANTIGRAVITY_APP_DATA_DIR',
    homeDir: null,
    anthropic: false,
    plan: false,
    roles: false,
    decides: false,
    commands: false,
    steersCommand: false,
    autoTitle: false,
    providers: false,
    usage: null,
    console: 'console.anthropic.com',
    apiChoice: false,
    deviceLogin: false,
    needsV2: false,
  },
} satisfies Record<AgentKind, AgentTraits>

// A tool kind (protocol.ts Tool) or a name that is an agent's.
export const isAgent = (t: string): t is AgentKind => Object.hasOwn(AGENT_TRAITS, t)
