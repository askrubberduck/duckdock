// What shared code knows of each agent, as data: hostd and the clients ask these, never `agent === '…'`. Behaviour
// that needs node lives in the agent's adapter (src/adapters/). Free of zod and node imports, as protocol.ts: the app
// bundles it.
import { midTurn, type AgentKind, type Session } from './protocol.ts'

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
  // A factory decision (watch, decide: a claude GateConfig) runs on its models: one turn, no tools.
  decides: boolean
  // It lists slash commands (session.commands).
  commands: boolean
  // A command's context is steered into the command's turn; else it waits for the next plain send.
  steersCommand: boolean
  // Accepts a message injected while a turn is already running (session.queue steer).
  steersMidTurn: boolean
  // It names no chat itself: duckdock asks for a title from the first long message.
  autoTitle: boolean
  // It runs other providers' models: its model id is provider/model, and its sign-in is a key per provider.
  providers: boolean
  // Its usage: plan limits; key: only with an OpenRouter key; null: none (no usage API).
  usage: 'plan' | 'key' | null
  // The console an API key's per-token usage is billed on.
  console: string
  // Its CLI can log in with a device code (a remote host has no browser).
  deviceLogin: boolean
  // hostd runs its sign-in (agent.login, adapters' logins): the clients show its page and code; else its CLI's login
  // runs in a terminal.
  hostLogin: boolean
  // Only its v2 works: a v1 is reinstalled.
  needsV2: boolean
  // Its CLI refuses bypass as root unless this env var is "1" (rootBlocked); null: bypass runs as root.
  rootBypass: string | null
  // Its API key, the other sign-in beside its CLI login: the env var its chats read it from and the host secret behind
  // it (${secret:…}); null: no such key (providers': a key per provider).
  key: { env: string; secret: string } | null
  // Where a kit's parts go (hostd/kits.ts): its dir (env: the variable naming it, from the host env; else dir under
  // $HOME) and each part's folder in it; null: a kit puts no file there (its instructions still reach the chats).
  kit: { env: string | null; dir: string; skills: string; agents?: string; commands?: string } | null
  // Its plugins (kit.toml [[plugins]], hostd/kit-run.ts): its CLI's argv to add a marketplace (null: it has none; it
  // takes Claude's) and to install plugin@marketplace; dir: install takes the plugin's folder, not plugin@marketplace.
  // null: no plugins (its kit parts still go as files).
  plugins: { add: string[] | null; install: string[]; dir?: true } | null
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
    steersMidTurn: true,
    autoTitle: false,
    providers: false,
    usage: 'plan',
    console: 'console.anthropic.com',
    deviceLogin: false,
    hostLogin: false,
    needsV2: false,
    rootBypass: 'IS_SANDBOX',
    key: { env: 'ANTHROPIC_API_KEY', secret: 'CLAUDE_API_KEY' },
    kit: { env: 'CLAUDE_CONFIG_DIR', dir: '.claude', skills: 'skills', agents: 'agents', commands: 'commands' },
    plugins: { add: ['claude', 'plugin', 'marketplace', 'add'], install: ['claude', 'plugin', 'install'] },
  },
  codex: {
    exe: 'codex',
    homeEnv: 'CODEX_HOME',
    homeDir: '.codex',
    anthropic: false,
    plan: true,
    roles: false,
    decides: false,
    commands: true,
    steersCommand: true,
    steersMidTurn: true,
    autoTitle: true,
    providers: false,
    usage: 'plan',
    console: 'platform.openai.com',
    deviceLogin: true,
    hostLogin: true,
    needsV2: false,
    rootBypass: null,
    key: { env: 'CODEX_API_KEY', secret: 'CODEX_API_KEY' }, // codex's own: a host's OPENAI_API_KEY for other tools moves no chat
    // Its user skills are $HOME/.agents/skills, whatever CODEX_HOME says (learn.chatgpt.com/docs/build-skills).
    kit: { env: null, dir: '.agents', skills: 'skills' },
    plugins: { add: ['codex', 'plugin', 'marketplace', 'add'], install: ['codex', 'plugin', 'add'] },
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
    steersMidTurn: true,
    autoTitle: false,
    providers: true,
    usage: 'key',
    console: 'console.anthropic.com',
    deviceLogin: false,
    hostLogin: false,
    needsV2: true,
    rootBypass: null,
    key: null,
    // opencode.ai/docs: skills, agents and commands under its config dir (the singular names are legacy).
    kit: {
      env: 'OPENCODE_CONFIG_DIR',
      dir: '.config/opencode',
      skills: 'skills',
      agents: 'agents',
      commands: 'commands',
    },
    plugins: null, // its plugins are npm modules in opencode.json, no marketplace
  },
  // homeEnv is read off the agy binary's strings: no Antigravity doc names a home variable, and agy 1.5.2 keeps its
  // login and conversations in ~/.gemini/antigravity-cli whatever ANTIGRAVITY_APP_DATA_DIR says (tried), so for agy
  // the setting moves nothing. Kept until a documented one exists.
  antigravity: {
    exe: 'agy',
    homeEnv: 'ANTIGRAVITY_APP_DATA_DIR',
    homeDir: null,
    anthropic: false,
    plan: true,
    roles: false,
    decides: false,
    commands: false,
    steersCommand: false,
    steersMidTurn: false,
    autoTitle: false,
    providers: false,
    usage: 'plan',
    console: 'aistudio.google.com',
    deviceLogin: false,
    hostLogin: false,
    needsV2: false,
    rootBypass: null,
    key: { env: 'GEMINI_API_KEY', secret: 'GEMINI_API_KEY' },
    // agy's global customizations (its builtin agy-customizations skill): ~/.gemini/config/skills/<name>/SKILL.md.
    kit: { env: null, dir: '.gemini/config', skills: 'skills' },
    // agy plugin install takes a folder (a Claude plugin's too); it has no marketplace of its own
    plugins: { add: null, install: ['agy', 'plugin', 'install'], dir: true },
  },
} satisfies Record<AgentKind, AgentTraits>

// A tool kind (protocol.ts Tool) or a name that is an agent's.
export const isAgent = (t: string): t is AgentKind => Object.hasOwn(AGENT_TRAITS, t)

// The agents a kit installs for (kit.toml agents): those it puts files for.
export const KIT_AGENTS = (Object.keys(AGENT_TRAITS) as AgentKind[]).filter((a) => AGENT_TRAITS[a].kit)
// The agents a kit installs plugins for (kit.toml [[plugins]]).
export const PLUGIN_AGENTS = (Object.keys(AGENT_TRAITS) as AgentKind[]).filter((a) => AGENT_TRAITS[a].plugins)

// Whether a queued message can be sent right now: either the agent accepts mid-turn steering or no turn is running.
export const canSteerQueued = (s: Pick<Session, 'agent' | 'status'>) =>
  AGENT_TRAITS[s.agent].steersMidTurn || !midTurn(s.status)
