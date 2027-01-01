// What shared code knows of each agent, as data: hostd and the clients ask these, never `agent === '…'`. Behaviour
// that needs node lives in the agent's adapter (src/adapters/). Free of zod and node imports, as src/protocol/: the app
// bundles it.
import type { MsgKey } from './i18n/index.ts'
import type { AgentId, AgentKind, BoxChoice, HostSettings, Session } from './protocol.ts'
import { agentSettingsOf } from './protocol/host.ts'
import { HostError } from './protocol/rpc/rpc.ts'
import { midTurn } from './protocol/turn.ts'

// askrubberduck's own marketplace (src/kits/marketplaces.ts orders it first).
export const DUCK_MARKET = 'askrubberduck'

export interface AgentTraits {
  // The executable a PATH lookup finds it by.
  exe: string
  // The env var naming its own home dir (its login and config). hostd's sign-in check and the app's login use the
  // agent env's value too, so they see the login its chats use.
  homeEnv: string
  // Its config dir under $HOME when homeEnv is unset; null: none under $HOME (opencode's: kit.config).
  homeDir: string | null
  // Runs Anthropic's models: the other family (otherAgent) is codex, else claude.
  anthropic: boolean
  // It has a plan mode: it reads and plans, and changes nothing until it ends. 'asked': some such agents have none, so
  // only the human's own pick turns it on, never the default; the chat's start says that the agent has none.
  plan: boolean | 'asked'
  // Or the pick that is its plan mode: AgentOption id -> value id (planning).
  planPick?: Record<string, string>
  // It writes the plan as a file in this folder of its home dir.
  planDir?: string
  // Its plugins lie in this folder of its home dir, their skills in them.
  pluginDir?: string
  // It keeps what it cut from a tool's answer in this folder of $XDG_DATA_HOME, all chats' together, and reads it there.
  outputDir?: string
  // It has a read-only mode (claude without write tools, codex's sandbox), so it may review a factory item.
  reviews: boolean
  // hostd reads its usage from its transcripts, so a chat of it with turns and no usage is a missing one.
  transcripts: boolean
  // It lists slash commands (session.commands).
  commands: boolean
  // A command's context is steered into the command's turn; else it waits for the next plain send.
  steersCommand: boolean
  // Accepts a message injected while a turn is already running (session.queue steer).
  steersMidTurn: boolean
  // A chat that leaves bypass asks from its next turn: the running one keeps its policy. false: from the next tool call.
  narrowsNextTurn: boolean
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
  // hostd runs its sign-in (agent.login, AgentModule.login): the clients show its page and code; else its CLI's login
  // runs in a terminal.
  hostLogin: boolean
  // The account kinds its hostd sign-in takes (AgentLogin's ways): console, Anthropic Console's API billing beside the
  // subscription; sso, the organisation's SSO.
  loginWays: { console: boolean; sso: boolean }
  // Its config can limit its sign-in ways (AgentModule.loginPolicy, AgentAuth.policy); the others' CLIs enforce their own.
  loginPolicy: boolean
  // Only its v2 works: a v1 is reinstalled.
  needsV2: boolean
  // Its CLI refuses bypass as root unless this env var is "1" (rootBlocked); null: bypass runs as root.
  rootBypass: string | null
  // Its API key, the other sign-in beside its CLI login: the env var its chats read it from and the host secret behind
  // it (${secret:…}); null: no such key (providers': a key per provider).
  key: { env: string; secret: string } | null
  // Where a kit's parts go (hostd/kits/kits.ts): its home (homeEnv's dir from the host env, else homeDir under $HOME, or
  // config under the XDG config home); dir: a dir of its own under $HOME instead. Each part's folder in it; null: a kit
  // puts no file there (its instructions still reach the chats).
  kit: { dir?: string; config?: string; skills: string; agents?: string; commands?: string } | null
  // Its MCP client waits at least MCP_CALL_SEC for a call of duckdock's server, so session_wait is listed for it and box_run holds its
  // call: claude's
  // has no limit of its own, codex's tool_timeout_sec is set (adapters). false: it gives up sooner.
  longMcp: boolean
  // With the host's codexServer on, its chats of one binary and env share one process (AdapterStart.shared): their env
  // holds nothing of one chat's, so no BROWSER (url.ask) of a chat's.
  sharedServer: boolean
  // The model names and efforts its own subagent start's input takes, as hostd routes one (spawn.native duckdock):
  // claude's Agent tool's enums (sdk-tools AgentInput); null: any id, any effort.
  subagentTakes: { models: readonly string[]; efforts: readonly string[] } | null
  // Its plugins (kit.toml [[plugins]], hostd/kits/plugins.ts): its CLI's argv to add a marketplace (null: it has none; it
  // takes Claude's), to install plugin@marketplace and to uninstall it; dir: install takes the plugin's folder and uninstall
  // its name alone, not plugin@marketplace.
  // null: no plugins (its kit parts still go as files).
  plugins: { add: string[] | null; install: string[]; uninstall: string[]; dir?: true } | null
  // The marketplaces duckdock knows for its CLI (src/kits/marketplaces.ts); null: it adds none of its own.
  markets: { name: string; source: string }[] | null
  // Its kit editor reads the host's own skills of it (kit.capturable).
  capture: boolean
  // The kit editor's note on its plugins; null: none.
  kitNote: MsgKey | null
  // How install-cmd.ts installs it: cask, its Homebrew cask, tried first on macOS; script, the vendor's installer
  // (url, vendor, the shell it needs, then env assignments). update: 'script' runs the installer again, a string its own
  // update (sh -c); null: only brew's or npm's.
  install: { cask: string | null; script: string[]; update: 'script' | { sh: string } | null }
  // Its newest version (hostd/agents/updates.ts): brew's or npm's when they installed it, else its npm package's (npm null:
  // none); null: not checked (opencode's v2 npm versions, 0.0.0-beta-N, don't compare).
  latest: { npm: string | null } | null
  // The fields of its login (AgentAuth.info) that name the login a lost-login notice keeps (hostd/agents/login-loss.ts).
  loginFields: readonly string[]
  // Its CLI's argv to sign in to an MCP server (client/agents/native.ts); null: it says nothing of its servers.
  mcpLogin: string[] | null
  // A kit's setup items for it (kits/setup-kit.ts): codegraph's --target is its name, rtk init -g takes these flags
  // (codex's refuses --auto-patch);
  // null: neither knows it.
  setup: { rtk: string } | null
  // The Advanced section's typed env (app/agents/agents.tsx): its proxy base URL variable (null: it reads no single one)
  // and write-only keys.
  adv: { base: string | null; keys: string[] }
  // Its credits are a balance (AgentUsage.credits), not used of a limit.
  balance: boolean
  // It starts without its shell, and without what else of its own runs a command on the host (AdapterStart.noShell): only
  // such an agent works in a sandbox.
  shellOff: boolean
  // While its chat waits, hostd can renew the chat's prompt cache with a hidden one-shot request (AdapterFactory.warm).
  keepWarm: boolean
  // The human picks the context size where it compacts on its own (AgentSettings.compactAt).
  compactAt: boolean
  // Its compaction takes the human's words on what to keep (session.compact note).
  compactNote: boolean
  // Its chat can be mirrored to claude.ai (Remote Control, session.remote): Claude's own feature, for Claude chats alone.
  remote: boolean
  // The human picks the release channel its own update follows; hostd writes it into its config (AgentModule.setChannel).
  channel: boolean
  // Its next-message suggestion after a turn (Session.suggestion): free, its own and always on (claude's prompt
  // suggestions); paid, one more request, made only with the human's switch on (settings.suggest); null: none.
  suggest: 'free' | 'paid' | null
  // hostd checks each of its calls against the deny rules before the call runs, in bypass too (AdapterStart.denied).
  // false: only the calls that it asks about.
  deniesAll: boolean
  // It writes a running command's output to a file and sends none of it: a client with the command's row open asks
  // hostd for its last lines (client/running.ts followCall).
  callFile: boolean
}

export const AGENT_TRAITS = {
  claude: {
    exe: 'claude',
    homeEnv: 'CLAUDE_CONFIG_DIR',
    homeDir: '.claude',
    anthropic: true,
    plan: true,
    planDir: 'plans',
    pluginDir: 'plugins/cache',
    reviews: true,
    transcripts: true,
    commands: true,
    steersCommand: false,
    steersMidTurn: true,
    narrowsNextTurn: false,
    autoTitle: false,
    providers: false,
    usage: 'plan',
    console: 'console.anthropic.com',
    deviceLogin: false,
    hostLogin: true,
    loginWays: { console: true, sso: true },
    loginPolicy: false,
    needsV2: false,
    rootBypass: 'IS_SANDBOX',
    key: { env: 'ANTHROPIC_API_KEY', secret: 'CLAUDE_API_KEY' },
    kit: { skills: 'skills', agents: 'agents', commands: 'commands' },
    longMcp: true,
    sharedServer: false,
    subagentTakes: { models: ['sonnet', 'opus', 'haiku', 'fable'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    plugins: {
      add: ['claude', 'plugin', 'marketplace', 'add'],
      install: ['claude', 'plugin', 'install'],
      uninstall: ['claude', 'plugin', 'uninstall'],
    },
    markets: [
      { name: DUCK_MARKET, source: 'askrubberduck/skills' },
      { name: 'claude-plugins-official', source: 'anthropics/claude-plugins-official' },
      { name: 'anthropic-agent-skills', source: 'anthropics/skills' },
      { name: 'caveman', source: 'JuliusBrussee/caveman' },
      { name: 'omc', source: 'Yeachan-Heo/oh-my-claudecode' },
      { name: 'ponytail', source: 'DietrichGebert/ponytail' },
      { name: 'diagram-design', source: 'cathrynlavery/diagram-design' },
      { name: 'floorplan', source: 'haydenschmitty/floorplan' },
    ],
    capture: true,
    kitNote: null,
    install: {
      cask: 'claude-code',
      script: ['https://claude.ai/install.sh', 'Anthropic', 'bash'],
      update: { sh: 'PATH=$HOME/.local/bin:$PATH; exec claude update' },
    },
    latest: { npm: '@anthropic-ai/claude-code' },
    loginFields: ['login', 'provider'],
    mcpLogin: ['mcp', 'login'],
    setup: { rtk: '--auto-patch' },
    adv: { base: 'ANTHROPIC_BASE_URL', keys: ['ANTHROPIC_AUTH_TOKEN'] },
    balance: false,
    shellOff: true,
    keepWarm: true,
    compactAt: true,
    compactNote: true,
    remote: true,
    channel: true,
    suggest: 'free',
    deniesAll: true,
    callFile: true,
  },
  codex: {
    exe: 'codex',
    homeEnv: 'CODEX_HOME',
    homeDir: '.codex',
    anthropic: false,
    plan: true,
    reviews: true,
    transcripts: true,
    commands: true,
    steersCommand: true,
    steersMidTurn: true,
    narrowsNextTurn: true,
    autoTitle: true,
    providers: false,
    usage: 'plan',
    console: 'platform.openai.com',
    deviceLogin: true,
    hostLogin: true,
    loginWays: { console: false, sso: false },
    loginPolicy: true,
    needsV2: false,
    rootBypass: null,
    key: { env: 'CODEX_API_KEY', secret: 'CODEX_API_KEY' }, // codex's own: a host's OPENAI_API_KEY for other tools moves no chat
    // Its user skills are $HOME/.agents/skills, whatever CODEX_HOME says (learn.chatgpt.com/docs/build-skills).
    kit: { dir: '.agents', skills: 'skills' },
    longMcp: true,
    sharedServer: true,
    subagentTakes: null,
    plugins: {
      add: ['codex', 'plugin', 'marketplace', 'add'],
      install: ['codex', 'plugin', 'add'],
      uninstall: ['codex', 'plugin', 'remove'],
    },
    markets: [
      { name: DUCK_MARKET, source: 'askrubberduck/skills' },
      { name: 'caveman', source: 'JuliusBrussee/caveman' },
      { name: 'ponytail', source: 'DietrichGebert/ponytail' },
      { name: 'floorplan', source: 'haydenschmitty/floorplan' },
    ],
    capture: true,
    kitNote: null,
    install: {
      cask: 'codex',
      script: ['https://chatgpt.com/codex/install.sh', 'OpenAI', 'sh', 'CODEX_NON_INTERACTIVE=1'],
      update: 'script',
    },
    latest: { npm: '@openai/codex' },
    loginFields: ['login'],
    mcpLogin: ['mcp', 'login'],
    setup: { rtk: '--codex' },
    adv: { base: 'OPENAI_BASE_URL', keys: ['OPENAI_API_KEY'] },
    balance: true,
    shellOff: true,
    keepWarm: false,
    compactAt: false,
    compactNote: false,
    remote: false,
    channel: false,
    suggest: 'paid',
    deniesAll: true,
    callFile: false,
  },
  // homeEnv is its config dir; its history is under $XDG_DATA_HOME/opencode (node/proc.ts vendorData).
  opencode: {
    exe: 'opencode',
    homeEnv: 'OPENCODE_CONFIG_DIR',
    homeDir: null,
    outputDir: 'opencode/tool-output',
    anthropic: false,
    plan: false,
    planPick: { agent: 'plan' },
    reviews: false,
    transcripts: false,
    commands: true,
    steersCommand: false,
    steersMidTurn: true,
    narrowsNextTurn: false,
    autoTitle: false,
    providers: true,
    usage: 'key',
    console: 'console.anthropic.com',
    deviceLogin: false,
    hostLogin: false,
    loginWays: { console: false, sso: false },
    loginPolicy: false,
    needsV2: true,
    rootBypass: null,
    key: null,
    // opencode.ai/docs: skills, agents and commands under its config dir (the singular names are legacy).
    kit: {
      config: 'opencode',
      skills: 'skills',
      agents: 'agents',
      commands: 'commands',
    },
    longMcp: false, // ponytail: opencode's MCP call timeout is not set; set it, then list session_wait
    sharedServer: false,
    subagentTakes: null,
    plugins: null, // its plugins are npm modules in opencode.json, no marketplace
    markets: null,
    capture: true,
    kitNote: 'ke.ocNote',
    // ponytail: no brew for opencode, Homebrew has no v2 yet (beta); add the cask when a v2 formula ships.
    install: { cask: null, script: ['https://opencode.ai/v2/install', 'opencode', 'bash'], update: null },
    latest: null,
    loginFields: ['provider'],
    mcpLogin: ['mcp', 'auth'],
    setup: { rtk: '--auto-patch --opencode' },
    adv: { base: null, keys: [] }, // its provider keys are its sign-in
    balance: false,
    shellOff: true,
    keepWarm: false,
    compactAt: false,
    compactNote: false,
    remote: false,
    channel: false,
    suggest: 'paid',
    deniesAll: true,
    callFile: false,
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
    reviews: false,
    transcripts: false,
    commands: false,
    steersCommand: false,
    steersMidTurn: false,
    narrowsNextTurn: false,
    autoTitle: false,
    providers: false,
    usage: 'plan',
    console: 'aistudio.google.com',
    deviceLogin: false,
    hostLogin: false,
    loginWays: { console: false, sso: false },
    loginPolicy: false,
    needsV2: false,
    rootBypass: null,
    key: { env: 'GEMINI_API_KEY', secret: 'GEMINI_API_KEY' },
    // agy's global customizations (its builtin agy-customizations skill): ~/.gemini/config/skills/<name>/SKILL.md.
    kit: { dir: '.gemini/config', skills: 'skills' },
    longMcp: false,
    sharedServer: false,
    subagentTakes: null,
    // agy plugin install takes a folder (a Claude plugin's too); it has no marketplace of its own
    plugins: { add: null, install: ['agy', 'plugin', 'install'], uninstall: ['agy', 'plugin', 'uninstall'], dir: true },
    markets: null,
    capture: false,
    kitNote: 'ke.agyNote',
    install: {
      cask: 'antigravity-cli',
      script: ['https://antigravity.google/cli/install.sh', 'Google', 'bash'],
      update: null, // agy updates itself; its script leaves an installed one as it is
    },
    latest: { npm: null },
    loginFields: ['login'],
    mcpLogin: null,
    setup: { rtk: '--auto-patch --agent antigravity' },
    adv: { base: null, keys: [] },
    balance: true,
    shellOff: false,
    keepWarm: false,
    compactAt: false,
    compactNote: false,
    remote: false,
    channel: false,
    suggest: null,
    deniesAll: false,
    callFile: false,
  },
  grok: {
    exe: 'grok',
    homeEnv: 'GROK_HOME',
    homeDir: '.grok',
    anthropic: false,
    plan: true,
    reviews: false,
    transcripts: false,
    commands: true,
    steersCommand: false,
    steersMidTurn: true,
    narrowsNextTurn: false,
    autoTitle: false,
    providers: false,
    usage: 'plan',
    console: 'console.x.ai',
    deviceLogin: true,
    hostLogin: false,
    loginWays: { console: false, sso: false },
    loginPolicy: false,
    needsV2: false,
    rootBypass: null,
    key: { env: 'XAI_API_KEY', secret: 'XAI_API_KEY' },
    kit: { skills: 'skills' },
    longMcp: false,
    sharedServer: false,
    subagentTakes: null,
    plugins: null,
    markets: null,
    capture: false,
    kitNote: null,
    install: {
      cask: 'grok-build',
      script: ['https://x.ai/cli/install.sh', 'xAI', 'bash'],
      update: { sh: 'PATH=$HOME/.grok/bin:$HOME/.local/bin:$PATH; exec grok update' },
    },
    latest: { npm: '@xai-official/grok' },
    loginFields: ['login'],
    mcpLogin: ['mcp', 'login'],
    setup: null, // rtk and codegraph have no target for it
    adv: { base: null, keys: [] },
    balance: false,
    shellOff: false,
    keepWarm: false,
    compactAt: false,
    compactNote: false,
    remote: false,
    channel: false,
    suggest: null,
    deniesAll: false,
    callFile: false,
  },
} satisfies Record<AgentKind, AgentTraits>

// An agent over ACP (`acp:<id>`): duckdock knows nothing of it beforehand, so it gets no feature that rests on a fact of
// its own. What it can do comes from its own answers at start.
const ACP_TRAITS: AgentTraits = {
  exe: '',
  homeEnv: '',
  homeDir: null,
  anthropic: false,
  plan: 'asked',
  reviews: false,
  transcripts: false,
  commands: true,
  steersCommand: false,
  steersMidTurn: false,
  narrowsNextTurn: false,
  autoTitle: false,
  providers: false,
  usage: null,
  console: '',
  deviceLogin: false,
  hostLogin: false,
  loginWays: { console: false, sso: false },
  loginPolicy: false,
  needsV2: false,
  rootBypass: null,
  key: null,
  kit: null,
  longMcp: false,
  sharedServer: false,
  subagentTakes: null,
  plugins: null,
  markets: null,
  capture: false,
  kitNote: null,
  install: { cask: null, script: [], update: null },
  latest: null,
  loginFields: [],
  mcpLogin: null,
  setup: null,
  adv: { base: null, keys: [] },
  balance: false,
  shellOff: false,
  keepWarm: false,
  compactAt: false,
  compactNote: false,
  remote: false,
  channel: false,
  suggest: null,
  deniesAll: false,
  callFile: false,
}
// A chat's agent's traits. AGENT_TRAITS itself is for the built-in ones.
export const traitsOf = (a: AgentId): AgentTraits => (isAgent(a) ? AGENT_TRAITS[a] : ACP_TRAITS)

// A new chat keeps warm by its agent's setting on its host (HostSettings.agents), an agent that can only; off by default.
export const keepWarmDefault = (a: AgentId, host: HostSettings | undefined) =>
  traitsOf(a).keepWarm && agentSettingsOf(host, a)?.keepWarm === true
// session.configure's keepWarm (hostd and the mock): it changes alone, and only on an agent that can keep warm.
export const keepWarmCheck = (a: AgentId, p: { keepWarm?: boolean }) => {
  if (Object.keys(p).some((k) => k !== 'session' && k !== 'keepWarm')) throw new Error('keepWarm changes alone')
  if (p.keepWarm && !traitsOf(a).keepWarm) throw new HostError('refused', `${a} cannot keep warm`)
}
// auto: a chat of a host before 0.18.0 may name its hosts itself.
type AnyBox = { host?: unknown; sandbox?: boolean; pool?: boolean; auto?: unknown }
export const boxSet = (box: AnyBox | undefined) => !!(box?.host || box?.sandbox || box?.pool || box?.auto) // {}: as ever
// A sandbox takes an agent that starts without a shell of its own (hostd and the mock).
export const boxCheck = (a: AgentId, box: AnyBox | undefined) => {
  if (box?.sandbox && !traitsOf(a).shellOff)
    throw new HostError(
      'refused',
      `${a} does not work in a sandbox: duckdock cannot turn its own shell off, and that one runs on the host itself. Pick another agent, or turn the sandbox off`,
    )
}
// A new chat's while its host is in a pool: only for a chat that the human starts without a choice.
export const boxDefault = (pool: boolean | undefined): BoxChoice | undefined => (pool ? { pool: true } : undefined)

// session.compact's note (hostd and the mock): only for an agent whose compaction takes one.
export const compactCheck = (a: AgentId, p: { note?: string }) => {
  if (p.note && !traitsOf(a).compactNote)
    throw new HostError('refused', `${a} takes no instructions for a compaction; send /compact alone`)
}
export const compactText = (note?: string) => (note ? `/compact ${note}` : '/compact') // its turn's user text

// What keeps a chat's agent as it is (session.configure agent), hostd's rule, the mock's and the clients': kind, a
// factory or review chat, picked for its role; released; turn, one runs or a limit's resume is on its way; background,
// tasks that would end with the agent. A fork before its first message (Session.agentOpen) is never held.
export type AgentHeld = 'kind' | 'released' | 'turn' | 'background'
export const agentHeld = (
  s: Pick<Session, 'agentOpen' | 'kind' | 'status' | 'bg'> & { resuming?: boolean },
): AgentHeld | undefined =>
  s.agentOpen
    ? undefined
    : s.kind !== 'chat'
      ? 'kind'
      : s.status === 'released'
        ? 'released'
        : midTurn(s.status) || s.resuming
          ? 'turn'
          : s.bg
            ? 'background'
            : undefined
const HELD: Record<AgentHeld, string> = {
  kind: 'a factory or review chat keeps its agent',
  released: 'the chat is released; reclaim it first',
  turn: "a chat's agent changes only between turns; finish or interrupt the turn first",
  background: 'the agent has background tasks that would end with it; stop them first',
}
// A chat whose permission stays as it is: a factory or review chat's, picked for its role, a released one's, and a
// read-only one's, which no permission widens. session.configure permission, hostd's and the mock's, and the clients' chip.
export const permissionFixed = (s: Parameters<typeof agentHeld>[0] & Pick<Session, 'readOnly'>) => {
  const held = agentHeld(s)
  return !!s.readOnly || held === 'kind' || held === 'released'
}
export const permissionCheck = (s: Parameters<typeof permissionFixed>[0]) => {
  if (permissionFixed(s))
    throw new HostError('refused', 'a factory, review, released or read-only chat keeps its permission')
}
export const agentSwitchCheck = (s: Parameters<typeof agentHeld>[0], p: { permission?: unknown }) => {
  const held = agentHeld(s)
  if (held) throw new HostError(held === 'kind' ? 'refused' : 'busy', HELD[held])
  if (p.permission && !s.agentOpen) throw new HostError('refused', 'a chat with messages keeps its permission')
}

// session.remote's on (hostd and the mock); off is never refused.
export const REMOTE_CLAUDE_ONLY = 'only a Claude chat can use it; open this chat in the duckdock remote panel'
// open: its agent has not read the chat's history (a fork, a rewind, a move): the next message from duckdock brings it.
export const remoteCheck = (a: AgentId, p: { on: boolean }, open: boolean) => {
  if (p.on && !traitsOf(a).remote) throw new HostError('refused', `Remote Control: ${REMOTE_CLAUDE_ONLY}`)
  if (p.on && open)
    throw new HostError(
      'refused',
      "Remote Control: send a message here first: the agent has not read this chat's history yet",
    )
}

// The chat's agent plans and changes nothing: duckdock's plan mode, or the agent's own pick for it.
export const planning = (s: Pick<Session, 'agent' | 'plan' | 'options'>) => {
  const { planPick }: AgentTraits = traitsOf(s.agent)
  return !!s.plan || Object.entries(planPick ?? {}).some(([id, v]) => s.options?.[id] === v)
}

// What puts an agent in its plan mode, as session opts: duckdock's, or its own pick.
export const planPicks = (a: AgentId): Pick<Session, 'plan' | 'options'> => {
  const { plan, planPick }: AgentTraits = traitsOf(a)
  return plan ? { plan: true } : { ...(planPick && { options: { ...planPick } }) }
}

// A tool kind (protocol.ts Tool) or a name that is an agent's.
export const isAgent = (t: string): t is AgentKind => Object.hasOwn(AGENT_TRAITS, t)

// The factory, reviews and the task matrix run built-in agents alone: a chat of theirs has one.
export const builtIn = (a: AgentId): AgentKind => {
  if (isAgent(a)) return a
  throw new HostError('refused', `${a} runs only plain chats`)
}

// The agents a kit installs for (kit.toml agents): those it puts files for.
export const KIT_AGENTS = (Object.keys(AGENT_TRAITS) as AgentKind[]).filter((a) => AGENT_TRAITS[a].kit)
// The agents a kit installs plugins for (kit.toml [[plugins]]).
export const PLUGIN_AGENTS = (Object.keys(AGENT_TRAITS) as AgentKind[]).filter((a) => AGENT_TRAITS[a].plugins)

// Whether a queued message can be sent right now: either the agent accepts mid-turn steering or no turn is running.
export const canSteerQueued = (s: Pick<Session, 'agent' | 'status'>) =>
  traitsOf(s.agent).steersMidTurn || !midTurn(s.status)
// The human's send mid-turn goes into the running turn: the steer setting is on (turn.ts steersOn), the agent takes one,
// and no queued message waits before it (waiting: those not on their way, this send not counted). One on its way (a
// steer) does not hold it: hostd sends it at that steer's commit. hostd's queue, the mock and the composer's hint.
export const steersNow = (steer: boolean, s: Pick<Session, 'agent' | 'status'>, waiting: number) =>
  steer && waiting === 0 && midTurn(s.status) && canSteerQueued(s)

// Effort levels from the lowest up: every model menu lists a model's levels in this order. A level not named here goes
// last, in the agent's own order.
const EFFORT_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const rank = (e: string) => {
  const i = EFFORT_RANK.indexOf(e)
  return i < 0 ? EFFORT_RANK.length : i
}
export const byEffort = (efforts: string[]) => efforts.toSorted((a, b) => rank(a) - rank(b))
