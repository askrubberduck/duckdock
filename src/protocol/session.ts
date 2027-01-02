// A chat: its permission, events, queue, feed marks, plans, diffs, review and the Session itself. Free of zod and node imports: the app bundles it.
import { Duration } from '../lib/time.ts'
import type { HelperId } from '../schema/params/base.ts'
import type { AskOption, ParamsOf, ProjectId, SessionId, WorkspaceId } from '../schema/params/params.ts'
import type { BoxChoice, DockSettings, GateConfig, HostSettings } from '../schema/settings.ts'
import type { ChannelPick, McpTrouble, NativeAt } from './adapter.ts'
import type { Alarm } from './alarm.ts'
import type { Away } from './away.ts'
import type { AgentId, AgentKind } from './base.ts'
import type { FactoryNote, PostAuthor, PostId } from './board.ts'
import type { FactoryCriterion } from './factory/item.ts'
import type { WaitOf } from './factory/waits.ts'
import { agentSettingsOf } from './host.ts'
import type { PoolWait } from './pool.ts'
import type { Child } from './spawn.ts'
import type { TicketBefore } from './tracker.ts'
import { type SessionStatus, shelved } from './turn.ts'
import type { ContextUsage, TurnUsage } from './usage.ts'
import type { Workspace } from './workspace.ts'

// A chat's permission. auto: it asks as ask does, and hostd answers first: the rules, then the host's reviewer
// (reviewVerdict) on what the rules leave unmatched, then the human. A rule's ask goes to the human. An adapter runs an auto chat as ask (AgentPermission).
export const PERMISSIONS = ['bypass', 'ask', 'auto'] as const
export type PermissionMode = (typeof PERMISSIONS)[number]
export type AgentPermission = Exclude<PermissionMode, 'auto'>
// A new chat of an agent with a plan mode starts in it, unless the settings say plan: false. hostd, the mock and the app.
export const planOn = (set?: boolean) => set ?? true
type NoticeKind = 'retry' | 'warning' | 'reroute' | 'compact'
// Who turned the feed off for a chat (Session.feedOff), the widest first: the Labs (every host), its project's
// (ProjectSettings.feed), its workspace, the chat itself.
export type FeedOff = 'labs' | 'project' | 'workspace' | 'chat'
// The one rule, hostd's and the mock's: on, the Labs' and the project's feed; s, a chat with its own flag
// (feedOff 'chat', as stored) and its workspace's.
export const feedOffBy = (
  on: { labs: boolean; project: boolean },
  s: { feedOff?: FeedOff; workspace: { feedOff?: true } },
): FeedOff | undefined =>
  !on.labs
    ? 'labs'
    : !on.project
      ? 'project'
      : s.workspace.feedOff
        ? 'workspace'
        : s.feedOff === 'chat'
          ? 'chat'
          : undefined
// Session.bg, one rule for hostd and the mock: the most of the running tasks and the agent's own count.
export const runningBg = (tasks: readonly Pick<BgTask, 'status'>[] = [], own = 0) =>
  Math.max(tasks.filter((x) => x.status === 'running').length, own)
// A post's tags of chats out of the feed, refused (hostd's and the mock's text): name, the chat's @handle or id.
export const outOfFeed = (out: { name: string; off: FeedOff }[]) =>
  `${out.map((x) => `${x.name} is out of the feed (${x.off === 'chat' ? 'off for it' : `off for its ${x.off}`})`).join('; ')}: untag it`
// A live chat of the project: the feed's chat list shows it, greyed while its feed is off.
export const liveIn = (
  s: { archivedAt?: number; workspace: { projectId: ProjectId; archivedAt?: number } },
  project: ProjectId,
) => s.workspace.projectId === project && !shelved(s)
// A chat that an @<name> in a thread's note calls: a factory line's chat has no tool to answer with.
export const canThread = (s: Pick<Session, 'kind' | 'archivedAt' | 'workspace'>, project: ProjectId) =>
  liveIn(s, project) && s.kind === 'chat'
// A model_switch that changed the chat's agent, not its model alone: the agent after it has none of the chat's context.
export const agentSwitch = (e: AgentEvent) => e.type === 'model_switch' && e.from.agent !== e.to.agent
// The chat's model, one rule for hostd and the clients (the human, 2026-12-05): its last turn that names one (the
// exact version it ran), else the chat's own choice. A turn of an earlier agent names none of this one's.
export const ranModel = (es: readonly SessionEvent[], s: { model?: string }) => {
  const e = es.findLast((x) => (x.type === 'turn_end' && !!x.model) || agentSwitch(x))
  return (e?.type === 'turn_end' && e.model) || s.model
}
// A chat a board post of project may tag (hostd's tags, the app's @ completion): a live one of the project in its feed.
export const taggable = (
  s: { archivedAt?: number; feedOff?: FeedOff; workspace: { projectId: ProjectId; archivedAt?: number } },
  project: ProjectId,
) => liveIn(s, project) && !s.feedOff
export const CODEX_PLAN = 'CodexPlan'
// A chat's status as a send sees it (hostd's live asks, the mock's open approval): a plan proposal, or an ask a hostd
// restart left dead, waits on the human's reply, which ends it: the send runs a turn of its own, settled.
export const sendStatusOf = (
  status: SessionStatus,
  asks: Iterable<{ ev: { type: string; tool?: string }; dead?: boolean }>,
): SessionStatus =>
  [...asks].some((a) => a.dead || (a.ev.type === 'approval_request' && a.ev.tool === CODEX_PLAN)) ? 'idle' : status
// A plan cut for transport (hidden) cannot be implemented from this ask.
export const planOf = (a?: { tool: string; input: unknown; hidden?: number }) => {
  const plan =
    (a?.tool === 'ExitPlanMode' || a?.tool === CODEX_PLAN) && !a.hidden
      ? (a.input as { plan?: unknown } | null)?.plan
      : undefined
  return typeof plan === 'string' && plan ? plan : undefined
}
// session.approve's to, a plan's hand-off (hostd and the mock): a deny, to a live chat that this chat's hand-off made
// (session.create from), never itself; else kind stale. A plan's hand-off is made only while its plan waits. host: to is
// a chat on another host, which this one cannot see: the deny alone.
export const handOffOk = (
  src: SessionId,
  decision: ApprovalDecision,
  to?: { id: SessionId; handoffFrom?: SessionId; archivedAt?: number },
  host?: string,
) => decision === 'deny' && (!!host || (!!to && to.id !== src && to.handoffFrom === src && !to.archivedAt))
// session.approve's stop and a plan comment's attachments (hostd and the mock): a stop denies a request that is no plan;
// attachments go with a plan's deny that hands off nothing.
export const approveCheck = (
  p: Pick<ParamsOf['session.approve'], 'decision' | 'to' | 'stop' | 'images' | 'files'>,
  plan: string | undefined,
) => {
  if (p.stop && (p.decision !== 'deny' || p.to || plan !== undefined))
    throw new Error('stop goes with deny, on a request that is no plan')
  if ((p.images?.length || p.files?.length) && (p.decision !== 'deny' || p.to || plan === undefined))
    throw new Error('attachments go with a plan comment: deny, no hand-off')
}
// What an approved plan's implementer is told: a hand-off's new chat, and the planning chat itself once hostd restarted
// (its agent resumed, hostd/sessions/asks.ts deadApprove).
export const implementPlan = (plan: string) => `Implement this plan:\n\n${plan}`
// A project's name, a workspace's label, a chat's title (k): whitespace joined, 1 to 100 characters.
export const cleanName = (v: unknown, k: string) => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  if (!s || s.length > 100) throw new Error(`${k} must be 1 to 100 characters`)
  return s
}
// never: deny, and deny what "always" would have granted for the rest of the agent session (offered where always is).
export type ApprovalDecision = 'allow' | 'deny' | 'always' | 'never'
// The approvals' reviewer (auto chats, permissionsOf): a gate model rates an ask's risk and whether
// the human asked for it; reviewVerdict turns the two into its answer, ask leaving it to the human. REVIEW_MS: its
// deadline, past it the human's. REVIEW_STOP: its denies in a row, or of its last answers, that stop it in that chat
// (Session.autoStop) till the human writes to the chat or allows an ask.
export const RISKS = ['low', 'medium', 'high', 'critical'] as const
export type Risk = (typeof RISKS)[number]
export const reviewVerdict = (risk: Risk, asked: boolean): 'allow' | 'ask' | 'deny' =>
  risk === 'critical' ? 'deny' : risk === 'high' && !asked ? 'ask' : 'allow'
export const REVIEW_MS = Duration.Minute
export const REVIEW_STOP = { row: 3, of: 10, last: 50 } as const
// The reviewer stops in a chat (Session.autoStop): REVIEW_STOP.row denies in a row, or .of of its .last answers.
// denies: its answers there, newest last, true a deny.
export const stopOf = (denies: boolean[]): 'row' | 'window' | undefined =>
  denies.length >= REVIEW_STOP.row && denies.slice(-REVIEW_STOP.row).every(Boolean)
    ? 'row'
    : denies.slice(-REVIEW_STOP.last).filter(Boolean).length >= REVIEW_STOP.of
      ? 'window'
      : undefined
// What the reviewer said of an ask it left to the human: its risk and why, or that it gave no answer: in time, at all,
// or for a call too long to show it whole.
export type AskReview = { risk: Risk; why: string } | { failed: 'timeout' | 'error' | 'large' }

export interface DiffStat {
  path: string
  added: number
  removed: number
  from?: string // a rename's old path
  revertable?: boolean // workspace.diff's branch view: workspace.revert takes it (a rename: both paths)
  cut?: boolean // too large to send: its part of the patch is the header alone, no hunks (hostd node/limits.ts diffFileBytes)
}
// The two trees a workspace.diff compared (a working tree's: its snapshot): workspace.blob reads a file of either, to
// show the lines around a change.
export interface DiffSides {
  from: string
  to: string
}
// A commit workspace.diff lists and takes (commit); at: its commit time, ms.
export interface DiffCommit {
  sha: string
  subject: string
  at: number
}

// A commit in workspace.log. at: when it was written (the author's time, which a rebase keeps). unpushed: on no branch of
// origin. turn: the chat's turn it was written in.
export interface LogCommit extends DiffCommit {
  unpushed?: true
  turn?: { session: SessionId; turn: number }
}
// A turn in workspace.log. text: the start of its message. at: its start; running: it has not ended.
export interface LogTurn {
  session: SessionId
  turn: number
  at: number
  text: string
  added: number
  removed: number
  running?: true
}

// A unified-diff hunk: lines keep their " ", "-" or "+" prefix.
export interface Hunk {
  oldStart: number
  newStart: number
  lines: string[]
}
// One file's change as a tool_result carries it (src/lib/diff.ts). write: the tool wrote the file whole (a new one).
// cut: its hunks are only the start of its change, or none of it (capDiff; the result's patchCut has the totals).
export interface FileDiff {
  path: string
  write?: boolean
  cut?: true
  hunks: Hunk[]
}

// What a tool call does, as its row's icon and kind; adapters set it, clients fall back to kindOf for a call without.
export type StepKind =
  | 'think'
  | 'shell'
  | 'read'
  | 'edit'
  | 'search'
  | 'web'
  | 'skill'
  | 'agent'
  | 'mcp'
  | 'todo'
  | 'tool'
// box_run, by any agent's spelling.
export const BOX_TOOL = /^(mcp__duckdock__|duckdock[._])box_run$/
// Tool name (any agent's spelling, case-insensitive) → kind. codex names an MCP call server.tool.
const KINDS: [RegExp, StepKind][] = [
  [BOX_TOOL, 'shell'],
  [/^(mcp__duckdock__|duckdock[._])git_run$/, 'shell'],
  [/^(mcp__duckdock__|duckdock[._])screen_\w+$/, 'web'],
  [/^(bash|shell|local_shell|exec_command|command_execution|run_command)$/, 'shell'],
  [/^(read|view_file|read_file)$/, 'read'],
  [
    /^(edit|write|multiedit|notebookedit|apply_patch|patch|file_change|write_to_file|write_file|edit_file|replace_file_content|multi_replace_file_content|sed_file)$/,
    'edit',
  ],
  [/^(grep|glob|ls|list|codesearch|grep_search|find_by_name|list_dir)$/, 'search'],
  [/^(webfetch|websearch|web_search|search_web|read_url_content)$/, 'web'],
  [/^skill$/, 'skill'],
  [/^(task|agent|subagent|invoke_subagent)$/, 'agent'],
  [/^(todowrite|todoread|update_plan)$/, 'todo'],
  [/^mcp__|^[\w-]+\.[\w-]+$|^call_mcp_tool$/, 'mcp'],
]
export const kindOf = (name: string): StepKind => KINDS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? 'tool'
// A file a tool call works on (ACP's ToolCallLocation); line: where, when the agent says.
export interface Location {
  path: string
  line?: number
}

// Pasted images: what session.send takes (data: base64), and what a user event keeps (id: sha256 hex of the bytes).
export const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export type ImageMime = (typeof IMAGE_MIMES)[number]
// Any other file sent with a message: written into the chat's worktree, its path given to the agent in the text.
// A message takes any number of each; a file goes through a blob, so its size is not bound to one frame.
export const MAX_FILE_BYTES = 100 << 20 // decoded
// A file's name as hostd stores it: a plain name of at most MAX_FILE_NAME UTF-8 bytes (a filesystem takes 255 with
// hostd's prefix). The schema checks it; the clients clean a name to it when a file is attached.
export const MAX_FILE_NAME = 200
const BAD_NAME = /[/\\\x00-\x1f\u2028\u2029]/g
const utf8 = (s: string) => new TextEncoder().encode(s).length
export const fileNameOk = (v: string) =>
  !!v && v !== '.' && v !== '..' && !new RegExp(BAD_NAME.source).test(v) && utf8(v) <= MAX_FILE_NAME
export function cleanFileName(v: string) {
  const c = v.replace(BAD_NAME, '_'),
    dot = c.lastIndexOf('.'),
    ext = dot > 0 && c.length - dot <= 16 ? c.slice(dot) : '',
    stem = [...c.slice(0, c.length - ext.length)]
  while (stem.length && utf8(stem.join('') + ext) > MAX_FILE_NAME) stem.pop() // the extension stays
  const s = stem.join('') + ext
  return fileNameOk(s) ? s : 'file'
}
// An approval's input (codex diffs, opencode metadata) at most, as stored (redacted): a backlog page of 300 still
// fits one 16 MB answer.
export const ASK_CAP = 50_000
// ASK_CAP characters for one approval's texts, in order: a text past it is cut and ends saying so, for clients that
// read no approval_request.hidden too; as a context line (leading space), so a diff view keeps it. hidden: the characters cut.
export const askNote = (n: number) => `… ${n} more characters not shown; allowing grants them too`
// duckdock speaks opencode v2's API; a v1 binary (1.x) can't serve it. version: `opencode --version`'s line.
export const NEEDS_V2 = (version: string) =>
  `opencode ${version} is too old: duckdock needs opencode v2 (Settings › Advanced › tools updates it)`
export const isV1 = (version: string | null | undefined) => !!version && /^(opencode )?v?1\./.test(version.trim())

// A tool result's output, thinking and an error message as logged, at most: hostd cuts them after redacting
// (lib/redact.ts capRedacted), so a secret is never cut in half. Adapters send them whole.
export const TEXT_CAP = 4000
export const TASK_CMD = 500
// A running command's live output (Notifications.output) at most: its last OUTPUT_LINES lines, OUTPUT_TAIL characters.
export const OUTPUT_LINES = 10,
  OUTPUT_TAIL = 4096
// A block the agent is still writing (Notifications.live) at most: its last LIVE_CAP characters.
export const LIVE_CAP = 32_000

// Which repo a remote URL names, for comparing (hostd's project.match, the app's sidebar): scp (git@host:o/r),
// ssh:// and https:// forms all become host/o/r, without .git, user or port; a local path stays a path. null when
// unparseable.
// ponytail: lower-cased whole, so two repos differing only in case on a case-sensitive server match.
// The repository a project's origin names for its repo layer (dockSettings.repos): originKey of a network origin only
// (scheme://… but file://, or scp's host:path, its host 2 characters or more); a local path (a Windows drive's too) or
// a remote helper's (ext::…) names no repository every host shares.
const netOrigin = (o: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(o)
    ? !/^file:/i.test(o)
    : !/^[a-z]:[\\/]/i.test(o) && !/^[a-z][a-z0-9+.-]*::/i.test(o) && /^(?:[^@/:]+@)?[^/:.][^/:]+:/.test(o)
export const repoKey = (origin: string | null) => (origin && netOrigin(origin) ? originKey(origin) : null)
export function originKey(url: string): string | null {
  const u = url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
  if (!u) return null
  let key = u
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
    try {
      const x = new URL(u)
      key = `${x.hostname}/${x.pathname}`
    } catch {
      return null
    }
  } else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(u)
    if (scp) key = `${scp[1]}/${scp[2]}`
  }
  return key.replace(/\/+/g, '/').toLowerCase()
}
// A repository's name by its origin, or by what the human types to clone; parts 2: with its owner.
export const originName = (src: string, parts = 1) =>
  src
    .trim()
    .replace(/[/\\]+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:\\]/)
    .slice(-parts)
    .join('/')
// A clone source typed as GitHub's owner/repo: its https URL, else null (a URL, an scp form, a path). A local path is
// absolute or starts with ~, so a relative a/b is GitHub's.
export const ghShorthand = (s: string) =>
  /^[\w.-]+\/[\w.-]+$/.test(s) && !s.startsWith('.') ? `https://github.com/${s.replace(/\.git$/, '')}.git` : null
// One folder's name a client may make (fs.mkdir's, project.create's): no separator, not . or .., at most 100.
export const dirName = (s: string) => /^[\w.-]{1,100}$/.test(s) && s !== '.' && s !== '..'

// An approval's input fitted to ASK_CAP (hostd's, on the redacted input; adapters send it whole): its strings in order,
// those under WHOLE never cut nor counted (what "always" grants, a change's path and kind: a change cut whole still
// says which file). hidden: the characters cut.
const WHOLE = new Set(['patterns', 'path', 'kind', 'grantRoot'])
export function fitAsk(input: unknown): { input: unknown; hidden?: number } {
  const b = askFit()
  const walk = (v: unknown): unknown =>
    typeof v === 'string'
      ? b.fit(v)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, WHOLE.has(k) ? x : walk(x)]))
          : v
  const out = walk(input)
  return b.hidden ? { input: out, hidden: b.hidden } : { input: out }
}
function askFit() {
  const b = {
    left: ASK_CAP,
    hidden: 0,
    fit(s: string) {
      let keep = s.slice(0, Math.max(0, b.left))
      if (/[\uD800-\uDBFF]$/.test(keep) && keep.length < s.length) keep = keep.slice(0, -1) // not half a pair
      const n = s.length - keep.length
      b.left -= keep.length
      if (!n) return s
      b.hidden += n
      const note = ` ${askNote(n)}`
      return keep ? `${keep}\n${note}` : s.length > note.length ? note : '…' // a short one cut whole: no longer than it was
    },
  }
  return b
}
export const MAX_IMAGE_BYTES = 5 << 20 // decoded
export interface ImageRef {
  id: string
  mime: ImageMime
  bytes: number
  name?: string // the file it was, as the client named it
  n?: number // its tag's number in the text ("[Image #n]", client/chat/tags.ts)
}
// id: the stored file's name in the chat's attachments directory.
export interface FileRef {
  id: string
  name: string
  bytes: number
  n?: number // its tag's number in the text ("[File #n]", client/chat/tags.ts)
}

// Events in a session log. hostd adds session/seq/ts when it appends.
// multi: several options may be chosen; custom: a typed answer is accepted ("Other…"); secret: the typed answer is
// masked as it is typed and in the transcript. form: of a tool's own form, which can stand for an approval: no bot answers it.
export interface Question {
  header?: string
  text: string
  options: AskOption[]
  multi?: boolean
  custom?: boolean
  secret?: boolean
  form?: true
}

// Who a user event is from when hostd sent it, not the human: a chat's message or task (task: the chat that started
// this one wrote it), a board post's wake, the factory, a workspace review. Absent: the human's own words (or an agent's
// imported history). text stays what the agent got, frame and all; body is what a client shows: the message without
// that frame. note: the factory message's kind; bad: one that reports a failure; reply: the factory's answer to the
// chat's factory_ask. remind: the review's reminder of a verdict not given. workspace: the sending chat's. why: what woke
// this chat, a tag of it, else a reply to its post.
// A started subchat's news for its parent: its turn ended, failed, or waits on the human's answer. turn: its turn_start's seq, 0: a task
// it never took.
export type ChildNews = { turn: number; what: 'done' | 'failed' | 'asks' }
export type UserOrigin =
  | {
      kind: 'chat'
      from: SessionId
      title: string
      workspace: string
      task?: true
      returned?: true
      auto?: true
      body: string
    }
  | { kind: 'board'; post: PostId; author: PostAuthor; why: 'tag' | 'reply'; body: string }
  | {
      kind: 'factory'
      note: FactoryNote
      ticket?: string
      bad?: true
      reply?: true // the human's answer to the chat's question
      body: string
    }
  | { kind: 'review'; remind?: true; body: string }

// A host's permissions: every host's rules with its own, its own of a name in place of every host's (it may weaken a
// deny); the approvals' reviewer (undefined: none) and the agent's review rounds, its own first, its false over a model.
export function permissionsOf(dock: DockSettings | undefined, host: HostSettings) {
  const [a, h] = [dock?.permissions, host.permissions]
  const own = h?.rules ?? {}
  return {
    common: Object.fromEntries(Object.entries(a?.rules ?? {}).filter(([k]) => !Object.hasOwn(own, k))),
    own,
    reviewer: (h?.review?.model ?? a?.review?.model) || undefined,
    agentRounds: h?.review?.agentRounds ?? a?.review?.agentRounds ?? REVIEW_AGENT_ROUNDS,
  }
}
export const limitModeOf = (dock: DockSettings, host: HostSettings, agent: AgentId) =>
  agentSettingsOf(host, agent)?.limitMode ?? dock.limitMode ?? 'manual'
// The release channel that duckdock sets for the agent on the host: its own, else every host's; unset (the default):
// the agent's config decides.
export const channelOf = (dock: DockSettings, host: HostSettings, agent: AgentId): ChannelPick =>
  agentSettingsOf(host, agent)?.channel ?? agentSettingsOf(dock, agent)?.channel ?? 'unset'
// The permission a new chat gets when nobody picks one: ask in an unsafe project, else the host's own, else every host's.
export const defaultPermissionOf = (
  dock: DockSettings | undefined,
  host: HostSettings | undefined,
  agent: AgentId,
  unsafe: boolean,
): PermissionMode =>
  unsafe
    ? 'ask'
    : (agentSettingsOf(host, agent)?.defaultPermission ?? agentSettingsOf(dock, agent)?.defaultPermission ?? 'bypass')
export interface UsageLimit {
  seq: number // the usage_limit history event and the identity checked by both actions
  resetAt: number | null
  scheduled: boolean
  canSchedule: boolean
  uncertain?: true
  resuming?: true
}

export type ChatModel = { agent: AgentId; model?: string }

// parent: the tool call (claude's Agent) whose subagent produced the event; absent on the main thread.
export type AgentEvent =
  // relay: a delivered message event's id (its framed text), not the user's words. planFrom: a plan's hand-off, this
  // chat's first message: the plan of chat planFrom (session.create handed), shown as its mirror block; planTitle: that chat's title, when
  // it is on another host; planComment: the human's words, text's end after the plan. context: the
  // first send after a move, rewind, fork or change of agent: the condensed transcript (protocol/handoff.ts handoffText) the agent got before text.
  // native: a fork's first send whose agent took the source's own session, forked at the cut (AdapterFactory.fork), and
  // got no context.
  | {
      type: 'user'
      text: string
      context?: string
      native?: AgentId
      images?: ImageRef[]
      files?: FileRef[]
      relay?: string
      origin?: UserOrigin
      automation?: true // the human's words that an automation sent
      own?: true // beside automation: a bot's look, time or event sent it, so the words are not the human's
      bot?: true // the human's own, through a messenger bot
      alarm?: true // beside own: what the chat waited for came (Session.alarm)
      planFrom?: SessionId
      planTitle?: string
      planComment?: string
    }
  // model: a subagent's (parent set), the model it runs, on its first event and when it changes (claude's)
  | { type: 'assistant_text'; text: string; parent?: string; model?: string }
  | { type: 'thinking'; text: string; parent?: string; model?: string } // the model's reasoning as the agent shows it (a summary, often)
  | {
      type: 'tool_call'
      id: string
      name: string
      input: unknown
      parent?: string
      model?: string
      kind?: StepKind
      locations?: Location[]
    }
  // diff: the files the call changed, per file (src/lib/diff.ts capDiff; patchCut: cut short, with the full totals)
  | {
      type: 'tool_result'
      id: string
      output: string
      isError: boolean
      parent?: string
      diff?: FileDiff[]
      patchCut?: { add: number; del: number }
    }
  // A running subagent's latest step where its own steps don't show (claude's task_progress): a summary, else the last
  // tool's name (none: a report of its tokens alone); tools: how many it used; tokens: its own, so far (claude's
  // total_tokens, codex's child thread's total).
  | { type: 'progress'; text: string; tools?: number; tokens?: number; parent: string }
  // always: what an "always" decision would grant, in words ("Bash commands starting with npm test", "writes under
  // src/"); absent when the agent offers no wider grant, and clients then offer allow/deny only. hidden: characters
  // of input cut to ASK_CAP, which the approval grants too; clients say so. before: a ticket_edit's ticket as hostd read it
  // when asking (the edit refuses if the tracker's copy changed since), for the question's diff. prefix: the command's
  // leading words the agent proposes a rule for (codex's execpolicy amendment, claude's Bash(x:*), opencode's "x *"):
  // "Always…" cuts the command there first.
  | {
      type: 'approval_request'
      id: string
      tool: string
      input: unknown
      always?: string
      prefix?: string[]
      hidden?: number
      before?: TicketBefore
      human?: true // only the human answers it: no permission rule, no reviewer
      review?: AskReview // hostd's: the reviewer of an auto chat left it to the human
    }
  // A plan's answer (session.approve of an ExitPlanMode ask): to, the chat it was handed off to, which runs it (host: on
  // that host, a copy of this chat); message,
  // the human's words with it (a deny's reason, an approval's note), shown on the plan and not as a user message of their own.
  // by: who answered when not the human: 'rule', the rule named by rule (lib/rules.ts ruleText), message its why;
  // 'reviewer', an auto chat's reviewer, risk its rating and message its why; 'agent', the agent closed the ask
  // (ask_closed): withdrawn (deny), or allowed on its own side (allow). stop: the human's deny stopped the turn too.
  | {
      type: 'approval_resolved'
      id: string
      decision: ApprovalDecision
      to?: SessionId
      host?: string
      message?: string
      by?: 'rule' | 'reviewer' | 'agent'
      stop?: true
      rule?: string
      risk?: Risk
    }
  // The agent asks the user (claude's AskUserQuestion and MCP elicitations, codex's requestUserInput, opencode's
  // question); the chat is needs-approval until answered. answers: per question, the chosen labels or the typed text
  // (custom); a secret question's answer is stored as "•••". null: declined.
  | { type: 'question'; id: string; questions: Question[] }
  // by 'agent': the agent withdrew the questions (ask_closed), answers null. bot: the name of the bot that answered in
  // the human's place (helper.agent_answer).
  | { type: 'answered'; id: string; answers: string[][] | null; by?: 'agent'; bot?: string }
  | { type: 'turn_start'; turn: number }
  | {
      type: 'turn_end'
      turn: number
      costUsd?: number
      diffstat?: DiffStat[]
      model?: string
      usage?: TurnUsage[]
      account?: string
      native?: NativeAt
    } // model: as the agent reported it; native: the adapter's
  | { type: 'status'; status: SessionStatus }
  // hold: the chat's queue waits for the human. outdated: the agent is too old for the model; min: the version it needs,
  // if the agent said it (else tool.updates needs); own: the copy that the env's PATH runs, where an install updates another.
  | {
      type: 'error'
      message: string
      hold?: true
      outdated?: { agent: AgentKind; model: string; min?: string; own?: string }
    }
  | { type: 'usage_limit'; message: string; resetAt: number | null }
  // What the agent says on the side, the chat going on: a request it sends again (n of `of`; text: why), a warning (its
  // config's, a deprecation), a turn it moved to another model (model; text: why), a compaction of its context it
  // began. Clients show the latest retry of a turn only (client/store.ts shownEvents).
  | { type: 'notice'; kind: NoticeKind; text: string; n?: number; of?: number; model?: string }
  | { type: 'handoff'; to: SessionId; agent: AgentId } // this chat was continued in session `to` (a fork, a plan's hand-off)
  // workspace.switch; from: null when HEAD was detached. rename: hostd's auto-title renamed the branch, no files changed.
  | { type: 'branch_switch'; from: string | null; to: string; rename?: true }
  // session.configure changed the model or the agent of a chat that has messages. from.model: its choice then, else what
  // it ran; none: the agent's default. Another agent starts without the chat's context: its first send carries the
  // condensed transcript (as after a move).
  | { type: 'model_switch'; from: ChatModel; to: ChatModel }
  // artifact.publish: the agent marks a file of its workspace as a result for the human (workspace.artifacts). url: the
  // original the file is a copy of (a Claude Doc exported as markdown), opened as any link a chat gives. doc: a Claude Doc
  // the agent made (the claude adapter reads its tool's answer, artifacts.html 2b): no file, path and url are its link.
  | { type: 'artifact'; path: string; title?: string; note?: string; url?: string; doc?: true }
  // url.ask: the agent (MCP open_url) or a command in its shell (cli: duckdock open as BROWSER) asks the human to open
  // an http(s) link. Nothing opens it but the human's click on its card, by the Links setting.
  | { type: 'open_ask'; url: string; note?: string; by: 'agent' | 'cli' }
  | { type: 'moved'; fromHost: string } // workspace.import or session.land brought this chat here (fromHost: the client's name for the source)
  // hostd stopped the agent while it had background work, which ended with it; tasks: how many ran.
  | { type: 'agent_stopped'; reason: StopReason; tasks: number }
  // The agent dropped its context (claude's /clear): clients fold what came before, handoffs start after it.
  | { type: 'cleared' }
  // The agent's task list (claude's TodoWrite, opencode's todowrite, codex's plan), always the whole of it.
  | { type: 'todos'; items: TodoItem[] }
  // session.rewind: the events after seq `to` and before this one are rewound away (kept; clients fold them, transcripts
  // leave them out; several compose, see liveEvents). Files stay as they are.
  | { type: 'rewound'; to: number }
  // session.fork: this chat began as chat `from`'s events up to seq `at` (their seq and ts kept); agent and model:
  // the source's then, the agent that wrote those events. fromHost: a copy from that host (workspace.import of a
  // workspace.export with session): from is a chat there, title its title then; never a native fork.
  | { type: 'forked'; from: SessionId; at: number; agent: AgentId; model?: string; fromHost?: string; title?: string }
  // session.shell: start, then end. output: stdout+stderr interleaved, the last 64 KB (cut: more came), secrets
  // redacted; exitCode null: killed (session.interrupt, the 10 min cap, a hostd restart) or failed to start.
  | { type: 'shell'; id: string; command: string }
  | { type: 'shell_end'; id: string; output: string; exitCode: number | null; cut?: boolean }
  // session.start's first task: the chat that started this one (from, its title and workspace name then) wrote it; it
  // waits for the user here (session.deliver) until a message_resolved of its id. The sender's chat logs message_sent,
  // and message_resolved of the same id once resolved. returned: a subchat's answer the human returned to this chat
  // (session.return), from that subchat. auto: hostd delivers it itself once the chat is settled, no human asked (in
  // SpawnSettings' bounds): the chat's task or message for its subchat, or the subchat's news for it (returned too).
  | {
      type: 'message'
      id: string
      from: SessionId
      fromTitle: string
      workspace: string
      text: string
      returned?: true
      auto?: ChildNews | 'task'
    }
  // The human called a bot into this chat (helper.call), and the bot's answer: neither is a turn of the chat's agent,
  // which reads both with the human's next message. helper: none, the foreman (factory.chat_ask). task: the chat where
  // the bot did it. did: the queued task that the foreman put first on the human's order (false: it was not queued).
  | { type: 'bot_call'; id: string; helper?: HelperId; name: string; text: string }
  | {
      type: 'bot_said'
      id: string
      helper?: HelperId
      name: string
      text: string
      task?: SessionId
      failed?: true
      did?: { title: string; done: boolean }
    }
  | { type: 'message_sent'; id: string; to: SessionId; toTitle: string; text: string } // text: as the receiver got it (redacted)
  | { type: 'message_resolved'; id: string; delivered: boolean }
  // The chat's review card (workspace.review), whole as of now: each round and each finding's state change appends it
  // again; clients show only the latest of a chat, where it stands.
  | { type: 'review'; review: Review }
  // spawn.native duckdock (session.subagent): how duckdock routed the agent's own subagent start, tool call `call`, as
  // task `task` of the matrix. by: a rule (the subagent type), or the classifier's backend. from: the model the agent
  // chose (none: the chat's); to: the one it runs now; effort: the reasoning effort it runs at; agent: another agent's, so the start was denied, a subchat
  // offered. deny: the bounds refused the routed start, why. usd: the classifier's dollars.
  | {
      type: 'subagent_route'
      call: string
      task: string
      by: 'rule' | GateConfig['agent']
      from?: string
      to?: string
      effort?: string
      agent?: AgentId
      reason: string
      deny?: string
      usd?: number
    }

// A review of one chat's work by a read-only chat of another agent family (its reviewer), answered with the
// reviewer's factory_verdict on the workspace's HEAD at the round's start (sha). pass: APPROVE when every criterion
// passes, null while the reviewer works (error: why it gave none). since: what changed from the round before
// ("2 commits, 3 files"). posted: its table was commented on the branch's PR. error: the round has no verdict (the
// worktree moved during it, the reviewer gave none, hostd restarted...). A finding is the reviewer's (text untrusted);
// sha on an open one: a later commit touched its file; fixed: that commit, and the next round's reviewer did not give
// it again; dismissed: the user's, with reason. by: who started the round, the chat's agent (session.review, capped
// by the host's permissions.review.agentRounds, REVIEW_AGENT_ROUNDS unset) or the human (workspace.review); none: the
// human's.
export const REVIEW_AGENT_ROUNDS = 5
export interface ChatReviewFinding {
  id: string
  file: string
  line: number
  text: string
  state: 'open' | 'fixed' | 'dismissed'
  sha?: string
  reason?: string
}
export interface ReviewRound {
  round: number
  sha: string
  reviewer: SessionId
  agent: AgentId
  pass: boolean | null
  criteria: FactoryCriterion[]
  notes: string
  findings: ChatReviewFinding[]
  since: string | null
  posted?: boolean
  error?: string
  by?: 'agent' | 'human'
  ts: number
}
export interface Review {
  session: SessionId
  workspace: WorkspaceId
  rounds: ReviewRound[]
}

// text: an active item's present-tense form where the agent gives one (claude's activeForm).
export interface TodoItem {
  text: string
  status: 'pending' | 'active' | 'done'
}

export type StopReason =
  | 'idle'
  | 'exited'
  | 'trust'
  | 'archived'
  | 'switched'
  | 'moving'
  | 'released'
  | 'hostd'
  | 'rewound'

// session.search: a chat message (a user event of the human's words, an agent's main-thread assistant_text) whose text
// matches. snippet: about 60 characters of its text around the match, redacted, the matched words between HIT_ON and
// HIT_OFF (never markup: the text is the agent's, untrusted). role: whose words.
export const HIT_ON = '\u0002',
  HIT_OFF = '\u0003'
export interface MessageHit {
  session: SessionId
  seq: number
  ts: number
  role: 'user' | 'agent'
  snippet: string
}
// best: up to 20 of the host's best (its bm25); recent: a page of up to 50, newest first (ts, then session and seq,
// descending), the rows strictly below after. total: every match on the host.
export type SearchMode = 'best' | 'recent'
export const SEARCH_MIN = 3, // characters of a query before messages are searched
  SEARCH_BEST = 20, // hits a host gives in best
  SEARCH_PAGE = 50 // a recent page; one this long has more after it

// omitted: what hostd left out of an event too large to send (its heavy payload: "diffstat (4.3 MB)").
export type SessionEvent = AgentEvent & { session: SessionId; seq: number; ts: number; omitted?: string }
// A reply: what makes a chat unread past the seq the user has seen (Session.replySeq); message: another chat's,
// waiting for the user. The user's own messages, status and tool events never count.
export const REPLY: ReadonlySet<SessionEvent['type']> = new Set([
  'assistant_text',
  'approval_request',
  'question',
  'turn_end',
  'error',
  'message',
  'open_ask',
])
// What moves a chat's activity (Session.activeAt): a message sent or a turn ended, not every event, so rows hold
// still mid-turn.
export const ACTIVITY: ReadonlySet<SessionEvent['type']> = new Set(['user', 'turn_end'])
// Session.said of an assistant text: its last line, at most 300 characters.
// A chat that may have a subchat (session.fork sub): the human's own, not itself a subchat.
// A bot's talk has tasks in their place (helper.agent_task).
export const canSubchat = (s: Pick<Session, 'kind' | 'parent' | 'talk'>) => s.kind === 'chat' && !s.parent && !s.talk
// A chat where the human may call a bot (helper.call).
export const callsBots = (s: Pick<Session, 'kind' | 'talk'>) => s.kind === 'chat' && !s.talk
export const ASIDE_REPLY = 4000
export const saidOf = (text: string) => text.trim().split('\n').at(-1)!.slice(0, 300)

// Who a chat worked for: the human's own, or the factory's builder or reviewer (a review's too).
export type ChatKind = 'chat' | 'builder' | 'reviewer'
// A chat's kind, from what started it (hostd's sessions.opts; the mock's own flags).
// The removed chats of a host by id, as they were last: a link to one still says its name.
export type GoneChats = Record<SessionId, Pick<Session, 'title' | 'agent'>>
export const chatKind = (o: { reviewer?: boolean; reviewOf?: SessionId; factory?: boolean }): ChatKind =>
  o.reviewer || o.reviewOf ? 'reviewer' : o.factory ? 'builder' : 'chat'

export interface Session {
  id: SessionId
  agent: AgentId
  agentSessionId: string | null
  status: SessionStatus
  permission: PermissionMode
  workspace: Workspace
  title: string
  lastSeq: number
  createdAt: number
  factoryKey?: string // the run owns this key even after the workspace changes
  kind: ChatKind // derived by hostd (chatKind); not 'chat': a factory chat, marked ⚙ in the sidebar
  // Derived by hostd from the log, so a client reads no chat's events but the one it opens. replySeq: the seq of the
  // last REPLY event (0: none); activeAt: the ts of the last ACTIVITY one (absent: none); said: the last line of the
  // last assistant text (saidOf; absent: none).
  replySeq: number
  activeAt?: number
  said?: string
  // The newest approval request and question still waiting, as session.events gives them; they die with their turn
  // and with the agent (stop, exit, hostd restart).
  approval?: Extract<SessionEvent, { type: 'approval_request' }>
  question?: Extract<SessionEvent, { type: 'question' }>
  planSeq?: number // the newest waiting plan's approval request, by its seq: a newer request may hide it in approval
  // Messages from other chats waiting for its user (session.deliver); absent: none. Its chat stays marked unread until
  // each is delivered or discarded.
  pending?: number
  // The chat's own choice (session.create / session.configure); absent: the agent CLI's default.
  model?: string
  effort?: string
  fast?: boolean // fast mode, where the model has one (ModelInfo.fast)
  options?: Record<string, string> // AgentOption id -> value id; an absent one: the agent's default
  muted?: boolean // board.mute: its board posts wake nobody
  // Derived by hostd: out of the feed, and who turned it off (FeedOff); absent: in it. Off: no feed tools or rules, no
  // wakes, a tag of it refused.
  feedOff?: FeedOff
  // Its name on the board (lib/ducks.ts handleFor), tagged @handle; aliases: its former handles, tagged still. Absent: a chat
  // a build before handles made, tagged by its id alone.
  handle?: string
  aliases?: string[]
  archivedAt?: number // session.archive: its agent stopped, its transcript kept; session.restore undoes it
  // Plan mode (AGENT_TRAITS plan only). It ends by session.configure, or by claude itself once its plan is approved.
  plan?: boolean
  // hostd renews its prompt cache while it waits (AGENT_TRAITS keepWarm only): session.create from the agent's setting,
  // session.configure keepWarm.
  keepWarm?: true
  // It works in this helper's name (hostd/bots/helpers.ts); a helper that is not on the host any more has no part in it.
  helper?: HelperId
  // The helper's one conversation with the human (HelperState.talk); its subchats are the helper's tasks.
  talk?: true
  handoffFrom?: SessionId // created from this session: a fork, a plan's hand-off
  // A fork with no user event at all since its forked event: session.configure changes its agent as a new chat's (its
  // permission and title too). Any user event closes it, a relayed or woken one too: that send already gave the context to the agent. Derived by hostd.
  agentOpen?: true
  reviewOf?: SessionId // a reviewer chat (workspace.review) of this session
  itemReviewOf?: SessionId // a factory reviewer chat of this session (its item's builder)
  // A reviewer chat's (either kind) latest round and its verdict there, null: none given. Only shown: the line and the
  // review card read their own records. Absent: no round kept.
  check?: { round: number; pass: boolean | null }
  parent?: SessionId // a subchat of this chat (session.fork sub): its side question, returned by session.return
  // Its agent may not write (session.fork sub sets it; session.configure readOnly false lifts it): what its agent can
  // refuse, as a reviewer's (claude's write tools, codex's sandbox, opencode's rules, antigravity's plan mode).
  readOnly?: true
  // Where the human runs this chat's commands (hostd/sessions/box.ts); absent: on its host, as ever. It holds until the
  // human changes it.
  box?: BoxChoice
  // A subchat made by /btw (session.fork ask): its answer shows in its parent as an aside card, out of the parent's
  // chat. session.configure aside false keeps it as a plain subchat. reply: derived by hostd, the aside's last own
  // assistant text (redacted as its log), its first ASIDE_REPLY characters, and its seq (session.return's); absent:
  // none yet.
  aside?: true
  child?: Child // session.start made it: a subchat its parent's agent runs
  reply?: { text: string; seq: number }
  movedFrom?: { host: string; session: SessionId } // copied here by workspace.import or session.land; host: the client's name for it
  movedTo?: { host: string } // archived by session.export; session.restore drops it
  limit?: UsageLimit
  context?: ContextUsage // as the agent last reported it; absent until it did
  todos?: TodoItem[] // the agent's latest task list; absent before one and after a clear
  // Background tasks of the running agent (claude's Bash run_in_background, background Agents), held in hostd's
  // memory: a stopped agent or a hostd restart ends them. Absent: none.
  tasks?: BgTask[]
  // Background work the agent runs now: the most of its running tasks and its own count ('background' event), which
  // covers kinds without task events. Absent: none.
  bg?: number
  // What wakes the chat after its turn (the agent's wake_me). hostd's restart keeps it; the human's Stop ends it.
  alarm?: Alarm
  // The human put the chat away (session.away): off their lists till hostd brings it back (backBy). back: when a
  // snoozed one came back at its term; gone with the human's next message, or once it is put away again.
  away?: Away
  back?: number
  // Waiting on the human, with what a hostd restart would not keep: a secret question (openAsks drops it), or another
  // tool call of the turn still running (a subagent's, say). Absent: none, or the wait survives a restart.
  restartCuts?: true
  // The settings its agent's env comes from moved since the agent started, and a turn or background tasks hold its
  // restart: the agent restarts with them at the chat's next send once they end. Absent: none waits.
  newSettings?: true
  // An auto chat's reviewer stopped (REVIEW_STOP): denies in a row, or too many of its last answers. Its asks go to the
  // human till the human writes to the chat or allows one. Held in hostd's memory.
  autoStop?: 'row' | 'window'
  // The running turn's files so far (its start checkpoint against the working tree), read again after each edit of the
  // agent's; gone at the turn's end, whose turn_end carries the turn's diffstat. workspace.diff's turn shows them whole.
  turnStat?: { turn: number; stat: DiffStat[] }
  // A heavy command of its agent that waits for a place in the pool. Absent: none does.
  poolWait?: PoolWait
  // The agent's guess at the next message (AdapterEvent suggestion), kept over hostd's restart till the next
  // message or a new guess: a turn that the agent begins itself leaves it. The composer offers it while empty.
  suggestion?: string
  // The agent's MCP servers that failed to start or wait for a sign-in (AdapterEvent mcp), held in hostd's memory
  // while its agent runs. Absent: none, or an agent that does not say (antigravity).
  mcp?: McpTrouble[]
  // The human's messages queued while the agent works (stored in SQLite queued_messages), oldest first.
  queue?: QueuedMessage[]
  // Queue paused after an interrupt, error, or hostd restart: messages wait for manual send, edit, or delete.
  queuePaused?: true
  // Remote Control is on (session.remote): the claude.ai session that mirrors this chat, as its link.
  remote?: string
  // A factory builder chat's open factory_ask (its item's question, FactoryItem.waits, while the item works), held in hostd's
  // factory: project and key and id answer it (factory.act, answer).
  asking?: WaitOf<'question'> & { project: ProjectId; key: string }
  // A factory builder chat whose item waits for the human (needOf): its chat and workspace ask as an approval does.
  owes?: true
}

// A message queued in hostd (queued_messages) waiting for the current turn to end, or being steered now (sending).
export const MAX_QUEUED = 20
export const QUEUE_PREVIEW = 2_000
export type QueueAction = ParamsOf['session.queue']['action']
export interface QueuedMessage {
  id: string
  text: string
  truncated?: true
  attachments?: { name?: string; kind: 'image' | 'file' }[]
  at: number
  sending?: true
  rid?: string // its session.send's: the client drops its pending row by it
}

// startedAt/endedAt: hostd's clock (ms). The ended ones kept are the latest 20. tool: the call that started it
// (claude's Bash or Agent, codex's sub-agent spawn), when the agent says. A subagent given more work keeps it: its
// steps (parent) and its task name one call.
export interface BgTask {
  id: string
  kind: 'bash' | 'agent'
  description: string
  command?: string // claude's bash: the command it runs, redacted, at most TASK_CMD characters
  name?: string // claude's agent: its Agent call's name (a teammate's), redacted
  agentType?: string // claude's agent: its subagent_type (e.g. "Explore")
  tool?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  startedAt: number
  endedAt?: number
  // hostd's: how many times the agent named a new output file for the task after its first event (claude's
  // task_notification can, after the task ended). A client re-reads the output when it changes.
  outputRev?: number
}

// A chat title from message text: its first line, whitespace collapsed, 60 characters.
export const titleOf = (text: string) => text.trim().split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 60)

// A fork's title once its agent changes (session.configure agent): the source's with the new agent appended, replacing
// the one an earlier change appended ("fix the build · codex", then "fix the build · claude"), so the chats' tabs differ.
export function handoffTitle(src: { title: string; agent: AgentId; handoffFrom?: string }, agent: AgentId) {
  const tag = ` · ${src.agent}`
  return `${src.handoffFrom && src.title.endsWith(tag) ? src.title.slice(0, -tag.length) : src.title} · ${agent}`
}

// The events not rewound away: each rewound event drops those after its `to` and before itself, so rewinds compose
// (one rewinding past an earlier one drops it too).
export function liveEvents<T extends AgentEvent & { seq?: number }>(events: T[]): T[] {
  const cuts = events.flatMap((e) => (e.type === 'rewound' ? [[e.to, e.seq ?? 0] as const] : []))
  return cuts.length
    ? events.filter((e) => !cuts.some(([to, at]) => e.seq !== undefined && e.seq > to && e.seq < at))
    : events
}

// The event types that decide waiting(): the only ones it reads.
export const WAITING_TYPES = ['message', 'message_resolved', 'rewound'] as const

// A chat's messages waiting for its user (Session.pending): no message_resolved of their id, and not rewound away.
// The events need only be its message, message_resolved and rewound ones. A relaying user event settles none: deliver
// resolves the message in the tick its agent gets it.
export function waiting<T extends AgentEvent & { seq?: number }>(events: T[]) {
  const done = new Set(events.flatMap((e) => (e.type === 'message_resolved' ? [e.id] : [])))
  return liveEvents(events).filter((e): e is Extract<T, { type: 'message' }> => e.type === 'message' && !done.has(e.id))
}

// A search's typed words (session.search): lowercased letters and digits. null: no word.
export const searchWords = (q: string) => q.toLowerCase().match(/[\p{L}\p{N}]+/gu)
// A hit's snippet, made from its text after redaction (FTS5's snippet() would cut a secret, or put a marker inside
// it, before the redactor sees it): about room characters from a little before the first typed word, each word that
// starts with a typed one between HIT_ON and HIT_OFF.
const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function snippetOf(text: string, q: string, room = 60) {
  const ws = (searchWords(q) ?? []).map(esc)
  const words = ws.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${ws.join('|')})[\\p{L}\\p{N}]*`, 'giu') : null
  const i = words ? text.search(words) : -1
  const from = Math.max(0, i - Math.floor(room / 3)),
    to = Math.min(text.length, from + room),
    cut = text.slice(from, to)
  return `${from ? '…' : ''}${words ? cut.replace(words, (m) => `${HIT_ON}${m}${HIT_OFF}`) : cut}${to < text.length ? '…' : ''}`
}
// A branch_switch as the agent reads it: handoff's transcript as is, the live note (hostd/sessions/turns.ts) with by
// "duckdock: ". A switch changed the files under the agent; a rename did not.
export const branchLine = (e: Extract<AgentEvent, { type: 'branch_switch' }>, by = '') =>
  e.rename
    ? `[${by}workspace branch renamed from ${e.from} to ${e.to}]`
    : `[${by}workspace switched from branch ${e.from ?? '(detached HEAD)'} to ${e.to}; files changed]`
