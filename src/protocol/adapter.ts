// The adapter port: what an agent's adapter emits, takes and exports. Free of zod and node imports: the app bundles it.
import type { ImageInput, ParamsOf } from '../schema/params/params.ts'
import type { AgentKind } from './base.ts'
import type { AgentUsage, LoginPolicy, UsageWindow } from './host.ts'
import type { ProgramStatus } from './osc-status.ts'
import type { AgentEvent, AgentPermission, ApprovalDecision, BgTask, ImageMime } from './session.ts'
import type { LiveKind } from './turn.ts'
import type { AgentOption, ContextUsage, ModelInfo, TurnUsage } from './usage.ts'

// What adapters emit. hostd owns turn numbering, checkpoints and status, so an adapter only
// reports that the agent finished its turn.
export type AdapterEvent =
  | Extract<
      AgentEvent,
      {
        type:
          | 'assistant_text'
          | 'thinking'
          | 'tool_call'
          | 'tool_result'
          | 'progress'
          | 'approval_request'
          | 'question'
          | 'error'
          | 'notice'
          | 'cleared'
          | 'todos'
          | 'artifact' // a Claude Doc the agent made (doc): the claude adapter's
      }
    >
  | {
      type: 'turn_complete'
      costUsd?: number
      model?: string
      usage?: TurnUsage[]
      proposal?: { id: string; text: string }
      native?: NativeAt
      stopped?: true // the human stopped it outside duckdock (claude.ai): as session.interrupt, the queue waits
    }
  // A running tool call's output as it comes, raw (codex's commandExecution, its MCP calls' progress); hostd sends it on
  // as Notifications.output.
  | { type: 'output'; id: string; chunk: string }
  // Where the agent writes a running call's output, for one that sends no output events (AgentTraits.callFile); hostd
  // reads it when a client asks (session.taskOutput) and stores none of it.
  | { type: 'output_file'; id: string; path: string }
  // The agent's text or thinking as it writes it, raw: id names the block it grows (its completed assistant_text or
  // thinking replaces it); hostd sends the block so far on as Notifications.live and stores none of it. parent: a
  // sub-agent's, as assistant_text's (its call's id); its own completed text or thinking replaces it.
  | { type: 'delta'; kind: LiveKind; id: string; chunk: string; parent?: string }
  // A tool call whose input is still coming; hostd sends it on as Notifications.pending.
  | { type: 'pending'; id: string; name: string }
  // retry: the adapter can confirm that the agent never took the prompt.
  | ({ type: 'usage_limit'; retry?: true } & Pick<Extract<AgentEvent, { type: 'usage_limit' }>, 'message' | 'resetAt'>)
  // The agent withdrew an ask it emitted (codex's serverRequest/resolved, claude's aborted call, opencode's reply from
  // elsewhere, antigravity's cancel); hostd closes it as answered by the agent. One already answered is no-op.
  // allowed: an approval the agent's side allowed (opencode's own TUI): the call runs.
  | { type: 'ask_closed'; id: string; allowed?: true }
  // The human answered an ask outside duckdock (claude.ai) and its call may run already: no answer from here counts any
  // more. ask_closed says which answer it was.
  | { type: 'ask_away'; id: string }
  // A turn began that hostd may not have prompted (a queued send, a task notification); hostd opens one if none is.
  | { type: 'turn_started' }
  // Plan limit windows (merged by label) and credits as the agent reported them mid-chat.
  | { type: 'usage'; windows: UsageWindow[]; credits?: AgentUsage['credits'] }
  // The context window's fill after the agent's last model response; hostd keeps the latest as Session.context.
  | ({ type: 'context' } & ContextUsage)
  // A background task started or changed. outputFile: where the agent says it writes the output; hostd keeps it.
  | { type: 'task'; task: BgTask; outputFile?: string }
  // How many background tasks of any kind the agent process runs now (claude's background_tasks_changed), task
  // events or not: hostd keeps such an agent loaded.
  | { type: 'background'; live: number }
  // The agent left or entered plan mode on its own (claude, once its plan is approved); hostd keeps it as Session.plan.
  | { type: 'plan'; on: boolean }
  // The agent's own name for its session, as it makes or changes one; hostd retitles the chat unless renamed there.
  | { type: 'title'; title: string }
  // The agent's guess at the user's next message, after a turn (claude's prompt suggestions); hostd keeps it as
  // Session.suggestion till the next message.
  | { type: 'suggestion'; text: string }
  // The agent's MCP servers as it reports them, whole each time (claude's init and mcpServerStatus, codex's startup
  // status, opencode's /api/mcp); hostd keeps the troubled ones as Session.mcp.
  | { type: 'mcp'; servers: McpServer[] }
  // Remote Control (Adapter.remote), claude's. said: a message the human wrote there, as the agent took it; hostd stores
  // it as the human's own and never sends it. model: the model picked there, an id of ListModels where one matches.
  // remote_lost: the link ended by itself; final: it will not come back without the human (no login).
  | { type: 'said'; text: string; images?: ImageInput[] }
  | { type: 'model'; model: string }
  | { type: 'remote_lost'; message: string; final?: true }
  // The agent process is gone; hostd drops the adapter and resumes a fresh one on next send.
  // `error` events, by contrast, are logged and the session keeps going.
  // resume: it exited before taking the resumed session back (the id is gone, say); hostd then forgets that id.
  | { type: 'exit'; message: string; resume?: true }

// Agent adapter. One instance per running agent session.
export interface SlashCommand {
  name: string
  description: string
  argumentHint?: string
}
// An agent over ACP as the host's settings name it: its name for the human, and its ACP server's argv.
export interface OwnAgent {
  name: string
  command: string[]
}
// Such an agent refuses until the human signs in. login: the argv that signs in, for a terminal of its host.
export class SignInError extends Error {
  login: string[]
  constructor(message: string, login: string[]) {
    super(message)
    this.login = login
  }
}
export interface AdapterStart {
  cwd: string
  own?: OwnAgent // an agent over ACP (`acp:<id>`), present exactly for one
  permission: AgentPermission
  env?: Record<string, string> // merged and secret-resolved; added on top of hostd's own env
  binary?: string
  model?: string
  effort?: string
  fast?: boolean
  options?: Record<string, string>
  plan?: boolean
  compactAt?: number // the context size, in tokens, where the agent compacts on its own (AGENT_TRAITS compactAt); absent: its own
  disallowedTools?: string[] // tools the agent never gets (claude): a read-only chat's writes
  readOnly?: boolean // a reviewer chat's, a read-only subchat's: codex in a read-only sandbox, opencode's writes denied, antigravity in plan mode; with duckdock's MCP server alone
  // Its commands run in a sandbox (box_run): it gets no shell of its own, and of the MCP servers duckdock's and those in
  // servers alone, as another one may run commands on the host. Only for an agent of AGENT_TRAITS shellOff.
  noShell?: boolean
  shared?: boolean // codex: one app-server for the host's chats of the same binary and env (permissions.codexServer)
  instructions?: string // project prompt
  trusted?: boolean // the project file is trusted: the agent may load the project's own settings and hooks
  costUsd?: number // the chat's stored cost, for an agent whose cost total resumes from its transcript
  // The human's next-message suggestion switch (settings.suggest), read after each turn: present only for an agent
  // whose suggestion costs a request (AGENT_TRAITS suggest 'paid').
  suggest?: () => boolean
  // duckdock's own MCP server (`duckdock mcp`, stdio), named "duckdock", added beside the user's: present when hostd
  // can serve its calls. env: on top of what the agent gives a stdio server.
  mcp?: { command: string; args: string[]; env: Record<string, string> }
  // Names of the agent's own MCP servers not to start in this chat (HostSettings.mcpOff), its config files unchanged. An
  // agent without AgentModule.mcpServers starts them: it has no switch for one server of one run.
  mcpOff?: string[]
  // Project MCP servers (`duckdock mcp --relay <name>`), by name, beside it: none in a read-only chat.
  // The chat is in the pool: a dir that goes first on the PATH of the agent's shell, and an env file that puts it there.
  // A login shell would sort PATH again (hostd/heavy/shim.ts). shell: one in the place of the human's own that does not.
  heavy?: { dir: string; envFile: string; had: string; shell?: string }
  servers?: Record<string, { command: string; args: string[]; env: Record<string, string> }>
  // A long-lived child the adapter spawned in its own process group; hostd kills the group on its next start if it
  // outlives a crash. Returns what to call once the child is gone.
  spawned?: (pid: number) => () => void
  // The agent's own process as it starts, where it is not a spawned child (claude): host.procs links it to its chat.
  agentPid?: (pid: number) => void

  resume?: string // agent session id; a start that fails because it cannot be resumed throws an error with resume: true
  forked?: boolean // the chat came from another one: the name its resumed session has at the start is not the chat's
  emit: (e: AdapterEvent) => void
  // Awaited before each tool runs; hostd takes the turn's start checkpoint on the first call.
  beforeTool: () => Promise<void>
  // hostd checks the agent's own subagent starts against the human's bounds (spawn.native "agent"):
  // present only then. check: an in-process hook asks it (claude's PreToolUse for Agent, Task and Workflow); a string
  // refuses the start, the reason for the agent. hook: the shell command an agent's own hook runs (codex's PreToolUse
  // for spawn_agent): `duckdock hook <file>`, which asks hostd the same (session.subagent). Others ignore it.
  subagent?: { check: (s: SubagentStart) => Promise<SubagentAnswer>; hook: string }
  // The human's deny rules on the calls that the agent does not ask about: present only while a rule denies. An
  // adapter gives check each call before it runs; a string refuses it, the reason for the agent. hook: as subagent's, for
  // an agent whose calls show in its own hook alone (codex); absent without duckdock's MCP server. lines: the commands that
  // the rules name, for an agent that takes them itself, as it does not ask about each (grok).
  denied?: { check: (c: DeniedCall) => string | undefined; hook?: string; lines: string[] }
}
export type DeniedCall = Omit<ParamsOf['session.denied'], 'token'>
// A subagent start as a hook sees it (session.subagent's params). tool: the agent's tool. check: what its model is:
// model, the one it names (an alias as its tool names it); chat, the chat's own (a fork, an agent type that inherits);
// unknown, an agent type the agent does not list; none, nothing to check (a Workflow, whose agents pick their own).
// type: claude's subagent_type, for the reason; call: its tool call's id, which hostd holds as running once allowed.
// aliases: the agent's model aliases and the id each names now (claude's opus: claude-opus-5-5); none: ids alone.
// open: the start names no model of its own (no fork, Workflow, model or type's model), so duckdock may pick one
// (spawn.native duckdock). about: what it is for (claude's description and its prompt's head, codex's task_name).
export type SubagentStart = Omit<ParamsOf['session.subagent'], 'token'>
// hostd's answer to a start (session.subagent). deny: the reason, the start refused. model, effort: what the start
// runs instead, as its input names them; context: what the agent is told of it.
export interface SubagentAnswer {
  deny?: string
  model?: string
  effort?: string
  context?: string
}
// A sent image as an adapter gets it: path is hostd's stored copy (codex reads it from there).
export interface AdapterImage {
  mime: ImageMime
  data: string
  path: string
}
export interface Adapter {
  readonly agentSessionId: string | null
  // Resolves once the agent itself took the text (claude: handed to its CLI; codex: turn/start or turn/steer
  // answered; opencode: the prompt posted; antigravity: the first update of its prompt's turn), rejects if it never will
  // (a stop, an exit, a failure: also reported as events); void: taken at once. session.deliver resolves a message
  // on it. exitPlan starts a new turn in work mode after approval of a completed plan.
  send(text: string, images?: AdapterImage[], exitPlan?: true): void | Promise<void>
  interrupt(): Promise<void>
  // stop: the turn stops next (session.approve's to: a hand-off, or its stop: "Deny and stop"); a hand-off's message goes as
  // it is. hostd interrupts the turn after it too, so an adapter whose agent has no such answer needs nothing.
  approve(id: string, decision: ApprovalDecision, message?: string, stop?: boolean): void
  // Answers a question event it emitted (null: declined); absent on adapters that never ask.
  answer?(id: string, answers: string[][] | null): void
  // The resolved model/effort/fast/options for the next turns (undefined: the agent's own default; fast, plan: off).
  // "restart": it can't take these options live; hostd restarts it before the next turn.
  configure?(c: {
    model?: string
    effort?: string
    fast?: boolean
    options?: Record<string, string>
    plan?: boolean
    // The chat's now; undefined: as it was. A wider one holds from the next ask, a narrower one too, unless AGENT_TRAITS narrowsNextTurn. An
    // ask already open stays the human's.
    permission?: AgentPermission
  }): Promise<void | 'restart'>
  // Starts a compaction, reported like a turn: it ends with turn_complete.
  // note: the human's words on what the summary keeps, only for an agent that takes them (AGENT_TRAITS compactNote).
  compact?(note?: string): void
  commands?(): Promise<SlashCommand[]>
  stopTask?(id: string): Promise<void>
  // Starts an MCP server of its again (session.mcpRestart); its status comes as an mcp event.
  mcpRestart?(name: string): Promise<void>
  // Names the agent's session, through the running agent (without it: import.ts renameAgentSession).
  rename?(title: string): Promise<void>
  // Links the session to its agent's own site (AGENT_TRAITS remote), named name; session: the id of an earlier link, to
  // take up again. Returns the link's id and page. A failure for good is a HostError refused.
  remoteOn?(o: { name: string; session?: string }): Promise<{ id: string; url: string }>
  remoteOff?(): Promise<void>
  stop(): Promise<void>
}
// An agent's MCP server: ok (connected or off), starting, failed (error: the agent's words) or auth (waits for a sign-in,
// `<agent> mcp login <name>`, src/client/agents/native.ts mcpLoginArgv).
export type McpServer = { name: string; state: 'ok' | 'starting' | 'failed' | 'auth'; error?: string }
export type McpTrouble = McpServer & { state: 'failed' | 'auth' }
export const mcpTrouble = (ss: McpServer[]): McpTrouble[] =>
  ss.filter((x): x is McpTrouble => x.state === 'failed' || x.state === 'auth')
// A turn's end in the agent's own session (resume: its id, as AdapterStart's): at, what AdapterFactory.fork cuts after
// (claude: the turn's last transcript entry, codex: the turn's id, opencode: its last assistant message).
export interface NativeAt {
  resume: string
  at: string
}
// fork: a new agent session of src's up to and with its turn at, src left as it is; its id resumes as AdapterStart's.
// signal: the caller gave up (a timeout); the fork stops what it spawned. aside: an aside's fork (Session.aside),
// kept out of the agent's own lists where it can (codex attachToSource).
// warm (AGENT_TRAITS keepWarm): one hidden request on the chat's agent session (resume), sent as its start (o) sends
// one, so it reads the chat's cached prompt and renews it (Session.keepWarm). No tool runs, no transcript stays.
// signal: hostd stops; the request ends. session: the request's own agent session id; usage: its tokens.
export type AdapterFactory = {
  (opts: AdapterStart): Promise<Adapter>
  fork?(
    src: NativeAt,
    o: { cwd: string; binary?: string; env?: Record<string, string>; signal?: AbortSignal; aside?: boolean },
  ): Promise<{ resume: string }>
  warm?(o: WarmStart): Promise<{ session: string; usage: TurnUsage[] }>
}
// A chat's start as a warm request takes it: no events, hooks or processes of a running agent.
export type WarmStart = Omit<AdapterStart, 'emit' | 'beforeTool' | 'subagent' | 'spawned' | 'agentPid'> & {
  resume: string
  signal?: AbortSignal
}
// Each adapter module exports one as listModels. Must not call a model; dies with signal. untrusted: cwd is
// not a trusted project, read no project-level agent config (claude: user settings only; opencode: as at start).
export type ListModels = (o: {
  binary?: string
  own?: OwnAgent // as AdapterStart's
  env?: Record<string, string>
  cwd: string
  signal?: AbortSignal
  untrusted?: boolean
}) => Promise<{ models: ModelInfo[]; options?: AgentOption[] }>
// Each adapter module exports one as listCommands, under the same rules as ListModels.
export type ListCommands = (o: Parameters<ListModels>[0]) => Promise<SlashCommand[]>
// A provider of an agent that runs other providers' models (AGENT_TRAITS.providers: opencode), from its catalog. env:
// the variables it reads a key from; login: a sign-in of its own (a browser, a device code, a cloud profile) through
// its CLI; via: the variable it found a key in on this host; saved: a credential the agent keeps itself.
export interface AgentProvider {
  id: string
  name: string
  env: string[]
  login: boolean
  via?: string
  saved?: boolean
}
// Each adapter module of such an agent exports one as listProviders, under the same rules as ListUsage.
export type ListProviders = (o: Parameters<ListUsage>[0]) => Promise<AgentProvider[]>
// Each adapter module exports one as listUsage, under the same rules as ListModels (always untrusted).
// A sign-in hostd runs on its host for the human (codex's app-server login): browser, a page whose callback listens on
// the host's localhost (so only a client on that machine opens it); device, a page anywhere and the code to type
// there. done: how it ended; cancel ends it; send: the code its page shows, typed back (claude's code page). ways: the
// account kinds its CLI takes (AGENT_TRAITS.loginWays). Each adapter module with one exports it as login.
export type AgentLoginHow = 'browser' | 'device'
export type LoginWays = { console?: boolean; sso?: boolean }
export type AgentLogin = (
  o: Parameters<ListUsage>[0],
  how: AgentLoginHow,
  ways?: LoginWays,
) => Promise<{
  url: string
  code?: string
  done: Promise<{ ok: boolean; error?: string }>
  cancel: () => void
  send?: (code: string) => void
}>
// Reads the agent's LoginPolicy where its config is; null: none. Each adapter module with one exports it as loginPolicy.
export type ReadLoginPolicy = (o: Parameters<ListUsage>[0]) => Promise<LoginPolicy | null>
export type ListUsage = (o: {
  binary?: string
  env?: Record<string, string>
  cwd: string
  signal?: AbortSignal
}) => Promise<Omit<AgentUsage, 'fetchedAt'>>
export type Step =
  | Extract<AgentEvent, { type: 'user' | 'assistant_text' | 'thinking' | 'tool_call' | 'tool_result' | 'todos' }>
  | { type: 'model'; model: string }
export type Found = { cwd: string; title?: string; steps: () => Promise<Step[]>; close?: () => void }
export type ImportOpts = { binary?: string; env?: Record<string, string> }

// An agent's own stored sessions, as its adapter module exports them (AgentModule.importer). session null: its conversations
// cannot be read; no list: it has none to list; rename null: there is no way to name one.
export interface AgentImport {
  session: ((id: string, o: ImportOpts) => Promise<Found | null>) | null
  list?: (dir: string, o: ImportOpts, limit: number) => Promise<{ id: string; title: string; at: number }[]>
  rename: ((id: string, title: string, o: ImportOpts) => Promise<unknown>) | null
}

// An agent's own stdio MCP server on a host, from its config (AgentModule.mcpServers); from: the file, or the project
// path its entry is for. env: a secret-looking name's value is its ${secret:NAME}, never the value.
export type AgentMcp = { name: string; from: string; command: string; args?: string[]; env?: Record<string, string> }
export type FoundMcp = AgentMcp & { agent: AgentKind } // mcp.found's

// What an agent itself says of its sessions that run on the host: for one that sends a terminal in tmux no status of its
// own (osc-status.ts). dir: the folder that changes as one does. pid: the session's process.
export interface AgentLive {
  dir: (env: Record<string, string | undefined>) => string
  list: (o: { binary?: string }) => Promise<{ pid: number; status: ProgramStatus }[]>
}

// An agent's adapter module (src/adapters/<agent>.ts exports it as module, adapters/index.ts loads it lazily): its
// chats, lists, usage and own stored sessions. fork: its own session forks at a turn; login: hostd runs its sign-in
// (AGENT_TRAITS.hostLogin); loginPolicy: its config can limit its sign-in ways (AGENT_TRAITS.loginPolicy); providers:
// it runs other providers' models (AGENT_TRAITS.providers).
export interface AgentModule {
  start: (opts: AdapterStart) => Promise<Adapter>
  fork?: NonNullable<AdapterFactory['fork']>
  warm?: NonNullable<AdapterFactory['warm']>
  listModels: ListModels
  listCommands: ListCommands
  usage: ListUsage
  login?: AgentLogin
  loginPolicy?: ReadLoginPolicy
  providers?: ListProviders
  importer: AgentImport
  // its own MCP servers in its user config and the projects' (projects: the trusted ones' paths, whose files it may
  // read); none: it keeps none to take
  mcpServers?: (o: { env: Record<string, string | undefined>; projects: string[] }) => Promise<AgentMcp[]>
  // Its TUI's args and env that add these MCP servers to its own for one run (nativeCmd); none: it reads them from its
  // config files alone
  nativeMcp?: (mcp: NonNullable<AdapterStart['mcp']>, servers: AdapterStart['servers']) => NativeMcp
  // The npm dist-tag that its own update follows, from its config (hostd/agents/updates.ts readChannel); none: latest
  channel?: (env: Record<string, string | undefined>) => AgentChannel
  // The lowest version of it that each model runs on, as its maker publishes them; none: its refusal names the version
  needs?: (get: typeof fetch) => Promise<Record<string, string>>
  // Sets the release channel in its user config, every other key kept (AGENT_TRAITS.channel: the human picks it in
  // duckdock); null: removes the one duckdock wrote (was), if it is still that. pin: the installed version, which a
  // switch to stable keeps as the lowest it updates to. false: nothing to change.
  setChannel?: (
    env: Record<string, string | undefined>,
    c: DistTag | null,
    o: { was?: DistTag; pin?: string },
  ) => boolean
}
// The release channel an agent follows: managed, its managed settings set it (duckdock's choice cannot win there);
// error, hostd's last write of the human's choice failed (tool.updates channels).
export type AgentChannel = { channel: DistTag; managed?: boolean; error?: string }
// An agent's release channel, as its npm dist-tag.
const DIST_TAGS = ['latest', 'stable'] as const
export type DistTag = (typeof DIST_TAGS)[number]
// The human's pick of it in duckdock: unset, duckdock does not write it (the agent's own config decides).
export const CHANNEL_PICKS = ['unset', ...DIST_TAGS] as const
export type ChannelPick = (typeof CHANNEL_PICKS)[number]
export type NativeMcp = { args?: string[]; env?: Record<string, string> }
