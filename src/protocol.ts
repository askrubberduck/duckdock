// Wire contract between client and hostd, and between hostd and agent adapters.
// Change this file first; every user follows in the same change.
import pkg from "../package.json";

// "<package version>+<build id>". Compiled builds get the id via --define (scripts/build-id.sh);
// from source, DUCKDOCK_BUILD as main.ts stamps it from git (tests fake an older hostd with it), else "dev".
declare const DUCKDOCK_BUILD: string;
export const VERSION = `${pkg.version}+${typeof DUCKDOCK_BUILD === "string" ? DUCKDOCK_BUILD : (globalThis.process?.env.DUCKDOCK_BUILD || "dev")}`;

export const AGENTS = ["claude", "codex", "opencode", "antigravity"] as const;
export type AgentKind = (typeof AGENTS)[number];
export type Tool = "git" | "tmux" | "gh" | AgentKind;
export type WorkspaceMode = "worktree" | "folder";
export type PermissionMode = "bypass" | "ask";
// Agents with a plan mode: they read and plan, and change nothing until it ends.
export const PLAN_AGENTS: readonly AgentKind[] = ["claude", "codex"];
export type SessionStatus = "working" | "needs-approval" | "idle" | "error" | "released";
// never: deny, and deny what "always" would have granted for the rest of the agent session (offered where always is).
export type ApprovalDecision = "allow" | "deny" | "always" | "never";

export interface DiffStat {
  path: string;
  added: number;
  removed: number;
  from?: string; // a rename's old path
  revertable?: boolean; // workspace.diff's branch view: workspace.revert takes it (a rename: both paths)
  cut?: boolean; // too large to send: its part of the patch is the header alone, no hunks (hostd limits.ts diffFileBytes)
}
// What a branch diff was taken against: the base commit and the workspace's HEAD and branch then.
export interface DiffAt { base: string; head: string | null; branch: string | null }
// A commit workspace.diff lists and takes (commit); at: its commit time, ms.
export interface DiffCommit { sha: string; subject: string; at: number }

// A unified-diff hunk: lines keep their " ", "-" or "+" prefix.
export interface Hunk { oldStart: number; newStart: number; lines: string[] }
// One file's change as a tool_result carries it (src/diff.ts). write: the tool wrote the file whole (a new one).
// cut: its hunks are only the start of its change, or none of it (capDiff; the result's patchCut has the totals).
export interface FileDiff { path: string; write?: boolean; cut?: true; hunks: Hunk[] }

// What a tool call does, as its row's icon and kind; adapters set it, clients fall back to kindOf for a call without.
export type StepKind = "think" | "shell" | "read" | "edit" | "search" | "web" | "skill" | "agent" | "mcp" | "todo" | "tool";
// Tool name (any agent's spelling, case-insensitive) → kind. codex names an MCP call server.tool.
const KINDS: [RegExp, StepKind][] = [
  [/^(bash|shell|local_shell|exec_command|command_execution|run_command)$/, "shell"],
  [/^(read|view_file|read_file)$/, "read"],
  [/^(edit|write|multiedit|notebookedit|apply_patch|patch|file_change|write_to_file|write_file|edit_file|replace_file_content|multi_replace_file_content|sed_file)$/, "edit"],
  [/^(grep|glob|ls|list|toolsearch|codesearch|grep_search|find_by_name|list_dir)$/, "search"],
  [/^(webfetch|websearch|web_search|search_web|read_url_content)$/, "web"],
  [/^skill$/, "skill"],
  [/^(task|agent|invoke_subagent)$/, "agent"],
  [/^(todowrite|todoread|update_plan)$/, "todo"],
  [/^mcp__|^[\w-]+\.[\w-]+$|^call_mcp_tool$/, "mcp"],
];
export const kindOf = (name: string): StepKind => KINDS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? "tool";
// A file a tool call works on (ACP's ToolCallLocation); line: where, when the agent says.
export interface Location { path: string; line?: number }

// Pasted images: what session.send takes (data: base64), and what a user event keeps (id: sha256 hex of the bytes).
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageMime = (typeof IMAGE_MIMES)[number];
export const MAX_IMAGES = 4;
// An approval's input (codex diffs, opencode metadata) at most, as stored (redacted): a backlog page of 300 still
// fits one 16 MB answer.
export const ASK_CAP = 50_000;
// ASK_CAP characters for one approval's texts, in order: a text past it is cut and ends saying so, for clients that
// read no approval_request.hidden too; as a context line (leading space), so a diff view keeps it. hidden: the characters cut.
export const askNote = (n: number) => `… ${n} more characters not shown; allowing grants them too`;
// duckdock speaks opencode v2's API; a v1 binary (1.x) can't serve it. version: `opencode --version`'s line.
export const NEEDS_V2 = (version: string) => `opencode ${version} is too old: duckdock needs opencode v2 (Settings › Advanced › tools updates it)`;
export const isV1 = (version: string | null | undefined) => !!version && /^(opencode )?v?1\./.test(version.trim());

// A tool result's output, thinking and an error message as logged, at most: hostd cuts them after redacting
// (hostd/redact.ts capRedacted), so a secret is never cut in half. Adapters send them whole.
export const TEXT_CAP = 4000;
export const TASK_CMD = 500;
// A running command's live output (Notifications.output) at most: its last OUTPUT_LINES lines, OUTPUT_TAIL characters.
export const OUTPUT_LINES = 10, OUTPUT_TAIL = 4096;

// Which repo a remote URL names, for comparing (hostd's project.match, the app's sidebar): scp (git@host:o/r),
// ssh:// and https:// forms all become host/o/r, without .git, user or port; a local path stays a path. null when
// unparseable.
// ponytail: lower-cased whole, so two repos differing only in case on a case-sensitive server match.
export function originKey(url: string): string | null {
  const u = url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
  if (!u) return null;
  let key = u;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) {
    try {
      const x = new URL(u);
      key = `${x.hostname}/${x.pathname}`;
    } catch {
      return null;
    }
  } else {
    const scp = /^(?:[^@/:]+@)?([^/:]+):(.+)$/.exec(u);
    if (scp) key = `${scp[1]}/${scp[2]}`;
  }
  return key.replace(/\/+/g, "/").toLowerCase();
}

// An approval's input fitted to ASK_CAP (hostd's, on the redacted input; adapters send it whole): its strings in order,
// those under WHOLE never cut nor counted (what "always" grants, a change's path and kind: a change cut whole still
// says which file). hidden: the characters cut.
const WHOLE = new Set(["patterns", "path", "kind", "grantRoot"]);
export function fitAsk(input: unknown): { input: unknown; hidden?: number } {
  const b = askFit();
  const walk = (v: unknown): unknown =>
    typeof v === "string" ? b.fit(v)
    : Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, WHOLE.has(k) ? x : walk(x)]))
    : v;
  const out = walk(input);
  return b.hidden ? { input: out, hidden: b.hidden } : { input: out };
}
function askFit() {
  const b = {
    left: ASK_CAP,
    hidden: 0,
    fit(s: string) {
      let keep = s.slice(0, Math.max(0, b.left));
      if (/[\uD800-\uDBFF]$/.test(keep) && keep.length < s.length) keep = keep.slice(0, -1); // not half a pair
      const n = s.length - keep.length;
      b.left -= keep.length;
      if (!n) return s;
      b.hidden += n;
      const note = ` ${askNote(n)}`;
      return keep ? `${keep}\n${note}` : s.length > note.length ? note : "…"; // a short one cut whole: no longer than it was
    },
  };
  return b;
}
export const MAX_IMAGE_BYTES = 5 << 20; // decoded
export interface ImageInput { mime: ImageMime; data: string }
export interface ImageRef { id: string; mime: ImageMime; bytes: number }

// Events in a session log. hostd adds session/seq/ts when it appends.
// multi: several options may be chosen; custom: a typed answer is accepted ("Other…"); secret: the typed answer is
// masked as it is typed and in the transcript.
export type AskOption = { label: string; description?: string };
export interface Question {
  header?: string;
  text: string;
  options: AskOption[];
  multi?: boolean;
  custom?: boolean;
  secret?: boolean;
}

// parent: the tool call (claude's Agent) whose subagent produced the event; absent on the main thread.
export type AgentEvent =
  | { type: "user"; text: string; images?: ImageRef[]; relay?: string } // relay: a delivered message event's id (its framed text), not the user's words
  | { type: "assistant_text"; text: string; parent?: string }
  | { type: "thinking"; text: string; parent?: string } // the model's reasoning as the agent shows it (a summary, often)
  | { type: "tool_call"; id: string; name: string; input: unknown; parent?: string; kind?: StepKind; locations?: Location[] }
  // diff: the files the call changed, per file (src/diff.ts capDiff; patchCut: cut short, with the full totals)
  | { type: "tool_result"; id: string; output: string; isError: boolean; parent?: string; diff?: FileDiff[]; patchCut?: { add: number; del: number } }
  // A running subagent's latest step where its own steps don't show (claude's task_progress): a summary, else the last
  // tool's name; tools: how many it used.
  | { type: "progress"; text: string; tools?: number; parent: string }
  // always: what an "always" decision would grant, in words ("Bash commands starting with npm test", "writes under
  // src/"); absent when the agent offers no wider grant, and clients then offer allow/deny only. hidden: characters
  // of input cut to ASK_CAP, which the approval grants too; clients say so. before: a ticket_edit's ticket as hostd read it
  // when asking (the edit refuses if the tracker's copy changed since), for the question's diff.
  | { type: "approval_request"; id: string; tool: string; input: unknown; always?: string; hidden?: number; before?: TicketBefore }
  | { type: "approval_resolved"; id: string; decision: ApprovalDecision }
  // The agent asks the user (claude's AskUserQuestion and MCP elicitations, codex's requestUserInput, opencode's
  // question); the chat is needs-approval until answered. answers: per question, the chosen labels or the typed text
  // (custom); a secret question's answer is stored as "•••". null: declined.
  | { type: "question"; id: string; questions: Question[] }
  | { type: "answered"; id: string; answers: string[][] | null }
  | { type: "turn_start"; turn: number }
  | { type: "turn_end"; turn: number; costUsd?: number; diffstat?: DiffStat[]; model?: string; usage?: TurnUsage[]; account?: string } // model: as the agent reported it
  | { type: "status"; status: SessionStatus }
  | { type: "error"; message: string }
  | { type: "handoff"; to: string; agent: AgentKind } // this chat was continued in session `to` (session.handoff)
  | { type: "branch_switch"; from: string | null; to: string } // workspace.switch; from: null when HEAD was detached
  | { type: "moved"; fromHost: string } // workspace.import brought this chat here (fromHost: the client's name for the source)
  // hostd stopped the agent while it had background work, which ended with it; tasks: how many ran.
  | { type: "agent_stopped"; reason: StopReason; tasks: number }
  // The agent dropped its context (claude's /clear): clients fold what came before, handoffs start after it.
  | { type: "cleared" }
  // The agent's task list (claude's TodoWrite, opencode's todowrite, codex's plan), always the whole of it.
  | { type: "todos"; items: TodoItem[] }
  // session.rewind: the events after seq `to` and before this one are rewound away (kept; clients fold them, transcripts
  // leave them out; several compose, see handoff.ts liveEvents). Files stay as they are.
  | { type: "rewound"; to: number }
  // session.fork: this chat began as chat `from`'s events up to seq `at` (their seq and ts kept).
  | { type: "forked"; from: string; at: number }
  // session.shell: start, then end. output: stdout+stderr interleaved, the last 64 KB (cut: more came), secrets
  // redacted; exitCode null: killed (session.interrupt, the 10 min cap, a hostd restart) or failed to start.
  | { type: "shell"; id: string; command: string }
  | { type: "shell_end"; id: string; output: string; exitCode: number | null; cut?: boolean }
  // session.message: another chat's agent (from, its title and workspace name then) wrote to this chat; it waits for
  // the user here (session.deliver) until a message_resolved of its id. The sender's chat logs message_sent, and
  // message_resolved of the same id once resolved.
  | { type: "message"; id: string; from: string; fromTitle: string; workspace: string; text: string }
  | { type: "message_sent"; id: string; to: string; toTitle: string; text: string } // text: as the receiver got it (redacted)
  | { type: "message_resolved"; id: string; delivered: boolean }
  // The chat's review card (workspace.review), whole as of now: each round and each finding's state change appends it
  // again; clients show only the latest of a chat, where it stands.
  | { type: "review"; review: Review };

// A review of one chat's work by a read-only chat of another agent family (its reviewer), answered with the
// inspector's factory_verdict on the workspace's HEAD at the round's start (sha). pass: APPROVE when every criterion
// passes, null while the reviewer works (error: why it gave none). since: what changed from the round before
// ("2 commits, 3 files"). posted: its table was commented on the branch's PR. error: the round has no verdict (the
// worktree moved during it, the reviewer gave none, hostd restarted...). A finding is the reviewer's (text untrusted);
// sha on an open one: a later commit touched its file; fixed: that commit, and the next round's reviewer did not give
// it again; dismissed: the user's, with reason.
export interface ChatReviewFinding { id: string; file: string; line: number; text: string; state: "open" | "fixed" | "dismissed"; sha?: string; reason?: string }
export interface ReviewRound { round: number; sha: string; reviewer: string; agent: AgentKind; pass: boolean | null; criteria: FactoryCriterion[]; notes: string; findings: ChatReviewFinding[]; since: string | null; posted?: boolean; error?: string; ts: number }
export interface Review { session: string; workspace: string; rounds: ReviewRound[] }

// text: an active item's present-tense form where the agent gives one (claude's activeForm).
export interface TodoItem { text: string; status: "pending" | "active" | "done" }

export type StopReason = "idle" | "exited" | "trust" | "archived" | "switched" | "moving" | "released" | "hostd" | "rewound";

// omitted: what hostd left out of an event too large to send (its heavy payload: "diffstat (4.3 MB)").
export type SessionEvent = AgentEvent & { session: string; seq: number; ts: number; omitted?: string };

export interface Session {
  id: string;
  agent: AgentKind;
  agentSessionId: string | null;
  status: SessionStatus;
  permission: PermissionMode;
  workspace: Workspace;
  title: string;
  lastSeq: number;
  createdAt: number;
  // The chat's own choice (session.create / session.configure); absent: the agent settings' default.
  model?: string;
  effort?: string;
  fast?: boolean; // fast mode, where the model has one (ModelInfo.fast)
  options?: Record<string, string>; // AgentOption id -> value id; an absent one: the agent's default
  // Plan mode (PLAN_AGENTS only). It ends by session.configure, or by claude itself once its plan is approved.
  plan?: boolean;
  handoffFrom?: string; // created by session.handoff from this session
  reviewOf?: string; // a reviewer chat (workspace.review) of this session
  inspectOf?: string; // a factory inspector chat of this session (its item's builder)
  movedFrom?: { host: string; session: string }; // copied here by workspace.import; host: the client's name for it
  context?: ContextUsage; // as the agent last reported it; absent until it did
  todos?: TodoItem[]; // the agent's latest task list; absent before one and after a clear
  // Background tasks of the running agent (claude's Bash run_in_background, background Agents), held in hostd's
  // memory: a stopped agent or a hostd restart ends them. Absent from hostds older than VERSION's build id.
  tasks?: BgTask[];
  // Remote Control is on (session.remote): the claude.ai session that mirrors this chat, as its link.
  remote?: string;
  // A factory builder chat's open factory_ask (its item's FactoryItem.asking, while the item works), held in hostd's
  // factory: project and key answer it (factory.answer).
  asking?: NonNullable<FactoryItem["asking"]> & { project: string; key: string };
}

// startedAt/endedAt: hostd's clock (ms). The ended ones kept are the latest 20. tool: the call that started it
// (claude's Bash or Agent, codex's sub-agent spawn), when the agent says.
export interface BgTask {
  id: string;
  kind: "bash" | "agent";
  description: string;
  command?: string; // claude's bash: the command it runs, redacted, at most TASK_CMD characters
  name?: string; // claude's agent: its Agent call's name (a teammate's), redacted
  agentType?: string; // claude's agent: its subagent_type (e.g. "Explore")
  tool?: string;
  status: "running" | "completed" | "failed" | "stopped";
  startedAt: number;
  endedAt?: number;
}

// What fills the agent's context window, in tokens. compactAt: where the agent compacts on its own, when it says.
export interface ContextUsage {
  used: number;
  window: number;
  compactAt?: number;
}

// cacheWrite is 0 where the agent does not report it.
export interface TokenCounts { in: number; out: number; cacheRead: number; cacheWrite: number }
export interface TurnUsage { model: string; tokens: TokenCounts; costUsd?: number } // costUsd: the agent's own (opencode)
// A usage row's maker: an agent, or TypeSafe (the factory's decide and watch calls, never a chat).
export type UsageAgent = AgentKind | "typesafe";
export interface Account { id: string; agent: UsageAgent; kind: "subscription" | "apiKey" | "other"; label?: string; email?: string; name?: string } // label: the plan or key provider; name: the user's, from HostSettings.accounts
export type UsageState = "live" | "archived" | "removed" | "external";
export interface UsageRow {
  period: string; // YYYY-MM-DD: the day, or the week's Monday, in the asked tz
  project: { id: string | null; name: string; path: string | null };
  agent: UsageAgent; account: string; model: string; state: UsageState;
  // sessionIds: the group's distinct agent sessions (sessions is their count), so totals over groups count each once.
  // messages: turns whose primary model (most output tokens) is this row's, so a turn is one message in one row.
  sessions: number; sessionIds: string[]; messages: number; tokens: TokenCounts;
  costUsd: number; unpriced: boolean; // costUsd: the priced rows' sum; unpriced: some row of the group had no price
  estimated: boolean; assumed: boolean;
}
export interface UsageReport { rows: UsageRow[]; accounts: Account[]; missing: number; scanning: boolean }

// One model an agent offers on this host. id is what model settings take (opencode: provider/model).
export interface ModelInfo {
  id: string;
  name: string;
  provider?: string; // opencode: the provider's name
  efforts: string[]; // empty: the model takes no effort
  defaultEffort?: string;
  isDefault?: boolean; // what the agent runs when no model is set
  fast?: string; // the model has a fast mode (claude: "fast"; codex: the service tier that is it)
}
// A setting the agent advertises beside its models (claude: agent, outputStyle; opencode: agent). default: the value
// it runs with when the chat sets none, where the agent says.
export interface AgentOption {
  id: string;
  name: string;
  values: { id: string; name: string; description?: string }[];
  default?: string;
}

// A path on one host the user added. git: the path is a git repo root (worktrees allowed).
export interface Project {
  id: string;
  path: string; // realpath, unique per host
  name: string;
  git: boolean;
  createdAt: number;
  trustMode: TrustMode;
  // green: trusted mode, or ask with the file approved; yellow: ask with the file not (or no longer)
  // approved; red: unsafe; grey: no project file. Recomputed when hostd next reads the file
  // (settings.get, chat start, workspace.create); a change is sent as a project notification.
  trustColor: "green" | "yellow" | "red" | "grey";
  origin: string | null; // git origin URL, credentials stripped; null: none or not git
  views?: string[]; // its views' names (ProjectSettings.views), as the gated layers give them; absent: none
}
// How the project file is gated. ask (default): applies once the user approved this exact content
// (settings.trust). trusted: applies as is, edits included; a file that fails validation blocks
// workspace creation and chat starts. unsafe: ignored entirely (branchPrefix too), and chats default
// to permission "ask" whatever the agent's defaultPermission.
export type TrustMode = "trusted" | "ask" | "unsafe";

// Where chats run. A project has any number of worktree workspaces and at most one folder
// workspace (dir = the project path itself).
export interface Workspace {
  id: string;
  projectId: string;
  name: string;
  // workspace.rename's, else its first titled chat's while name is the default (a duck name, optionally -N, or the id on older workspaces). Absent: show name (older hostds too).
  label?: string;
  repoPath: string; // the project path
  dir: string; // where the agents run
  mode: WorkspaceMode;
  branch: string | null; // checked out in dir as hostd last looked (a turn's end, workspace.list/status); a duck worktree's placeholder may be renamed once, see session.rename
  // Its own base is where HEAD left this branch, computed each time (workspace.diff): a PR's base for one made from or
  // switched to a PR, else the project path's branch a new one was cut from; null (an adopted branch, older rows): the
  // repo's default (origin/HEAD, else main or master, else the project path's branch). Older hostds sent baseSha instead.
  baseBranch: string | null;
  port?: number; // first of 10 consecutive ports (DUCKDOCK_PORT..+9) reserved for its scripts
  setup?: SetupState; // absent: no setup script ran (folder workspace, none set, or project file not trusted)
  createdAt?: number; // hostd's clock (ms); a merged PR on its branch before this is an earlier workspace's. Absent: older rows and hostds.
  archivedAt?: number; // workspace.archive: worktree deleted, branch and chats kept, no port; workspace.restore undoes it
  movedFrom?: { host: string; workspace: string }; // created by workspace.import; host: the client's name for it
  movedTo?: { host: string; workspace: string }; // archived by a move to there; workspace.restore drops it
  running?: number; // run scripts going now (hostd's memory, not setup or teardown); absent: none
  // Lines of workspace.diff's default view (the whole branch, uncommitted and untracked too), as of hostd's last look:
  // its start, a create, restore or switch, a chat's turn end or a workspace.status (a few seconds after), and every 2 min. Absent outside git, archived, older hostds.
  // ahead: commits since its own base (WorkspaceStatus.ahead), 0 on the base branch itself.
  diff?: { added: number; removed: number; ahead: number };
  review?: { session: string; round: number; pass: boolean | null }; // its latest review round (workspace.review): the reviewed chat's
}
// code: exit code; null when killed, failed to start, or interrupted by a hostd restart.
export interface SetupState {
  state: "running" | "ok" | "failed";
  code?: number | null;
}
// startedAt/endedAt: hostd's clock (ms), of the last run since hostd started.
export interface ScriptState {
  name: string;
  title?: string; // display name; name stays the key
  command: string;
  default: boolean;
  running: boolean;
  code?: number | null; // last exit, once one ran
  startedAt?: number;
  endedAt?: number;
}

export interface WorkspaceStatus {
  branch: string | null; // checked out in dir now
  baseBranch: string | null; // the workspace's base branch (Workspace.baseBranch, the default resolved); null when baseSha is
  baseSha: string | null; // where HEAD left baseBranch now, the nearer of its local and origin copies (workspace.diff's own base); null on baseBranch itself, outside git
  ahead: number | null; // commits since baseSha; null when it is
  behind: number | null; // baseBranch's (origin's copy first) not in HEAD
  dirty: number | null; // changed + untracked paths; null outside git
  sessions: { id: string; agent: AgentKind; title: string; status: SessionStatus; costUsd: number }[];
  origin?: string | null; // the project's origin URL, credentials stripped; null: none
  // Against the branch's upstream as of the last fetch (git's own refs; workspace.git fetch moves them). upstream: its
  // name (origin/x); null: none set (push publishes the branch). Absent outside git, detached, older hostds.
  upstream?: string | null;
  sync?: { ahead: number; behind: number } | null; // null: no upstream, or it is gone on the remote
  fetchedAt?: number | null; // hostd's clock (ms), the repo's last fetch by anyone; null: never
  head?: { sha: string; subject: string; at: number } | null; // the commit checked out; at: committer time (ms)
  op?: "merge" | "rebase" | "cherry-pick" | "revert" | null; // under way in dir; workspace.git abort ends it
  conflicts?: string[]; // unmerged paths, at most 200
}

export interface BlobInfo {
  token: string;
  size: number;
  sha256: string; // hex
}
// What workspace.export tells workspace.import besides the bundle. headSha: the branch tip (the checkpoint's
// parent); checkpoint/tree: the saved state. origin: credentials stripped. secretNames: the ${secret:NAME}s the
// source's settings for the project use (names only); empty when they can't be read. movedFrom: the source's own.
export interface MoveMeta {
  workspace: string;
  name: string;
  label?: string;
  branch: string;
  baseBranch?: string | null; // older hostds sent baseSha instead: the default is taken
  headSha: string;
  checkpoint: string;
  tree: string;
  ownsBranch: boolean;
  origin: string | null;
  secretNames: string[];
  envDropped: string[]; // chat env names not carried: literal values (maybe keys) stay on the source; ${secret:…} refs go
  lastSeqs: Record<string, number>; // each chat's lastSeq at export, for workspace.archive's expectSeqs
  movedFrom?: { host: string; workspace: string };
}
// One carried chat in the chats blob: its row and every event as stored (seq and ts kept).
export interface MovedChat {
  id: string;
  agent: AgentKind;
  permission: PermissionMode;
  title: string;
  createdAt: number;
  opts: { model?: string; effort?: string; fast?: boolean; options?: Record<string, string>; plan?: boolean; env?: Record<string, string>; handoffFrom?: string; factory?: boolean; inspector?: boolean; role?: string; product?: boolean; reviewOf?: string; inspectOf?: string }; // inspectOf: a factory inspector of that session; reviewOf: a reviewer chat (workspace.review) of that session; factory: started by a factory line; inspector: as its inspector; role: as its role of that name; product: as the project's product (a role's chat of the project, not of an item)
  movedFrom?: { host: string; session: string };
  events: SessionEvent[];
}
// The ${secret:NAME} names env values of these settings use: host, every agent's, project and local layers.
export const secretNames = (s: HostSettings & ProjectSettings): string[] =>
  [...new Set([s.env, ...Object.values(s.agents ?? {}).map((a) => a?.env)].flatMap((e) => Object.values(e ?? {}))
    .flatMap((v) => [...String(v).matchAll(/\$\{secret:([^}]*)\}/g)].map((m) => m[1]!)))].sort();

// A GitHub pull request as `gh pr list` reports it. head/base: branch names; crossRepo: head is in a fork.
export interface PullRequest {
  number: number;
  title: string;
  url: string;
  author: string; // login
  head: string;
  base: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  crossRepo: boolean;
  review: "approved" | "changes" | "required" | null;
  checks: "pass" | "fail" | "pending" | null; // null: no checks
  mergeable: "clean" | "blocked" | "conflict" | "unknown";
  updatedAt: string; // ISO 8601, as gh prints it
  mergedAt?: string;
}

// One CI check of a PR (a check run or a commit status). duration: from startedAt to completedAt (or now).
export interface PrCheck {
  name: string;
  state: "pass" | "fail" | "pending" | "skipped";
  startedAt?: string; // ISO 8601
  completedAt?: string;
  url?: string;
}

export interface FileContent {
  path: string;
  size: number;
  binary: boolean;
  truncated: boolean; // only the first 1 MB is returned
  text: string | null; // null when binary
}

export interface HostInfo {
  version: string;
  platform: string; // e.g. "linux-x64"
  tools: Record<Tool, string | null>; // version or null if missing
  // Absent from hostds older than VERSION's build id.
  pid?: number;
  busy?: { sessions: number; scripts: number }; // chats working, awaiting approval or with background work; running script processes
  home?: string; // the hostd user's home dir
}

// Settings layers, later wins: host (hostd) -> project file (<project>/.duckdock/settings.toml, else a
// Conductor file) -> project local override (hostd) -> session.create params. Env values may reference
// ${secret:NAME}; only hostd resolves them, when it spawns an agent. No RPC returns a secret value.
export interface AgentSettings {
  binary?: string; // executable path; default: PATH lookup
  model?: string;
  effort?: string; // claude, antigravity: low|medium|high|xhigh|max; codex: model_reasoning_effort; opencode: variant
  defaultPermission?: PermissionMode; // when session.create omits permission
  env?: Record<string, string>;
}
// The env var naming an agent's own home dir (its login and config). hostd's sign-in check and the app's login
// use the agent env's value too, so they see the login its chats use.
// antigravity's is read off the agy binary's strings: no Antigravity doc names a home variable, and agy 1.5.2 keeps
// its login and conversations in ~/.gemini/antigravity-cli whatever ANTIGRAVITY_APP_DATA_DIR says (tried), so for
// agy the setting moves nothing. Kept until a documented one exists.
// opencode's is its config dir; its history is under $XDG_DATA_HOME/opencode (usage-scan.ts vendorData).
export const AGENT_HOME: Record<AgentKind, string> = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", opencode: "OPENCODE_CONFIG_DIR", antigravity: "ANTIGRAVITY_APP_DATA_DIR" };
// The executable a PATH lookup finds an agent by.
export const AGENT_EXE: Record<AgentKind, string> = { claude: "claude", codex: "codex", opencode: "opencode", antigravity: "agy" };
// Writing styles: a rule hostd puts before every agent's prompt (settings.ts STYLE_TEXT); none: the agent's own.
export const STYLES = ["askrubberduck", "none"] as const;
export type Style = (typeof STYLES)[number];
export interface HostSettings {
  agents?: Partial<Record<AgentKind, AgentSettings>>;
  env?: Record<string, string>;
  branchPrefix?: string; // default "duckdock/"
  shell?: string; // runs project scripts (`<shell> -lc <command>`); default $SHELL, else /bin/sh
  accounts?: Record<string, { name: string }>; // names for usage-report accounts; key: `${agent}:${id}`
  plan?: boolean; // new chats start in plan mode (PLAN_AGENTS); default true
  style?: Style; // the writing style before the prompt (STYLES); default "askrubberduck"
  // Under every project's own [factory] (file, local), merged key by key; its on (FactorySettings) turns the line on everywhere.
  factory?: FactorySettings;
  // Roles for every project's line; a project role of the same name merges over the host's.
  roles?: Record<string, FactoryRole>;
  typesafe?: { model?: string; url?: string }; // the TypeSafe the factory's typesafe specs call (WATCH_MODEL); default TYPESAFE_MODEL, TYPESAFE_URL
}
// Trackers a client synced here (its agents setting "sync", tracker.sync): which are set, never a token; the tokens
// are the secrets TRACKER_SECRETS names. With both, hostd serves tracker.call itself. repos: the client's tracker per
// repo (by originKey) and its filter, so hostd routes and filters as the client would. Kept apart from HostSettings,
// so a rolled-back hostd never meets it there.
export interface SyncedTrackers {
  linear?: Record<string, never>;
  jira?: { site: string; email: string };
  repos?: Record<string, { tracker: "linear" | "jira"; team?: string; project?: string; jql?: string; scope?: "free" | "all" }>;
}
// Linear's API key and Jira's API token on a host, as secrets (sync mode).
export const TRACKER_SECRETS = { linear: "DUCKDOCK_LINEAR_KEY", jira: "DUCKDOCK_JIRA_TOKEN" } as const;
// What an agent's duckdock MCP server (`duckdock mcp`) asks of a tracker: read a ticket, search mine, comment, move to
// started or done, create tickets, link them, edit one's title and description; release: the factory line's own (no tool), a ticket's release version.
// key: absent, the ticket the workspace branch names. origin: the project's (set by hostd).
export const TRACKER_OPS = ["get", "search", "comment", "move", "create", "link", "edit", "release"] as const;
export type TrackerOp = (typeof TRACKER_OPS)[number];
export const TRACKER_WRITES: readonly TrackerOp[] = ["comment", "move", "create", "link", "edit", "release"];
// A ticket's title and description (markdown) as read for a ticket_edit's question (approval_request.before).
export interface TicketBefore { key: string; title: string; body: string }
// The MCP server's ticket_edit as each agent names it: claude mcp__duckdock__x, codex duckdock.x, opencode duckdock_x.
export const TICKET_EDIT = /^(mcp__duckdock__|duckdock[._])ticket_edit$/;
// create's items, parents first: parent is an earlier item's ref or an existing ticket's key. epic: Jira's epic issue
// type; in Linear any parent is the epic (sub-issues). blockedBy, relates: refs of this call (any position) or keys.
export interface TicketDraft { ref: string; title: string; body: string; epic?: boolean; parent?: string; blockedBy?: string[]; relates?: string[] }
// mapped: move and comment only through the repo's mapped tracker, else nothing (the factory line's). link: blockedBy and
// relates add native relations to key; unlink drops every blocks/relates link between key and those, either direction.
// comment: the id of a comment to edit (hostd's task-list mirror and the factory's status only; tracker.call never
// passes an agent's on). version: release's (Jira's fixVersion, made if missing; Linear: a label of that name).
// title, body: edit's new title and whole new description, either or both. was: the ticket as its question showed it
// (hostd's, never an agent's): the edit refuses, writing nothing, if the tracker's title or description differ now.
export interface TrackerArgs { key?: string; query?: string; text?: string; state?: "started" | "done"; origin?: string; items?: TicketDraft[]; mapped?: true; blockedBy?: string[]; relates?: string[]; unlink?: string[]; comment?: string; version?: string; title?: string; body?: string; was?: { title: string; body: string } }
// The MCP server's tools that only read; the others write (comment, move, create, link, edit) and need the chat's approval.
// session_message counts as one: the user approves it in the receiving chat (session.deliver), not the agent's prompt.
// session_start, factory_enqueue and review_request are not: the chat's user approves each.
export const MCP_READ_TOOLS = ["ticket_get", "ticket_search", "session_list", "session_message", "session_read", "review_read"] as const;
// session.peers: another chat of this host, as an agent sees it.
export interface Peer { id: string; title: string; workspace: string; branch: string | null; status: SessionStatus }
// session.message's caps: characters of one text, and messages waiting for the user in one chat.
export const MAX_MESSAGE = 16 << 10, MAX_PENDING = 5;
// session.start's cap: chats one caller started that are still there.
export const MAX_STARTS = 5;
export interface RunScript {
  command: string;
  title?: string; // shown instead of the id; blank: none
  cwd?: string;
  default?: boolean;
}
export interface ProjectSettings {
  scripts?: { setup?: string; teardown?: string; runMode?: string; run?: Record<string, RunScript> };
  env?: Record<string, string>;
  files?: string[]; // globs of gitignored files copied into new worktrees
  branchPrefix?: string;
  prompt?: string; // general instructions, appended to the agent's system prompt
  // pr.list archives (workspace.archive) an idle, clean worktree workspace whose branch's PR it finds merged, with
  // no open PR left on that branch; a busy or dirty one gets a notice instead. Off by default; branches stay.
  autoArchiveOnMerge?: boolean;
  plan?: boolean; // over the host's plan
  style?: Style; // over the host's style
  // The factory line (factory.*): absent, nothing can be enqueued. From the project file while trusted (an agent
  // editing its limits stops the line), or local settings (outside the repo). wip: items working, claimed, inspecting or waiting for the human at once in this project (a draft PR or a delivered document frees its place); maxTurns, maxUsd and
  // stallTurns (turns in a row that change no file) send an item to waiting-human; retries: defects (no commits,
  // uncommitted work, no result document) sent back to the chat before that; stallTurns counts code items only.
  factory?: FactorySettings;
  // The line's roles (factory.ask): by name, who answers a builder's question to it. Read-only chats in the item's
  // worktree: claude alone, in plan mode, asking (never bypass), without ROLE_DENIED_TOOLS. Not codex: its plan mode
  // is only instructions to the model, and its sandbox and approvals would let a role write, commit and push in the
  // builder's worktree. brief: who the role is and what it answers for. Gated as factory is.
  roles?: Record<string, FactoryRole>;
  // Views (view.run, view.open), by name (VIEW_NAME). Gated as factory is.
  views?: Record<string, ViewSettings>;
}
// A view: an agent chat (agent, model; claude by default) builds files in a directory from prompt, with {ticket}, {range}
// (base..sha; empty at the gate) and {stage} put in, after keep (a directory relative to the repo) is copied there from
// the project's own checkout; then serve (a shell command, in that directory, with $PORT and env PORT) shows them on a
// host port, opened through the host's tunnel. at: the factory stages it runs by itself, gate (a proposed item, in a
// detached worktree of origin's head, removed once it leaves the gate) and accept (an item entering inspecting, in its
// worktree). The gate's runs by itself only for an item the owner put on the line (source human or chat): its chat runs
// with bypass on the ticket's text, untrusted till the human's go, so a tracker's or a builder's proposal gets one only
// by the human's view.run or view.open, the click its consent. A view's failure never moves its item: only its state
// (FactoryItem.views) says so. What it writes must be
// gitignored: an item's worktree it leaves dirty parks the item ("worktree changed during inspection").
export interface ViewSettings { at?: ("gate" | "accept")[]; agent?: AgentKind; model?: string; keep?: string; serve: string; prompt: string }
export const VIEW_NAME = /^[a-z][a-z0-9-]{0,30}$/;
// A view's last build in a directory; log: its chat's output tail on a failure.
export interface ViewState { name: string; state: "building" | "ready" | "failed"; stage: "gate" | "accept" | "manual"; log?: string }
export interface FactoryRole { agent: "claude"; model?: string; brief: string }
export const ROLE_DENIED_TOOLS = ["Bash", "Edit", "Write", "NotebookEdit"]; // claude's write tools, never a role's: plan mode only asks before them
export const MAX_ROLE_BRIEF = 4000, MAX_ASK = 4000, MAX_ASKS = 3, MAX_ASK_OPTIONS = 6; // a brief's and a question's characters; questions an attempt
// tracker: hostd moves the item's ticket (its key) to started when its chat starts and to done when its PR is merged,
// through the repo's mapped tracker (Trackers.repos); a failure is a log note, never a stop. Default on.
// inspector: a claimed item is inspected before its PR by a second chat in its worktree; absent: on, its agent the
// other family of the builder's (claude <-> codex). false: no inspection, claimed goes straight to pr; code only, a
// document kind's result is always inspected.
// check: a shell command (the project's shell, its scripts' env) run in the worktree as a code item enters inspecting;
// non-zero or past limits.factoryCheckMs: back to the builder with its output's tail (an attempt, as no commits);
// zero: the inspector starts with that tail in its prompt. Unset: the inspector runs the tests itself.
// protected: globs over the repo's paths; a claimed code item whose branch (git diff --name-only <merge-base>..HEAD) touches
// one goes to the human (waiting-human, the paths in its reason) before any inspector or PR. [] guards none.
// watch: the watchdog's thresholds (FACTORY_WATCH), in minutes and calls; past one an item gets a note, nothing more.
// heldDays: a merged item's window (calendar days): kept once it passes without a revert of its landed SHA.
// auto: the owner's rules for a proposal (factory.propose) to pass the gate by itself; the first whose from matches
// decides, its limits capping the item's (min of both). None: every proposal waits for the human. weekUsd: the
// spent of the items a rule passed in the last 7 days, plus the candidate's maxUsd, stays within it, else it waits;
// false: no cap. A human's go is never capped.
// accept: who accepts a document kind's result (FactoryAcceptor), by kind (a built-in's or one of kinds), else default,
// else the human; a kind done by commits is always the human's (its merge). A role must be in [roles] (claude) when the document is delivered, else the human accepts.
// product: the project's product, a role of [roles], in one read-only chat of the project (its worktree workspace
// factory-product): what waits for the human goes to it first, by flag (each default on): gate (a proposal no auto rule
// let go), disputes, questions (a builder's to the human). Its verdict (factory.decide) is journaled (FactoryDecision)
// and takes effect as the human's would, only past the watch: none (watch.model unset), the human confirms each
// (factory.confirm). goal: the project's, in the product's brief and the watch's context.
// watch.model: the watch, a decision model apart from the product (WATCH_MODEL), each point one choice question (ok,
// no): it sees the decision, the journal and the goal, never a transcript. pass: the probability an answer needs (all
// "ok": in effect; any "no": blocked, to the human); blocks: blocked decisions in a row that pause the project's autopass (the human resumes it, factory.resume);
// votes: runs whose share of answers is the probability.
// product.revise: how heavy a product's revision of its own decision (factory.revise) may be to skip the human
// (FACTORY_REVISE): maxItems the items it touches (its item and those spawned from it, at any depth, on the line),
// maxUsd their maxUsd summed. Under half of both: watched as any decision; over either: the human's (factory.confirm);
// between: the watch is asked first whether it is safe without the human, a sure "ok" watches it as any decision.
// watch.admit, admitN: the watch decides alone only once admitted (FactoryAdmission): the project's latest eval
// (factory.watch_eval) on this very model, of at least admitN decisions, agreeing with the human on at least admit of
// them. Not admitted: it still answers (shadow, journaled), and every decision is the human's to confirm.
// decide: fast decisions, typed questions (DECIDE_QUESTIONS) answered by a decision model (model: WATCH_MODEL; typesafe all in
// one call), before the product or the human:
// a proposal at the gate no rule let go (one_task, clear, fits, injected, duplicate), a dispute (keep), a builder's
// question to the human (route). pass: by question, the probability an answer needs to take effect (FACTORY_DECIDE.pass);
// unclear, a failure or less goes on to the product, then the human. A sure injected, or a dispute's sure drop, is the
// human's alone. admit, admitN: as watch's, by question (factory.decide_eval); not admitted, the answer is journaled
// only (shadow). votes: as watch's.
// from: whose proposals the rule lets go: a line builder's (agent), a dispatcher chat's (chat, factory.submit) or the
// tracker's (tracker, intake).
// intake: status, the mapped tracker's status name (any case) whose open tickets enter the gate by themselves (source
// tracker:<status>), polled with the PR poll from the repo's mapped listing (its scope: assigned to me by default);
// none read, or the listing failing: nothing enters. A key the line has had never enters so: the human enqueues it.
export interface FactoryAuto { from: "agent" | "chat" | "tracker"; maxUsd?: number; maxTurns?: number }
export interface FactoryProduct { role: string; goal?: string; gate?: boolean; disputes?: boolean; questions?: boolean; revise?: { maxItems?: number; maxUsd?: number } }
// kinds: the owner's kinds of work, by name (FACTORY_KIND), and additions to the built-in ones (FACTORY_KINDS, their done
// fixed): done says what ends it, commits (a PR) or a document; instruction follows the builder's standard one,
// criteria the task's own for the inspector (before the kind's two fixed ones); agent, model: the kind's builder,
// over the project's and the router's.
// route: the model router (factory.route); auto: a new task of a kind without agent or model of its own gets the
// router's best model (a run on a project's model till one has minN finished runs).
export interface FactoryKindSettings { done?: "commits" | "document"; instruction?: string; criteria?: string[]; agent?: AgentKind; model?: string }
// merge: hostd merges a pr item by itself once all its facts hold (M1–M9, factory.ts mergeWait), checked each PR poll, the first one
// missing on its ticket's status ("Merge: waits for M3 (...)"); then gh pr ready and gh pr merge --squash
// --match-head-commit <sha> (--admin with admin). signoff: "protected" (default; the human's accept only where a
// protected path changed, M5), "always" (the human's accept on every one, M6: factory.accept accept on the pr item).
// The human's accept is on a sha: a resolve to pr records it on that one. Unset: nothing merges by itself.
// release: hostd cuts a release of the project by itself once its facts hold (R1–R5, factory.ts cut), checked each PR poll,
// on the candidate (origin's default branch head) in a worktree of its own: test there (once a candidate), then recipe
// (a shell command, once a candidate); the version tag that contains the candidate goes to each included ticket.
// No recipe: the facts and "ready" alone. signoff: the human's factory.release_signoff on the candidate's sha too.
// Each included ticket's status says "Release: waits for R<n> (...)". Unset: nothing releases by itself.
export interface FactoryMerge { signoff?: "protected" | "always"; admin?: boolean }
export interface FactoryRelease { test?: string; recipe?: string; signoff?: boolean }
// on: the line runs; unset, it runs where the project's own layers (file, local) have [factory]. The host's true turns
// it on in every project of the host; a project's false turns it off there.
export interface FactorySettings { on?: boolean; merge?: FactoryMerge; release?: FactoryRelease; auto?: FactoryAuto[]; writes?: FactoryWriteRule[]; protected?: string[]; weekUsd?: number | false; heldDays?: number; wip?: number; maxTurns?: number; maxUsd?: number; retries?: number; stallTurns?: number; agent?: AgentKind; model?: string; tracker?: boolean; check?: string; inspector?: false | { agent?: AgentKind; model?: string }; watch?: { silentMin?: number; turnMin?: number; repeats?: number; model?: string; pass?: number; blocks?: number; votes?: number; admit?: number; admitN?: number }; accept?: Record<string, FactoryAcceptor>; product?: FactoryProduct; kinds?: Record<string, FactoryKindSettings>; decide?: { model?: string; pass?: Partial<Record<DecideQuestion, number>>; admit?: number; admitN?: number; votes?: number }; route?: { auto?: boolean; minN?: number }; intake?: { status: string } }
export const FACTORY_KIND = /^[a-z][a-z0-9-]{1,30}$/;
export const MAX_KIND_INSTRUCTION = 2000, MAX_KIND_CRITERIA = 10, MAX_KIND_CRITERION = 500;
export const FACTORY_ROUTE = { minN: 5, days: 30 };
// watch.model and decide.model: claude:<model> (one SDK turn, tools [], a call per question) | typesafe | typesafe:<model> (the
// System One decisions API, POST <HostSettings.typesafe.url>/systemone, all the questions in one call; typesafe the host's model,
// typesafe:<model> over it; its key the host secret TYPESAFE_KEY; each call a usage row, agent typesafe). Never codex: codex exec runs
// an agent with shell and file tools, a read-only sandbox only limits what they write; the watch must have none.
// Groups: 1 claude, 2 its model; 3 typesafe, 4 its model if given.
export const WATCH_MODEL = /^(claude):([\w.:\[\]-]+)$|^(typesafe)(?::([\w.:\[\]\/-]+))?$/;
// model "off": a settings layer's way to unset a lower layer's watch or decide model (null in a patch deletes only its
// own); the effective factory settings never carry it.
const dropOff = <T extends { model?: string }>(x?: T) => (x?.model === "off" ? (({ model: _, ...r }) => r)(x) as T : x);
export const factoryOf = <F extends FactorySettings>(f: F): F => ({ ...f, watch: dropOff(f.watch), decide: dropOff(f.decide) });
export const TYPESAFE_MODEL = "jev-latest", TYPESAFE_URL = "https://api.typesafe.ai/v1/", TYPESAFE_KEY = "TYPESAFE_API_KEY";
// ponytail: the Builder pack's rate ($19.99 / 20,000 credits); another pack prices a credit apart.
export const TYPESAFE_CREDIT_USD = 0.001;
export const DECIDE_QUESTIONS = ["one_task", "clear", "fits", "injected", "duplicate", "keep", "route"] as const;
export type DecideQuestion = typeof DECIDE_QUESTIONS[number];
export const FACTORY_DECIDE = { pass: 0.9, admit: 0.9, admitN: 10, votes: 5 };
// A product's verdicts, by what it decides on; escalate leaves the matter to the human.
export const DECIDE_VERDICTS = { gate: ["go", "clarify", "defer", "kill", "research", "escalate"], dispute: ["keep", "drop", "escalate"], question: ["answer", "escalate"] } as const;
export type FactorySubject = keyof typeof DECIDE_VERDICTS;
// One decision of the product, journaled (factory.decisions). key, run: the item it is on; matter: what it was asked
// (the proposal, the criterion and why, the question: agents' text, untrusted); verdict, reason, text (a question's
// answer): the product's, untrusted, null till it decides. watch: the watch's answer on its first point not in order
// with p ≥ pass (or its last: all in order), null unwatched. outcome: asked (the product's to decide), watching,
// applied (in effect), blocked (the watch said no), unsure (the watch was not sure), confirm (no watch, or the
// autopass paused: the human's to confirm), confirmed, rejected (the human said no), escalated (the product left it
// to the human, or gave none), void (the matter was settled meanwhile). pending: in Needs you, the human's now.
// watchUsd: the watch's dollars on it (the project's watch spend). revises: the decision of the product's it revises
// (factory.revise; subject, key, run and matter are that one's), null for a decision on a matter put to it.
// subject write: a line chat's tracker write a [[factory.writes]] rule applied (by rule <n>, outcome applied), on the item
// whose chat wrote; matter what it did.
// A fast decision (by decide:<model>): one question's answer (verdict) and p; matter the state it was asked on, watchUsd
// its dollars; outcome applied (in effect), shadow (not admitted, or advice on the human's own enqueue: journaled only)
// or unsure (gone on to the product or human).
export interface FactoryDecision {
  id: number; project: string; key: string; run: number; subject: FactorySubject | "write"; matter: string;
  verdict: string | null; reason: string | null; text: string | null; by: string;
  watch: { point: string; answer: string; p: number; reason: string; model: string } | null;
  outcome: "asked" | "watching" | "applied" | "blocked" | "unsure" | "confirm" | "confirmed" | "rejected" | "escalated" | "void" | "shadow";
  pending: boolean; watchUsd: number; ts: number; updatedAt: number; revises: number | null; question?: DecideQuestion; p?: number;
}
// One run of the watch over the recorded set (factory.watch_eval): the product's decisions the human answered
// (confirmed, rejected, or blocked or doubted and then decided by the human), the latest 50, each asked as it was live
// with the journal as it stood then; agree: those where the watch was sure of the human's answer (four sure oks for an ok, a
// sure no for a no; a failure or a doubt agrees with nothing). weekly: hostd's own
// run, once a week for an admitted model (a fall below the bar takes its admission).
// question: a decide model's run on that question (factory.decide_eval): its fast decisions the human then answered
// in kind (the gate's go a yes to all, a clarify whose note starts with J1–J5 or a question's name that one's no; a
// dispute's keep or drop), each asked again on its state; agree: a sure answer the human's.
export interface FactoryWatchEval { model: string; n: number; agree: number; at: number; weekly: boolean; question?: DecideQuestion }
// A project's watch admission (factory.list), while it has watch.model: eval its latest; lost: a weekly run took it.
export interface FactoryAdmission { model: string; eval: FactoryWatchEval | null; admitted: boolean; lost: boolean }
// human; role:<name>: that role's read-only chat accepts or rejects (factory_accept_verdict); role+report:<name>: as
// role:, and what it accepted waits in Needs you till the human has seen it (factory.accept seen).
export type FactoryAcceptor = "human" | `role:${string}` | `role+report:${string}`;
export const FACTORY_DEFAULTS = { wip: 1, maxTurns: 30, maxUsd: 10, retries: 2, stallTurns: 3, heldDays: 7, weekUsd: 20 as number | false };
export const FACTORY_PROTECTED = [".github/**", ".duckdock/**"]; // FactorySettings.protected when unset
export const FACTORY_WATCH = { silentMin: 15, turnMin: 60, repeats: 5, pass: 0.9, blocks: 3, votes: 5, admit: 0.9, admitN: 10 };
export const FACTORY_REVISE = { maxItems: 2, maxUsd: 5 };
// queued → working → claimed (commits, clean tree) → inspecting (the inspector chat's factory_verdict; a fail goes
// back to working) → pr (a draft PR) → merged | closed (the PR's outcome, from GitHub) → (merged, in its held window)
// kept | escaped (a revert of its landed SHA on the base branch within the window, or factory.escape). Only hostd
// moves an item, by its artifacts; waiting-human leaves only by factory.resolve (to queued, dropped or pr), and a pr item may be dropped by it.
// merged and after it, closed and dropped are off the line: the key can be enqueued again, as a new run. proposed (a
// line agent's factory.propose) waits in the gate: factory.gate's go (or an auto rule) queues it, defer parks it in
// deferred (go later), kill drops it; neither proposed nor deferred holds a wip place or starts. A kind other than
// code (FactoryKind) ends in a document, not a PR: working → claimed (its factory.result) → inspecting → delivered
// (waits for its acceptor: factory.accept, or a role's factory_accept_verdict) → accepted (off the line). delivered
// holds no wip place (the work is done). Accepted by a role, it is held heldDays: escaped by factory.escape, or by the
// role's own revert, within them. applied: a batch of tracker writes (FactoryItem.writes) let go, its checked rows
// written in the tracker on its go, never run on the line (off the line).
export type FactoryState = "proposed" | "deferred" | "queued" | "working" | "claimed" | "inspecting" | "pr" | "merged" | "kept" | "escaped" | "closed" | "waiting-human" | "dropped" | "delivered" | "accepted" | "applied";
// A line chat's tracker write (tracker.call from the chat of an item in working, claimed, inspecting, pr or
// waiting-human): applied at once when a [[factory.writes]] rule (FactoryWriteRule) covers it, else a row of its item's
// open write batch, one FP-<n> in proposed (a new one when none waits). args: as tracker.call passed them (key resolved,
// no origin). was: its ticket as read at the proposal (a keyed op's): at its updatedAt, title and body (an edit's
// diff), moved on past each of the line's own writes to it (its status comment, this batch's rows); a row whose ticket's
// updatedAt differs at the go, or as the go reaches it, is changed and can't be applied. parts: an edit's changed parts.
// why: what put it at the gate. done: applied, what it did ("edited DD-74").
export const FACTORY_WRITE_OPS = ["edit", "comment", "link", "move", "create"] as const;
export type FactoryWriteOp = (typeof FACTORY_WRITE_OPS)[number];
export const FACTORY_WRITE_PARTS = ["kind", "criteria", "title", "body"] as const;
export type FactoryWritePart = (typeof FACTORY_WRITE_PARTS)[number];
export interface FactoryWrite { op: FactoryWriteOp; args: TrackerArgs; was?: { at: string; title: string; body: string }; parts?: FactoryWritePart[]; why: string; changed?: true; done?: string }
// [[factory.writes]]: the owner's rule for a line chat's write to pass without the gate. ops: which (move never: a
// move, a close, is always the human's); parts: an edit's, all of its changed parts among them (unset: any); on: own
// (the item's ticket and its subtasks; a create's tickets under it), any. The first that matches decides; none: the gate.
export interface FactoryWriteRule { ops: Exclude<FactoryWriteOp, "move">[]; parts?: FactoryWritePart[]; on: "own" | "any" }
// What the work makes: code (commits, a PR) or a markdown document (factory.result); a kind of [factory.kinds] says
// which by its done. A ticket's is its description's "Kind: <name>" line (read with its text); an FP-<n>
// proposal's is suggested by it and set by the human at the gate. A kind neither built in nor configured is refused.
export type FactoryKind = string;
export const FACTORY_KINDS = ["code", "research", "analytics", "experiment", "plan"] as const; // built in: code by commits, the rest documents
export const MAX_FACTORY_RESULT = 100_000; // a document's characters
// One criterion's answer; text: the criterion, as hostd put it to the inspector.
export interface FactoryCriterion { id: string; text: string; pass: boolean; evidence: string }
// An inspection's answer for one round (each claimed → inspecting is one); sha: the HEAD it inspected.
export interface FactoryVerdict { run: number; round: number; sha: string | null; pass: boolean; criteria: FactoryCriterion[]; notes: string; ts: number }
export interface FactoryItem {
  project: string;
  key: string; // the ticket's; it names the workspace and branch
  state: FactoryState;
  kind: FactoryKind;
  result: string | null; // a document kind's: the document handed in and not failed or rejected (null once it is) (markdown; the agent's, untrusted: render, never run)
  prompt: string; // the ticket's text (draftOf) as the run's first start read it and sent it; before that, as enqueue read it
  url: string | null; // its ticket's, in the tracker; null: an FP-<n> proposal's own key
  writes: FactoryWrite[] | null; // a line chat's batch of tracker writes: its checked rows written on go, never run; no kind, blockers or research at the gate
  attempts: number; // defects, failed inspections and rejects sent back to the chat
  turns: number;
  costUsd: number;
  workspace: string | null;
  session: string | null;
  inspector: string | null; // its inspector chat
  verdict?: FactoryVerdict; // this run's latest
  reason: string | null; // why it is where it is: a limit, a defect, the PR's URL, the landed SHA
  busy?: "pr"; // the user's To PR under way (push, gh pr create): its buttons are off till it lands or fails
  // [factory.merge], [factory.release] (DD-38), absent when unset: sha, the commit its merge is on (its HEAD); signed, the
  // one the human accepted (factory.accept on a pr item, a resolve to pr); mergeWait (a pr item's), releaseWait (a landed
  // one's, till released): what its merge, its release waits for, as its ticket's status says ("waits for M3 (...)");
  // unsettled: its key's newest escaped run blocks a release (R2) till settled (factory.settle).
  sha?: string | null;
  signed?: string | null;
  mergeWait?: string | null;
  releaseWait?: string | null;
  release?: string | null; // the version tag its landed commit first shipped in
  unsettled?: boolean;
  // watch: the watchdog's note on its running chat ("silent 15m", "turn 60m", "repeats Bash ×5"). ask: the builder's
  // pending question (answered by session.answer; it does not park the item). waitUntil: a turn failed at the
  // provider (rate limit, overload): nothing is judged before it, then the chat is told to carry on.
  watch: string | null;
  ask: { id: string; questions: Question[]; ts: number } | null;
  waitUntil: number | null;
  // asking: the builder's open factory.ask (it stays working, its turns not judged meanwhile); to: a role's name or
  // "human" (answered by factory.answer); unanswered: the role that gave no answer, the question now the human's.
  // question, options (its choices; the answer stays text, a pick its label): the builder's, untrusted.
  // product: with the product first (factory.decide), not yet the human's. answered: its answer is in, on its way to
  // the builder (sent once its turn is over).
  asking: { to: string; question: string; options?: AskOption[]; ts: number; unanswered?: string; product?: boolean; answered?: boolean } | null;
  // dispute: the builder's open factory_dispute of a criterion the latest verdict failed (it stays working, its turns
  // not judged meanwhile), for the human's factory.dispute; why and evidence: agents' text, untrusted.
  dispute: { criterion: string; text: string; why: string; evidence: string; ts: number; product?: boolean } | null;
  heldUntil: number | null; // merged: its window's end
  run: number; // 1, then one more each time the key is enqueued again
  // source: who put it in: the human (enqueue), a line agent (propose), a user's chat (factory.submit) or the tracker
  // (tracker:<status>, [factory.intake]); all but the human's untrusted text, read, never run, till go. spawnedFrom: the proposing item's key, or "chat <its title>". acceptor: who accepts its result (code: the human, the PR's merge), fixed
  // once delivered, else as the settings say now. acceptedBy: who did ("human", "role:<name>"). report: accepted by a
  // role+report acceptor, not yet seen by the human.
  // maxUsd, maxTurns: its own limits under the project's (an auto rule's), null: the project's.
  source: "human" | "agent" | "chat" | `tracker:${string}`;
  spawnedFrom: string | null;
  parent: string | null; // its ticket's parent in the tracker (a subtask's, an epic child's), as read with the ticket
  // blockedBy: keys it waits for, its ticket's blocked-by links as last read (each check reads them again; an FP-<n>'s,
  // the gate's), each cleared by fact: a code item's landed SHA in origin/<the base it starts from>, a
  // document's accepted, a key off the line its ticket done in the repo's mapped tracker; an escaped, closed or dropped
  // one never clears (the item goes to waiting-human). blocked: queued and not all cleared yet: it neither starts nor
  // holds a wip place (reason: what it waits for, checked with the PR poll).
  blockedBy: string[];
  blocked: boolean;
  acceptor: FactoryAcceptor;
  acceptedBy: string | null;
  report: boolean;
  maxUsd: number | null;
  maxTurns: number | null;
  views?: ViewState[]; // its views' last builds, this run's; absent: none ran
  createdAt: number;
  updatedAt: number;
}
// A project's outcomes over the last days (factory.metrics), by run (each enqueue of a key is one). closed: runs that
// reached their end then; held: kept of kept + escaped, its Wilson 95% interval (null with none); fpy: of the runs
// merged then, those kept with no defect sent back, no wait for the human and one inspection round; limited: of
// the runs that moved then, those parked on a limit; humanMin: minutes within the period that runs waited in
// waiting-human or on their builder's questions, pending ones up to now; inWindow: merged now. All of these count
// the runs of kinds done by commits alone; kinds (absent: none): each document kind with runs that moved then, accepted (runs accepted then), rejected (the
// acceptor's rejects then), escaped (accepted runs escaped then) and the ended runs' dollars over accepted.
export interface FactoryMetrics {
  project: string;
  days: number;
  closed: { kept: number; escaped: number; closed: number; dropped: number };
  held: { k: number; n: number; lo: number; hi: number } | null;
  usdPerKept: number | null; // the closed runs' dollars (all of each run's, resolves included) over kept
  fpy: { k: number; n: number };
  limited: { k: number; n: number };
  humanMin: number;
  inWindow: number;
  kinds?: { kind: FactoryKind; accepted: number; rejected: number; escaped: number; usdPerAccepted: number | null }[];
  watchUsd?: number; // the watch's dollars on decisions made then (absent: none)
}
// The model router (factory.route): by kind, each (agent, model) its finished runs had as builder in the last days: ok
// (kept, a document kind's accepted) of n (ended), the Wilson 95% interval, the ended runs' dollars over ok. best: the
// highest lower bound of those with n >= minN, the cheaper on a tie; none such: null. model null: the agent's default.
export interface FactoryRouteModel { agent: AgentKind; model: string | null; k: number; n: number; lo: number; hi: number; usdPerOk: number | null }
export interface FactoryRoute { project: string; days: number; minN: number; auto: boolean; kinds: { kind: FactoryKind; models: FactoryRouteModel[]; best: FactoryRouteModel | null }[] }
// A lesson of a project's line (factory.lessons): worded by a decision model (the watch's, else the product's) from
// hostd's facts of an inspection's fail or an escape; numbered, deduped, counted and retired by hostd alone; active only
// once the human approves it (factory.lesson). id: never given again (L<id> in a builder's prompt). text: up to
// MAX_LESSON characters, a model's from agents' evidence (the human may edit it): untrusted. helped, harmed: the kept or
// accepted, the escaped runs whose builder named it ("lessons: L3, L7" in a commit, or a document's last message). A
// retired one left the prompt: harmed > helped with harmed >= 2, the human's reject or retire. source: the run it came from.
export interface FactoryLesson { id: number; project: string; text: string; state: "proposed" | "active" | "retired"; helped: number; harmed: number; source: { key: string; run: number }; ts: number; updatedAt: number }
export const MAX_LESSON = 500, MAX_LESSONS = 15; // a lesson's characters; active ones in a builder's prompt, the newest
// A review round on the run's PR (factory.reviews): a GitHub review, oldest first, numbered from 1. reviewer: its
// author's login; sha: the commit it reviewed; changed: the paths changed since the previous round's sha (null: the
// first round, or git could not say). findings: its threads, each at path:line with its first comment (a reviewer's
// text, untrusted) and status: fixed (the code it points at changed since: outdated), declined (resolved as it
// stands), open. url: the review on GitHub, where the reviewer's conversation is.
export interface ReviewFinding { path: string; line: number | null; text: string; status: "open" | "fixed" | "declined"; url: string | null }
export interface FactoryReview { round: number; reviewer: string; sha: string | null; verdict: "approve" | "changes" | "comment"; ts: number; changed: string[] | null; findings: ReviewFinding[]; url: string | null }
// A readiness fact (factory.ready), the entry criterion hostd checks for every source: tracker (E1: the ticket read
// from the mapped tracker; detail: the tracker's name, else why not), factory (E8: a trusted [factory] in a git repo;
// detail: "", else why not), open (E2: todo or started; detail: its state), criteria (E3: a list under the description's
// "Acceptance criteria" heading; detail: how many), kind (E4: its "Kind: <name>" line names a kind of the project;
// detail: the name, "" none), blockers (E5: each blocked-by link's ticket done or canceled; detail: the open ones, "KEY
// state" comma-separated; not ready only by these, it is taken in and waits queued, checked again before it starts),
// line (E6: no item of its key on the line; detail: its state on the line, or "report"), epic (E7: no tickets under it;
// detail: how many). An unread ticket's row has the first two alone. detail is data: the client words it.
export interface FactoryFact { id: "tracker" | "factory" | "open" | "criteria" | "kind" | "blockers" | "line" | "epic"; ok: boolean; detail: string }
// The gate's judgments on a ticket (factory.ready), each a decision model's (DD-39's decide()) where admitted, else the
// product's, then the human's; the human's own "to the line" is the human's go. answer, reason: a model's advice, null
// none asked; shadow: not admitted, advice only.
export const FACTORY_JUDGMENTS = ["one_task", "clear", "fits", "injected", "duplicate"] as const;
export interface FactoryJudgment { id: (typeof FACTORY_JUDGMENTS)[number]; answer: string | null; reason: string | null; shadow: boolean }
// brief: the ticket's part of the prompt the builder gets (tickets.ts draftOf; tracker text, untrusted; read again at
// the run's first start). blocks: the factory's own parts of it, in the prompt's order, the brief between instruction
// (with kind) and similar: lessons (the project's active ones), instruction (the line's), kind (the kind's own
// instruction, the owner's), similar (past tasks like it); an empty one left out. ready: every fact ok but blockers.
export const READY_BLOCKS = ["lessons", "instruction", "kind", "similar"] as const;
export interface FactoryReadyRow { key: string; title: string; url: string; kind: FactoryKind | null; brief: string; blocks: { id: (typeof READY_BLOCKS)[number]; text: string }[]; facts: FactoryFact[]; ready: boolean }
// line: the factory's settings, not the ticket's: the builder a new chat of the first row's kind gets (route: the
// router picks), the inspector (false: none), limits, wip and the items queued now, gate: the product role that decides
// first at the gate (null: the human), halted, protected (the globs whose paths a change touches need the human's
// accept). judgments: the gate's on the first row.
export interface FactoryReady {
  key: string; title: string; epic: boolean; rows: FactoryReadyRow[]; judgments: FactoryJudgment[];
  line: { agent: AgentKind; model: string | null; route: boolean; inspector: AgentKind | false; maxTurns: number; maxUsd: number; wip: number; queued: number; gate: string | null; halted: boolean; protected: string[] };
}
export interface FactoryLog { project: string; key: string; run: number; ts: number; from: FactoryState | null; to: FactoryState; reason: string | null }
export type EffectiveSettings = HostSettings & ProjectSettings & { branchPrefix: string };
export type SettingsSource = "duckdock" | "conductor" | "conductor.json" | null;
// The project file is repo content. Its env, prompt, files and scripts apply only while "trusted":
// the user approved this exact content (hash: sha256 of source name + file bytes), or the project's
// trustMode is "trusted" (with or without a file: agents also get ticket writes). "changed": approved once,
// edited since. "none": no project file and mode not "trusted".
// branchPrefix applies regardless, except in an unsafe project.
export interface Trust {
  state: "none" | "trusted" | "changed" | "untrusted";
  hash: string | null;
  source: SettingsSource;
}
export interface SettingsView {
  host: HostSettings;
  local?: ProjectSettings;
  effective: EffectiveSettings; // host + project (if trusted) + local; env values keep their ${secret:NAME} references
  source: SettingsSource;
  trust?: Trust; // with project
  fileText?: string; // the raw project file, for review before settings.trust
  error?: string; // unreadable or invalid project file
  fileFactory?: true; // the applied project file has [factory]: a local delete can't turn the line off
  warning?: string; // e.g. an untrusted file's invalid branchPrefix, ignored
}
export interface ToolStatus {
  path: string;
  version: string | null;
  // How it was installed, from where its path really lives (a Homebrew Cellar or Caskroom, a global node_modules);
  // absent: the vendor's installer, or unknown. tool.updates asks, and an update runs, the same way.
  via?: { by: "brew"; pkg: string; cask: boolean } | { by: "npm"; pkg: string };
}
export interface AgentAuth {
  auth: "ok" | "missing" | "unknown";
  detail: string;
  warning?: string; // e.g. ANTHROPIC_API_KEY set while logged in with a subscription
  info?: [label: string, value: string][]; // details table, from CLI output only (label: an i18n-free key, e.g. "email")
  configFile?: string; // the agent's own settings file on the host; opened in an editor, never read by hostd
}
// One plan limit window. label: "5h", "week", "week:<model>", else "<n>h" / "<n>d" / the provider's name.
export interface UsageWindow {
  label: string;
  usedPercent: number | null;
  resetsAt: number | null; // ms
  status?: "ok" | "warning" | "rejected";
}
// What an agent's account reports about plan limits and balance (agent.usage). No model call makes it.
export interface AgentUsage {
  account?: { plan?: string; email?: string; kind: "subscription" | "apiKey" | "other" };
  windows: UsageWindow[];
  credits?: { balance?: string; used?: number; limit?: number | null; currency?: string; unlimited?: boolean; source: "codex" | "claude extra usage" | "openrouter" };
  fetchedAt: number;
  live?: boolean; // the last update came from a running chat's event
  error?: string; // secrets redacted
}
export interface HostStatus {
  tools: Record<Tool, ToolStatus | null>;
  agents: Record<AgentKind, AgentAuth>;
  gh?: AgentAuth; // gh's github.com login (its own or GH_TOKEN); absent from an older hostd
}
// The machine hostd runs on, read live (cheap: no subprocess after the first call).
export interface HostSystem {
  hostname: string;
  os: string; // "Ubuntu 24.04.1 LTS", "macOS 26.1"
  kernel: string;
  arch: string;
  cpus: number;
  cpuModel: string;
  load: [number, number, number]; // 1, 5 and 15 min averages
  memTotal: number; // bytes
  memAvailable: number; // bytes the system can give without swapping (Linux MemAvailable; macOS free + inactive + speculative)
  uptimeS: number;
  ips: { iface: string; address: string }[]; // non-loopback, IPv4 first
  hostd: { version: string; pid: number; startedAt: number };
}
// Commit signing as the host's git config sets it outside any repo: commit.gpgsign, gpg.format (default openpgp),
// user.signingkey (null: git picks the key itself).
export interface GitSigning { on: boolean; format: string; key: string | null }

// JSON-RPC methods: name -> [params, result].
export interface Methods {
  "host.info": [{}, HostInfo];
  // Stops hostd (sessions resume from the DB on the next start; scripts die). Refused while
  // host.info's busy is non-zero unless force.
  "host.shutdown": [{ force?: boolean }, {}];
  // Returns the existing project when the path is already added. A leading ~ is hostd's home.
  "project.add": [{ path: string }, Project];
  "project.list": [{}, Project[]];
  // Subdirectories of path (default and leading ~: hostd's home; absolute otherwise), to pick a project.
  // Names only, never file contents; symlinks to directories count, other entries are skipped. git: the
  // dir has a .git entry; on macOS never probed through a symlink, in /Volumes or in ~'s consent-guarded
  // folders (Documents, Music…), whose first look in asks the user. Sorted git first, then by name, hidden last; at most 500 (truncated).
  "fs.list": [{ path?: string }, { path: string; home: string; git: boolean; dirs: { name: string; git: boolean }[]; truncated: boolean }];
  // Git projects whose origin is the same repo as origin (scp, ssh and https forms alike; .git and credentials ignored).
  "project.match": [{ origin: string }, Project[]];
  // `git clone url path` with the host env (credentials of this host), then project.add. path must not exist.
  "project.clone": [{ url: string; path: string }, Project];
  // Refuses while workspaces exist unless force, which removes them (and their chats) first.
  "project.remove": [{ id: string; force?: boolean }, {}];
  // Branches by last commit, newest first (at most 500 in all). remote: origin's, as last fetched; fetch runs
  // `git fetch --prune origin` first (60 s cap), and its failure is error alongside the lists.
  "project.branches": [{ project: string; fetch?: boolean }, { local: string[]; remote: string[]; error?: string }];
  "project.setTrust": [{ project: string; mode: TrustMode }, Project];
  // The display name only (default: the folder name); the path stays.
  "project.rename": [{ id: string; name: string }, Project];
  // worktree: needs a git project; branch defaults to <branchPrefix setting><name>, name to a duck species
  // free in the project (no workspace, branch here or on origin, or worktree dir has it; then <duck>-2…), which also
  // names the dir. Copies the project's `files` (gitignored only; at most 1000 files / 100 MB) into
  // the new worktree; a failed copy is a notice, the workspace stands.
  // A branch only on origin (fetched before, see project.branches) is checked out tracking origin/<branch>.
  // pr (worktree, instead of branch; name defaults to pr-<n>): an open PR's head, fetched from origin; a fork
  // PR's as branch pr/<n>. Branches that existed or came from origin or a PR are never deleted by workspace.remove.
  // existing: the branch is checked out in this other workspace already; nothing was created. A branch
  // checked out elsewhere (say, the project dir) is refused. from (worktree): that workspace's tree as it is now
  // (tracked and untracked), as session.fork's newWorkspace; the rest is ignored.
  // label: the new workspace's Workspace.label (as workspace.rename), say a ticket's title; not set on an existing one.
  "workspace.create": [
    { project: string; mode: WorkspaceMode; name?: string; branch?: string; pr?: number; from?: string; label?: string },
    Workspace & { existing?: true },
  ];
  "workspace.list": [{ project?: string }, Workspace[]];
  // Sets Workspace.label (as session.rename's title); the name and branch stay.
  "workspace.rename": [{ id: string; label: string }, Workspace];
  // Removes its chats; worktree: also the worktree, checkpoints and the branch workspace.create made (renamed or not). Archived ones too.
  // undoImport (a move's rollback): a branch workspace.import created here is deleted, one it moved goes back to its
  // old tip; known only until hostd restarts.
  // Refused while a chat works or awaits approval or a script runs, unless force; uncommitted work is saved to
  // refs/duckdock-checkpoints/removed-<id> first (kept).
  "workspace.remove": [{ id: string; undoImport?: boolean; force?: boolean }, {}];
  // Worktree only. Stops its chats' agents and its scripts, saves uncommitted work (untracked files too) to
  // refs/duckdock-checkpoints/archive-<id>, runs teardown, deletes the worktree and frees its ports. The branch
  // and chats stay: chats can be read, not sent to; scripts don't run. Refused while a chat works or awaits
  // approval or a script runs, unless force; and during a merge or rebase.
  // expectTree + expectHead (a move's last step, from its export): refused before anything changes unless the tree as
  // it is now (tracked + untracked) and HEAD are still those, and expectSeqs: no chat got events past these (or is new).
  // movedTo: kept on the row until restore.
  "workspace.archive": [
    { id: string; force?: boolean; expectTree?: string; expectHead?: string; expectSeqs?: Record<string, number>; movedTo?: { host: string; workspace: string } },
    Workspace,
  ];
  // Checks the branch out again at the same dir (chats resume there), puts the saved work back with everything
  // unstaged (what was staged too), copies `files` and runs setup, which rebuilds ignored files (node_modules...)
  // the worktree removal deleted. Refused when the branch is gone or checked out elsewhere.
  "workspace.restore": [{ id: string }, Workspace];
  // Worktree: checks out another branch, or an open PR's head (resolved as workspace.create does), in place.
  // Refused while a chat works or awaits approval or a script runs, and during a merge or rebase. Uncommitted
  // changes are refused unless force, which saves them to refs/duckdock-checkpoints/switch-<id>-<ms> and then
  // discards tracked changes (untracked files stay). Each chat gets a branch_switch event; its agent restarts
  // on the next send, whose text tells it about the switch. baseBranch becomes the PR's base (else null: the
  // default); workspace.remove deletes neither branch afterwards. existing: the target is
  // checked out in this other workspace; nothing changed.
  "workspace.switch": [{ id: string; branch?: string; pr?: number; force?: boolean }, Workspace & { existing?: true }];
  // The whole branch (incl. uncommitted + untracked) vs its own base: where HEAD left the workspace's baseBranch
  // (the nearer of its local and origin copies), computed each time; on that branch itself, HEAD: what is not committed. Or
  // instead one of: base, a branch (a PR stack's lower PR, the default branch): vs where HEAD left it, origin's copy
  // first; uncommitted: vs HEAD; commit: one commit of HEAD's history vs its parent; turn (with sessionId): one chat turn; pr: a merged PR's own
  // changes, its head vs where it left the merge commit's first parent (squash, merge or rebase alike). A branch view (default or base) also says
  // what it was taken against (at) and which files workspace.revert takes. commits: the branch's own since its base,
  // newest first, at most 50 (on the base branch itself: its last 20).
  "workspace.diff": [{ id: string; sessionId?: string; turn?: number; base?: string; commit?: string; uncommitted?: true; pr?: number }, { patch: string; stat: DiffStat[]; at?: DiffAt; commits: DiffCommit[] }];
  // One path of a branch diff back to how it is at the same base, through git restore: written, or removed when
  // the base lacks it; a rename's from goes back with it, in the same restore. Only a path git tracks, or one only
  // the base has with nothing on disk there; never untracked or ignored files, directories or submodules. at: the
  // diff's own; refused when the base, HEAD or branch moved since. Refused while the workspace is busy (a chat
  // working, a task, shell or script running) or mid merge/rebase. The tree is checkpointed first
  // (refs/duckdock-checkpoints/revert-<id>-<ms>).
  "workspace.revert": [{ id: string; path: string; from?: string; base?: string; at: DiffAt }, Record<string, never>];
  "workspace.files": [{ id: string }, { files: string[]; truncated: boolean }];
  // A review round of chat session's work (default: the workspace's latest chat not a reviewer; turn: the turn it was
  // asked from, its prompt the task): a read-only reviewer chat of the other agent family (claude for any but claude,
  // codex for claude; the project's [factory] inspector model when its agent is that one) on HEAD as it is now (its
  // verdict void if HEAD moves or the tree gets dirty before it), linked to that chat (Session.reviewOf). It
  // answers with factory_verdict; its round goes on the chat's review card and the workspace, its table to the branch's
  // PR. Refused while a round of that chat is running, the tree is dirty or there is no HEAD. The reviewer chat.
  "workspace.review": [{ id: string; session?: string; turn?: number }, Session];
  // The user dismisses an open finding of a chat's review, with a reason.
  "workspace.review_dismiss": [{ session: string; finding: string; reason: string }, Review];
  "workspace.read": [{ id: string; path: string }, FileContent];
  "workspace.status": [{ id: string }, WorkspaceStatus];
  // A git client's sync, in dir with this host's credentials, never prompting (60 s each); then the status. fetch:
  // origin, pruned. pull: git pull as the repo configures it, no editor; a conflict leaves the merge or rebase under
  // way (status op, conflicts). push: to the upstream; with none, publishes the branch to origin and sets it; never
  // forced. abort: the merge, rebase, cherry-pick or revert under way. pull and abort are refused while the workspace
  // is busy (as workspace.revert); pull also mid op, and outside a branch.
  "workspace.git": [{ id: string; op: "fetch" | "pull" | "push" | "abort" }, WorkspaceStatus];
  // The agents' own stored conversations whose cwd is the workspace's dir, newest first, less those a chat on this host
  // holds (a removed chat's comes back here): claude's and codex's; an agent that cannot be asked is left out. At most
  // 100 per agent. session.import with workspace takes one back.
  "workspace.history": [{ id: string }, { agent: AgentKind; agentSessionId: string; title: string; at: number }[]];
  // A move's first step (worktree only). Refused when archived, on a detached HEAD, while a chat works or awaits
  // approval or a script runs, and during a merge or rebase. Stops its chats' agents, saves the tree (tracked and
  // untracked, as archive does) to refs/duckdock-checkpoints/move-<id> (always a new commit on HEAD), and bundles
  // that ref into a blob: only what origin lacks, or everything with full. chats (default true): the chats with
  // their events, as a JSON MovedChat[] blob (empty array without).
  "workspace.export": [{ id: string; chats?: boolean; full?: boolean }, { bundle: BlobInfo; chats: BlobInfo; meta: MoveMeta }];
  // A move's second step: an exported workspace (its blobs written here with blob.write) as a new worktree workspace
  // of project, the saved tree put back as restore does (files and setup too), its chats copied with their events
  // (idle, no agent session: the first send carries the transcript) and a moved event each. Both blobs are checked
  // against sha256 and deleted afterwards. The branch is created at meta.headSha, or fast-forwarded to it when it
  // is an ancestor here, or adopted when equal; refused while it is checked out here. One that diverged is refused
  // with an error starting "diverged:", unless onDiverged: overwrite moves it (the old tip saved as
  // refs/duckdock/overwritten/<branch>-<ms>; refused when an archived workspace here has the branch), rename imports
  // as <branch>-moved-<n>. A bundle whose prerequisites are missing even after `git fetch origin` is refused with
  // an error starting "bundle:"; a full export goes through. meta.movedFrom naming an archived worktree workspace of
  // project here revives it (same id, dir and chats, a new port): chats that came from it get only the events past
  // their own, then moved. fromHost: the client's name for the source. Anything failing undoes the branch change.
  "workspace.import": [
    { project: string; bundle: BlobInfo; chats: BlobInfo; meta: MoveMeta; fromHost: string; onDiverged?: "overwrite" | "rename" },
    Workspace & { revived?: true },
  ];
  // permission defaults to "ask" in an unsafe project, else the agent's defaultPermission setting, else "bypass". env/model/effort
  // are the last settings layer and stay with the chat; options as session.configure checks them. plan defaults to the plan setting (PLAN_AGENTS only). Fails naming any missing secret. prompt and images: the first
  // session.send (images checked as there, before the chat is made).
  "session.create": [
    { workspace: string; agent: AgentKind; permission?: PermissionMode; prompt?: string; images?: ImageInput[]; env?: Record<string, string>; model?: string; effort?: string; fast?: boolean; options?: Record<string, string>; plan?: boolean },
    Session,
  ];
  // Changes the chat's model/effort/fast layer (null: back to the settings default), and plan mode. Persisted; a running agent
  // picks it up from its next turn. fast on a model the cached listing says has no fast mode is refused, plan on an agent without one.
  // options: merged per id (null: back to the agent's default); an id or value the cached listing lacks is refused. An
  // agent that can't switch one live restarts (resuming its session) before the next turn, after its background tasks.
  "session.configure": [{ session: string; model?: string | null; effort?: string | null; fast?: boolean | null; options?: Record<string, string | null>; plan?: boolean | null }, Session];
  // title: whitespace collapsed, 1-100 characters. A chat still titled with its workspace's name (made without a
  // prompt) takes its first message's first line (60 characters, redacted) instead when that is sent; a message of
  // more than 5 words then gets a 3-5 word summary from the host's claude (Haiku), unless a rename came first.
  // The same answer names the branch: in a duck-named worktree, the chat that labels it renames its placeholder
  // branch <branchPrefix><duck> to <branchPrefix><english-slug> (then -2…), only while that branch is still checked
  // out there, created by workspace.create and has no upstream or origin copy (a workspace.switch, or a user's or
  // agent's checkout or rename, wins). Name and dir stay; a workspace event carries the new branch.
  "session.rename": [{ session: string; title: string }, Session];
  // A new chat in the source's workspace (created as session.create would, with its checks and defaults)
  // whose first message is the source's condensed transcript (secrets redacted), the workspace's git
  // status and diff stat, then prompt (default "Continue from here."). The source gets a handoff event
  // and stays as is; refused while it is working or awaiting approval.
  "session.handoff": [
    { session: string; agent: AgentKind; permission?: PermissionMode; prompt?: string; model?: string; effort?: string; fast?: boolean; plan?: boolean },
    Session,
  ];
  // Resets the chat to its event seq (below lastSeq, not rewound away): the agent stops and its session and context
  // are dropped, and a rewound event marks what came after seq as rewound away; the next send carries the condensed
  // transcript up to seq (as a moved chat's). Files are never reverted. Refused while working, awaiting approval or released.
  "session.rewind": [{ session: string; seq: number }, Session];
  // A new chat with the source's agent, permission and model/effort/fast (created as session.create would, with its
  // checks) holding the source's events up to seq (one not rewound away; seq and ts kept), then a forked event; no
  // agent session: its first send carries the condensed transcript. The source gets a handoff event; the fork's
  // handoffFrom is the source.
  // newWorkspace: in a new worktree workspace of the source's project (named, set up and given `files` as
  // workspace.create does) at the source's HEAD with its uncommitted and untracked work put back unstaged, based
  // where the source's branch is; anything failing removes it. Refused while the source is working or awaiting approval.
  "session.fork": [{ session: string; seq: number; newWorkspace?: boolean }, Session];
  // Lands in the folder workspace of the session's cwd, adding project/workspace as needed; workspace: in that one.
  "session.import": [{ agent: AgentKind; agentSessionId: string; permission?: PermissionMode; workspace?: string }, Session];
  "session.list": [{}, Session[]];
  // images: at most MAX_IMAGES, each at most MAX_IMAGE_BYTES decoded, its bytes matching mime; text may be empty
  // then. Stored on the host (<home>/images/<session>/) until the chat is removed; not with a slash command.
  // The shell runs (session.shell) that ended since the last send go first in the text the agent gets, once (the
  // last 16 KB of each); the stored user event has the text alone. Held in memory: a hostd restart drops them.
  "session.send": [{ session: string; text: string; images?: ImageInput[] }, {}];
  // A user event's image (ImageRef.id), read on the host.
  "session.image": [{ session: string; id: string }, { mime: ImageMime; data: string }];
  // Runs command as `<shell setting or $SHELL> -lc <command>` in the workspace dir with the host/project/local env
  // less every entry that uses a secret (the client reads the output: `!env` must not hand one over; the agent's
  // secrets are still redacted from it), stdin /dev/null, at most 10 min, in its own process group (killed by the
  // next hostd start if this one dies first). Reported as shell/shell_end events (output notifications between); doesn't change the chat's status. Refused for a released chat and
  // an archived workspace or a missing dir.
  "session.shell": [{ session: string; command: string }, { id: string }];
  // Also stops the chat's running shells (SIGTERM to their groups, SIGKILL after 5 s).
  "session.interrupt": [{ session: string }, {}];
  // message: the user's words with the answer, to the agent with it (claude) and appended to the chat as a user event.
  "session.approve": [{ session: string; id: string; decision: ApprovalDecision; message?: string }, {}];
  // Answers a pending question event: one array per question (labels among its options, or typed text when custom;
  // one at most unless multi); null declines. Refused when not pending or not fitting the questions.
  "session.answer": [{ session: string; id: string; answers: string[][] | null }, {}];
  // A pending message event of the chat resolved by its user: deliver sends its text, framed as relayed and untrusted,
  // as session.send would (after a working chat's turn); else it is discarded. Refused once resolved. id absent: the
  // chat's oldest one waiting (a client may hold only its newest events).
  "session.deliver": [{ session: string; id?: string; deliver: boolean }, {}];
  // Has the agent summarize the conversation so far to free context (a model call), run as a turn whose user
  // text is "/compact". Refused while working, awaiting approval or released, before the agent reported any
  // context, and for an agent that cannot compact.
  "session.compact": [{ session: string }, {}];
  // The agent's own slash commands (starts its adapter; none for a released chat or an agent without them).
  // Sent as "/name args" through session.send. duckdock's own (/compact) are the client's.
  "session.commands": [{ session: string }, { commands: SlashCommand[] }];
  // Returns the newest events with seq > since, then the caller is subscribed to live ones: at most `limit`, and only
  // as many as fit a reply (a quarter of hostd's output cap; at least one, an event over it with its long strings cut,
  // as live ones are). Seqs are contiguous, so a first seq above since+1 means older ones exist. before: only
  // seq < before, for loading older pages; the caller is not (re)subscribed then.
  "session.events": [{ session: string; since: number; limit?: number; before?: number }, SessionEvent[]];
  // The heavy fields of event seq (what an event too large to send leaves out, see `omitted`), in full and redacted,
  // as text in a file on the host (its tmp, wiped at hostd start) for a pager there: the bytes never leave the host.
  "session.dump": [{ session: string; seq: number }, { path: string }];
  // The last 16 KB of a Session.tasks entry's output, read on the host from the file the agent reported for that
  // task (never a path from the caller); empty until it reported one. Secrets redacted.
  "session.taskOutput": [{ session: string; task: string }, { text: string; truncated: boolean }];
  // Stops one running background task; its end arrives as a Session.tasks update.
  "session.stopTask": [{ session: string; task: string }, {}];
  // Hand the agent session to a native TUI and back.
  "session.release": [{ session: string }, { agentSessionId: string | null; dir: string; exe?: string }]; // exe: the agent's executable on the host (its settings path, else PATH)
  "session.reclaim": [{ session: string }, {}];
  // Removes the chat only; its workspace stays.
  "session.remove": [{ session: string }, {}];
  // Remote Control: on mirrors the chat to a claude.ai code session made with the host's claude.ai login (hostd reads
  // it; it never leaves the host), both ways: the chat's events out (redacted, as session.events gives them, its
  // history first), and what is done there in as a client's would be: messages with their images, approval answers
  // (always where offered), interrupts, a model, a title (never a permission mode). Off closes it. Kept across hostd
  // restarts; an archived workspace turns it off. A failure (no login, refused) is an error event in the chat, and
  // Remote goes off. A released chat's mirror carries no new turns until it is reclaimed.
  "session.remote": [{ session: string; on: boolean }, Session];
  // Login state is checked with the agent CLIs; credential files are never read.
  // gh's auth (a GitHub API call) is cached 60 s; refresh skips the cache (after a gh login) and re-reads the login
  // shell's PATH (after an install), so a tool just installed is found without restarting hostd.
  "host.status": [{ refresh?: boolean }, HostStatus];
  // The newer versions of the host's tools, asked the way each was installed (ToolStatus.via): `brew outdated`, the
  // npm registry, GitHub's latest release; latest holds only tools with a newer version than installed. Cached 6 h;
  // refresh skips the cache (after an update). A failure returns error (short, no secrets) beside what was found.
  "tool.updates": [{ refresh?: boolean }, { latest: Partial<Record<Tool, string>>; fetchedAt: number; error?: string }];
  "host.system": [{}, HostSystem];
  "git.signing": [{}, GitSigning];
  // What the agent CLI offers, asked with the env an agent of that project would start with (no model
  // call). A project whose file is not trusted is listed from the duckdock home with user-level agent
  // config only, so opening a picker runs none of its hooks, plugins or MCP servers. Cached 10 min per agent, binary, cwd and env; refresh skips the cache. A failure returns
  // error (secrets redacted) and no models.
  "agent.models": [{ agent: AgentKind; project?: string; refresh?: boolean }, { models: ModelInfo[]; options?: AgentOption[]; error?: string; fetchedAt: number }];
  // The slash commands a new chat of the agent would offer (the new-chat window's, before there is a session to ask
  // with session.commands): asked, cached and failing as agent.models, from the same env and dir. codex has none.
  "agent.commands": [{ agent: AgentKind; project?: string; refresh?: boolean }, { commands: SlashCommand[]; error?: string; fetchedAt: number }];
  // Plan limits and balance of the host's agent account, asked with the host's env from the duckdock home (no
  // model call). Cached 60 s per agent (refresh skips it); running chats' rate-limit events update the cache
  // and go out as usage notifications. A failure returns error (secrets redacted) and no windows.
  "agent.usage": [{ agent: AgentKind; refresh?: boolean }, AgentUsage];
  "usage.report": [{ from: number; to: number; by: "day" | "week"; tz: string }, UsageReport];
  // Recorded cost (unpriced as 0) and turns per workspace branch, most costly first; rows without a branch left out.
  // estimated: some turn priced from the table; unpriced: some turn had no price (as UsageRow's).
  "usage.byBranch": [{ from?: number; to?: number }, { branch: string; costUsd: number; turns: number; estimated: boolean; unpriced: boolean }[]];
  // The project's open PRs (at most 100) and its 20 latest merged ones, from `gh` on the host (its own login, or
  // GH_TOKEN in the host env). Cached 60 s per project; refresh skips the cache. A failure (gh missing, not logged
  // in, not a GitHub repo) returns error and no prs.
  "pr.list": [{ project: string; refresh?: boolean }, { prs: PullRequest[]; error?: string; fetchedAt: number }];
  // One PR's body and its CI checks, from `gh pr view`. Cached as pr.list; a failure returns error.
  "pr.view": [{ project: string; number: number; refresh?: boolean }, { body: string; checks: PrCheck[]; error?: string; fetchedAt: number }];
  // `gh pr ready`: a draft PR marked ready for review. Drops the project's cached listing and view.
  "pr.ready": [{ project: string; number: number }, Record<string, never>];
  // `gh pr merge --squash`: an open PR squash-merged (its branch kept). Drops the caches as pr.ready.
  "pr.merge": [{ project: string; number: number }, Record<string, never>];
  // A failed GitHub Actions check's log tail: the last lines of `gh run view --log-failed`, by its check url
  // (…/actions/runs/<run>[/job/<job>]). Any other url, or no failed log, throws.
  "pr.checkLog": [{ project: string; url: string }, { tail: string }];
  "settings.get": [{ project?: string }, SettingsView];
  // JSON merge patch: null deletes a key. Returns the new host settings.
  "settings.setHost": [{ patch: unknown }, HostSettings];
  "settings.setLocal": [{ project: string; patch: unknown }, ProjectSettings];
  // hash: Trust.hash as shown by settings.get; refused if the file changed since.
  "settings.trust": [{ project: string; hash: string }, Trust];
  "settings.untrust": [{ project: string }, Trust];
  // Write-only: values never leave hostd.
  "secret.set": [{ name: string; value: string }, {}];
  "secret.delete": [{ name: string }, {}];
  "secret.list": [{}, { name: string; updatedAt: number }[]];
  // Agent ticket access, relayed (tracker.ask) to a client that holds the tracker tokens. on: this connection answers
  // tracker.ask from now on (off, or its close: no longer).
  "tracker.offer": [{ on: boolean }, {}];
  // Replaces the synced trackers (null: none).
  "tracker.sync": [{ trackers: SyncedTrackers | null }, {}];
  // A tracker.ask's answer, from the connection it went to: result, or error (a message, no token in it).
  "tracker.answer": [{ id: string; result?: unknown; error?: string }, {}];
  // The MCP server's call. token: its chat's (DUCKDOCK_MCP_TOKEN, valid while that chat's agent runs). Served with
  // the host's synced trackers when set, else asked of the last connection that offered (an error when none did,
  // or no answer in 30 s). comment and move are refused in a project whose file is not trusted. A line chat's write
  // (FactoryWrite): its result when a [[factory.writes]] rule applied it, else { proposed: the batch's key, why }.
  "tracker.call": [{ token: string; op: TrackerOp; args?: TrackerArgs }, unknown];
  // The MCP server's chat tools, token as tracker.call's. peers: this host's other chats outside archived workspaces.
  // message: a message event in chat `session` (such a one, not the caller's), pending until its user resolves it
  // (session.deliver); refused past MAX_MESSAGE characters or MAX_PENDING pending there.
  "session.peers": [{ token: string }, Peer[]];
  "session.message": [{ token: string; session: string; text: string }, { id: string; toTitle: string }];
  // The dispatcher's tools (session_start, session_read, factory_enqueue), token as session.peers', refused to a line's
  // chat. start: a chat of agent on ticket (a key of the caller's project's tracker) as Start work makes it: in the
  // workspace whose branch names the ticket (a worktree first; never one of a line chat or an item still on the line),
  // else a new worktree on the ticket's branch or slug, with the caller's permission; at most MAX_STARTS live per caller.
  // Nothing is sent: prompt (naming the key, never the ticket's text, untrusted) waits in the new chat as a
  // session.message from the caller, for its user to deliver (framed as the user's task, written by that chat).
  // prompt: as session.message's text. queued false: the chat was made but its prompt could not be put there.
  // read: a chat of the caller's project: its status, its last assistant text, the workspace's diffstat vs its base
  // (null: none could be taken), turns and dollars.
  "session.start": [{ token: string; ticket: string; agent: AgentKind; prompt: string }, Session & { queued: boolean }];
  "session.read": [{ token: string; session: string }, { id: string; title: string; status: SessionStatus; result: string | null; stat: DiffStat[] | null; turns: number; costUsd: number }];
  // The MCP server's review_request and review_read, token as session.peers': review is workspace.review of the
  // caller's own chat, its task the caller's current turn (the review button's, refused as it is); review_read
  // that chat's review (null: none yet).
  "session.review": [{ token: string }, { reviewer: string; round: number }];
  "session.review_read": [{ token: string }, Review | null];
  // The factory line (FactoryItem). Enqueuing is the human's act of trust in a ticket (its text the user read): no agent tool reaches these (factory.verdict below is the inspector's, factory.propose the builder's and factory.submit a dispatcher's: to the gate). enqueue: refused without the project's factory settings, outside git, and
  // while the key has an item still on the line (not merged, closed or dropped). list: the items, and the newest 500 log rows. halt: on, nothing
  // starts and no PR is made: no act is begun once it holds; one already under way (a turn, a message being
  // delivered, a push, a gh call) finishes. resolve: a waiting-human item to queued (it is judged
  // again, in the same chat, with fresh limits), dropped, or pr (a code item only, its branch with commits ahead and a
  // clean tree, the line not halted: its HEAD pushed and a draft PR opened as the line does, over the inspector's
  // verdict; else an error naming why); a pr item to dropped. stop: a working, claimed or
  // inspecting item to waiting-human, its chats interrupted. escape: the key's newest run still in its held window to
  // escaped (the human saw it reverted or broken; it may be one the key was enqueued again over), reason required. metrics: by project, days default 7, from the line's own tables.
  // The ticket says what and when it is done, the line how and by whom: hostd reads key's ticket through the repo's
  // mapped tracker (none, or unreadable: refused): its text the prompt, its kind the description's "Kind: <name>" line (a
  // kind of the project's, else refused), its criteria the list under the description's "Acceptance criteria" heading,
  // its blockers its blocked-by links (read again at each check; no cycle through the line's items). Each run's first
  // start reads it again (protocol.ts FactoryItem.prompt); unreadable then, the item stays queued with the reason. An
  // epic's key (a ticket with children) puts each open child on instead, each as its own enqueue; skipped: the children
  // refused, with why. Each item keeps its ticket's parent (FactoryItem.parent). Every source's item is proposed first:
// the human's enqueue is the human's go on it at once (a key proposed or deferred already, from another source: the
// human's go on that item, its ticket read and checked again). A fact failed: the item proposed with reason "not ready:
// <fact>: <what to fix>" (its ticket's status comment too), checked again when the ticket changes, queued once ready. acceptor: only "human" (an item's trust is only lowered). agent, model: the human's builder for
  // the run, over the kind's and the router's (model alone: the project's agent). Never read from the ticket.
  "factory.enqueue": [{ project: string; key: string; acceptor?: "human"; agent?: AgentKind; model?: string }, { items: FactoryItem[]; skipped: { key: string; reason: string }[] }];
  // The readiness card for a key (FactoryReady): its facts as enqueue checks them, read from the mapped tracker now
  // (none, or unreadable: E1 red; no trusted [factory] or no git repo: E8 red; neither refuses the card). An epic (a ticket with children): a row for each open child, the epic itself none.
  "factory.ready": [{ project: string; key: string }, FactoryReady];
  "factory.list": [{ project?: string }, { items: FactoryItem[]; log: FactoryLog[]; halted: string[]; paused: string[]; decisions: FactoryDecision[]; configured: Record<string, FactorySettings>; admission: Record<string, FactoryAdmission>; lessons: FactoryLesson[]; signoff?: Record<string, string> }]; // signoff: by project, the release candidate's sha waiting for the human's factory.release_signoff (R5); configured: by project, its settings with the defaults; lessons: those proposed (the human's to approve); paused: projects whose autopass is paused (factory.resume); decisions: those pending (the human's) or under way; admission: by project with a watch model
  "factory.halt": [{ project: string; on: boolean }, {}];
  // The review rounds on the PR of the item's current run (FactoryReview), from GitHub (cached a minute); none: no PR.
  "factory.reviews": [{ project: string; key: string }, FactoryReview[]];
  "factory.resolve": [{ project: string; key: string; to: "queued" | "dropped" | "pr" }, FactoryItem];
  "factory.stop": [{ project: string; key: string }, FactoryItem];
  "factory.escape": [{ project: string; key: string; reason: string }, FactoryItem];
  // [factory.release]'s human facts: signoff, the human's sign-off on the release candidate (its sha, 7 to 40 hex: one
  // that is not the candidate signs nothing); settle, the key's newest escaped run settled (it no longer blocks a release).
  "factory.release_signoff": [{ project: string; sha: string }, {}];
  "factory.settle": [{ project: string; key: string }, FactoryItem];
  "factory.metrics": [{ project?: string; days?: number }, FactoryMetrics[]];
  "factory.route": [{ project?: string }, FactoryRoute[]]; // by project, as metrics; the human's
  // The gate's verdict on a proposed (or deferred) item: go queues it (an agent's FP-<n> gets a ticket in the repo's
  // mapped tracker first, and its key; none or a failure: it goes as FP-<n>), clarify leaves it proposed with the
  // note (required), defer to deferred, kill to dropped. research: a new research item FP-<n> (spawnedFrom: this one;
  // its prompt asks to look into this one's text first) queued at once, this one deferred (reason "after FP-<n>").
  // A clarify whose note starts with J1–J5 or a question's name (one_task, clear, fits, injected, duplicate) is the
  // human's no to that question (FactoryWatchEval.question). kind: an FP-<n>'s kind from now on (not with research or kill). blockedBy: an FP-<n>'s, with go only: each on the
  // line or a ticket of the mapped tracker, no cycle. A ticket's kind and blockers are its own: refused. The human's;
  // never an agent's. rows: a write batch's checked rows (indexes of writes; default every one), with go only, written
  // in order; a checked row whose ticket changed in the tracker since its proposal refuses the go (marked changed).
  "factory.gate": [{ project: string; key: string; verdict: "go" | "clarify" | "defer" | "kill" | "research"; note?: string; kind?: FactoryKind; blockedBy?: string[]; rows?: number[] }, FactoryItem];
  // The acceptor's verdict on a delivered document: accept → accepted (its ticket, with the tracker on, gets the
  // document as a comment and goes to done); reject → back to working in the same chat with the note, an attempt (past
  // retries: waiting-human). Refused while the line is halted. seen: an accepted item's report (FactoryItem.report)
  // seen. Under [factory.merge], accept on a pr item: the human's accept on its sha (FactoryMerge M5, M6), nothing moves.
  // The human's; never an agent's: a role's is factory.accept_verdict.
  "factory.accept": [{ project: string; key: string; verdict: "accept" | "reject" | "seen"; note?: string }, FactoryItem];
  // The MCP server's factory_verdict, token as tracker.call's: accepted only from the inspector chat of an item in
  // inspecting, or a reviewer chat (workspace.review) with its round running, once per round, naming each of its
  // criteria once, with evidence on a pass; else an error (retry). findings: a reviewer's, each file:line in the repo.
  "factory.verdict": [{ token: string; criteria: { id: string; pass: boolean; evidence: string }[]; notes?: string; findings?: { file: string; line: number; text: string }[] }, {}];
  // The MCP server's factory_propose, token as tracker.call's: only the builder chat of an item in a live state
  // (working, claimed, inspecting, pr, waiting-human), at most 3 a run; a new item FP-<n> in proposed (or queued by an
  // auto rule), its text untrusted. key: the new item's. kind: a suggestion, the human's to change at the gate; default code.
  "factory.propose": [{ token: string; title: string; prompt: string; kind?: FactoryKind }, { key: string }];
  // The MCP server's factory_enqueue, token as tracker.call's: any chat but a line's. The ticket key of the caller's
  // project's mapped tracker, read as enqueue reads it, in proposed (source chat: the human's go or an auto rule), never
  // queued by this call. Refused for a key the line has had. A fact failed: proposed all the same, reason
  // "not ready: <fact>: <what to fix>" (its ticket's status comment too), checked again when the ticket changes.
  "factory.submit": [{ token: string; key: string }, { key: string; state: FactoryState; reason: string | null }];
  // The MCP server's factory_result, token as tracker.call's: only the builder chat of a working item of a document
  // kind; text: markdown, 1 to MAX_FACTORY_RESULT characters, untrusted, stored redacted (as the chat's events). Each
  // replaces the stint's document: that one is judged, shown and, accepted, sent to the ticket.
  "factory.result": [{ token: string; text: string }, {}];
  // The MCP server's factory_ask, token as tracker.call's: only a working item's builder chat, one open at a time, at
  // most MAX_ASKS an attempt, question 1 to MAX_ASK characters. to: a role of [roles], else (or "human") the human.
  // options: up to MAX_ASK_OPTIONS, label 1 to 80 characters, description up to 300.
  // The answer comes as the builder's next message, once its turn is over.
  "factory.ask": [{ token: string; to: string; question: string; options?: AskOption[] }, {}];
  // The MCP server's factory_answer, token as tracker.call's: only the asked role's chat of that item, while its
  // question is open; text untrusted, stored redacted, sent to the builder framed as the role's.
  "factory.role_answer": [{ token: string; text: string }, {}];
  // The human's answer to an item's question asked of the human (FactoryItem.asking). Never an agent's.
  "factory.answer": [{ project: string; key: string; text: string }, FactoryItem];
  // The MCP server's factory_dispute, token as tracker.call's: only a working item's builder chat, of a criterion the
  // latest verdict of its run failed, not one of its kind's two fixed ones, one open at a time, at most 2 a run; why
  // 1 to MAX_ASK characters, untrusted, stored redacted (FactoryItem.dispute).
  "factory.dispute_open": [{ token: string; criterion: string; why: string }, {}];
  // The human's verdict on an open dispute: keep (the builder told, with the note) or drop (the criterion is out of
  // this run's inspections from the next round on). Never an agent's.
  "factory.dispute": [{ project: string; key: string; verdict: "keep" | "drop"; note?: string }, FactoryItem];
  // The MCP server's factory_accept_verdict, token as tracker.call's: only the acceptor role's chat of a delivered item
  // (accept: as factory.accept's accept or reject, by role:<name>); revert: the item it accepted, in its held window,
  // to escaped. note: untrusted, stored redacted.
  "factory.accept_verdict": [{ token: string; accept?: boolean; note?: string; revert?: boolean }, {}];
  // The MCP server's factory_decide, token as tracker.call's: only the project's product chat, on a matter put to it
  // (subject: its item's key) and not decided yet; verdict one of DECIDE_VERDICTS for it, reason 1 to MAX_ASK
  // characters, text (a question's answer) 1 to MAX_FACTORY_RESULT; all untrusted, stored redacted. It takes effect
  // past the watch, else waits for the human (FactoryDecision.outcome).
  "factory.decide": [{ token: string; subject: string; verdict: string; reason: string; text?: string }, {}];
  // The human on a pending decision: ok puts it in effect as the human's own verdict (confirmed); not ok leaves the
  // matter to the human (rejected). Never an agent's.
  "factory.confirm": [{ project: string; decision: number; ok: boolean }, FactoryDecision];
  // The journal, newest first: query matches key, verdict, reason, matter (case-insensitive); limit default 200.
  "factory.decisions": [{ project?: string; query?: string; limit?: number }, FactoryDecision[]];
  // The human resumes a project's autopass paused after watch.blocks blocked decisions in a row.
  "factory.resume": [{ project: string }, {}];
  // The MCP server's factory_revise, token as tracker.call's: only a project's product chat, on a decision of the
  // product's in effect in that project's journal, still the latest on its matter: a gate's kill or defer to go (its
  // proposal back on the line), its go to kill before the task started; a dispute's keep to drop or back, before the
  // next inspection round began. why: 1 to MAX_ASK characters, untrusted, stored redacted. Journaled with revises; how
  // heavy it is (FactorySettings.product.revise) says whether the watch or the human decides.
  "factory.revise": [{ token: string; decision: number; verdict: string; why: string }, {}];
  // The human runs the project's watch over the recorded set (FactoryWatchEval), its dollars the project's watch spend.
  // Never an agent's.
  "factory.watch_eval": [{ project: string }, FactoryWatchEval];
  // The human runs the project's decide model over each question's recorded set (FactoryWatchEval.question).
  "factory.decide_eval": [{ project: string }, FactoryWatchEval[]];
  // The project's lessons (FactoryLesson), newest first. lesson: the human's verdict on one: approve a proposed one
  // (text: the human's edit of it), reject it, or retire an active one. Never an agent's.
  "factory.lessons": [{ project: string }, FactoryLesson[]];
  "factory.lesson": [{ project: string; id: number; verdict: "approve" | "reject" | "retire"; text?: string }, FactoryLesson];
  // A view (ViewSettings) of a workspace (its dir, stage manual) or of a factory item (project and key: at the gate its
  // gate worktree, else its workspace). run builds it again, answered once built (a failure: state failed, log its
  // tail); a build under way is joined. open answers once its serve listens: built first unless its last build is
  // ready; a serve still running is reused. port: a workspace's last (Workspace.port + 9), else one the OS gives.
  "view.run": [{ workspace?: string; project?: string; key?: string; name: string }, ViewState];
  "view.open": [{ workspace?: string; project?: string; key?: string; name: string }, { port: number }];
  // Project scripts (settings scripts, read from the gated layers when they start; an untrusted or
  // unsafe project file runs nothing). Each runs as `<shell setting or $SHELL> -lc <command>` in its own
  // process group with env: hostd's + host/project/local env (secrets resolved, redacted from output) +
  // DUCKDOCK_WORKSPACE_NAME/_PATH, DUCKDOCK_ROOT_PATH, DUCKDOCK_BRANCH, DUCKDOCK_PORT.
  // Trust covers the command text only: approving a command that runs repo files (`./setup.sh`,
  // `npm run dev`) trusts every branch's version of those files.
  // setup runs after workspace.create (worktrees only), teardown before workspace.remove (60s cap); both
  // run unasked, so without secrets: env entries using one are left out.
  // Groups still running when hostd dies are killed on its next start; a process that leaves its group
  // (setsid, a daemon) escapes that and script.stop alike.
  // script.run: name defaults to the default (or only) run script; restarts it if running. runMode
  // "nonconcurrent" first stops the same-named script in the project's other workspaces. name "setup"
  // (re)runs the setup script, in a folder workspace too, still without secrets.
  "script.run": [{ workspace: string; name?: string }, ScriptState];
  "script.stop": [{ workspace: string; name: string }, {}]; // SIGTERM to the group, SIGKILL after 5s
  "script.list": [{ workspace: string }, { run: ScriptState[] }];
  // The last 1 MB of output (stdout + stderr) of setup (default), teardown or a run script; kept in memory.
  "script.log": [{ workspace: string; name?: string }, { text: string; truncated: boolean }];
  // Byte transfer through hostd-owned temp files (<home>/tmp/blob-<token>, wiped when hostd starts), for moves.
  // read: at most 1 MiB (base64) from offset; the blob is deleted once a read reaches eof. write: appends at
  // offset, which must equal the blob's size; no token starts a new blob. At most MAX_MOVE_BYTES per blob. path: its
  // file on the host (the TUI's ticket edit opens $VISUAL on it there, then reads it back).
  "blob.read": [{ token: string; offset: number }, { data: string; eof: boolean }];
  "blob.write": [{ token?: string; offset: number; data: string }, { token: string; path: string }];
}
// A move's bundle (and its chats) cap: the client checks it before relaying, hostd in blob.write.
export const MAX_MOVE_BYTES = 200 << 20;
export type Method = keyof Methods;
// All a client hostd started itself (an agent, its shell, a script; hostd/peer.ts) may call: its chat's MCP token
// methods. Anything else speaks for the user (send, approve, deliver, enqueue, trust...), so an agent in bypass can
// neither approve its own work nor talk to another chat as the user: what these let an agent put in another chat or on
// the line (session.message, session.start's first message, factory.propose, factory.submit) waits for the user's
// deliver or go (or the owner's auto rule).
export const AGENT_METHODS: readonly Method[] = ["session.peers", "session.message", "session.start", "session.read", "factory.submit", "tracker.call", "factory.verdict", "factory.propose", "factory.result", "factory.ask", "factory.role_answer", "factory.dispute_open", "factory.accept_verdict", "factory.decide", "factory.revise"];
// All a paired device (`duckdock serve --remote`, a phone over the tailnet) may call; serve refuses the rest before
// hostd sees it. Also refused there: workspace.git other than fetch/pull/push, session.create with env, options or any
// key but the app's plain ones, and with permission "bypass" where the project's default is "ask" (a phone never
// raises an agent's rights; session.configure is out), and settings.setHost with anything but accounts' names. No
// tracker.*: tracker.sync can repoint a stored token.
export const REMOTE_METHODS: readonly Method[] = [
  "host.info", "host.status", "project.list", "project.branches", "workspace.list", "workspace.status", "workspace.diff",
  "workspace.files", "workspace.read", "workspace.history", "session.list", "session.events", "session.commands",
  "agent.models", "agent.commands", "agent.usage", "usage.report", "pr.list", "pr.view", "factory.list", "factory.ready", "factory.metrics",
  "factory.route", "factory.decisions", "factory.lessons", "factory.reviews", "script.list", "script.log", "settings.get",
  "session.taskOutput", "usage.byBranch", "pr.checkLog", "session.create", "session.send", "session.image", "session.interrupt", "session.approve", "session.answer",
  "session.deliver", "session.rename", "session.compact", "session.stopTask", "settings.setHost",
  "workspace.create", "workspace.rename", "workspace.archive", "workspace.restore", "workspace.git", "pr.ready", "pr.merge",
  "factory.enqueue", "factory.gate", "factory.accept", "factory.answer", "factory.dispute", "factory.confirm", "factory.resolve",
  "factory.halt", "factory.stop", "factory.resume", "factory.escape", "factory.lesson", "factory.release_signoff", "factory.settle",
];
export type Params<M extends Method> = Methods[M][0];
export type Result<M extends Method> = Methods[M][1];

// Server -> client notifications. A client more than 16 MB behind in reading is disconnected; it
// reconnects and resyncs.
export interface Notifications {
  event: SessionEvent;
  session: Session; // any change to a session row (status, title, agentSessionId)
  removed: { session: string };
  project: Project; // added, or its trustMode / trustColor changed
  projectRemoved: { project: string };
  workspace: Workspace; // created, or its setup state changed
  workspaceRemoved: { workspace: string };
  // Workspace setup state changes arrive as workspace notifications.
  script: { workspace: string; name: string; chunk: string }; // output, redacted, whole lines where possible, batched ~50ms
  // A running session.shell's or tool call's (by id) output so far, to the session's subscribers: its tail (OUTPUT_LINES,
  // OUTPUT_TAIL; a line redrawn by \r as it shows last), redacted, whole lines where possible, at most every ~250 ms.
  // Not logged: the shell_end / tool_result is the record, and clients drop the tail with it.
  output: { session: string; id: string; tail: string };
  // A tool call the agent is still writing (opencode streams its input; others send calls whole), to the session's
  // subscribers. Not logged: its tool_call follows; clients drop it then or at the turn's end.
  pending: { session: string; id: string; name: string };
  scriptExit: { workspace: string; name: string; code: number | null; startedAt?: number; endedAt?: number }; // hostd's clock
  usage: { agent: AgentKind; usage: AgentUsage }; // the cached agent.usage after a live update
  notice: { workspace: string; text: string }; // what hostd did not do on its own, and why (autoArchiveOnMerge)
  // To one connection that called tracker.offer: run op with the client's trackers, answer with tracker.answer.
  // trusted: the chat's project file is trusted (writes are refused otherwise).
  "tracker.ask": { id: string; op: TrackerOp; args: TrackerArgs; trusted: boolean };
}

export type RpcRequest = { id: number; method: string; params: unknown };
export type RpcResponse = { id: number; result?: unknown; error?: { code: number; message: string } };
export type RpcNotification = { method: string; params: unknown };
export type RpcMessage = RpcRequest | RpcResponse | RpcNotification;

// What adapters emit. hostd owns turn numbering, checkpoints and status, so an adapter only
// reports that the agent finished its turn.
export type AdapterEvent =
  | Extract<AgentEvent, { type: "assistant_text" | "thinking" | "tool_call" | "tool_result" | "progress" | "approval_request" | "question" | "error" | "cleared" | "todos" }>
  | { type: "turn_complete"; costUsd?: number; model?: string; usage?: TurnUsage[] }
  // A running tool call's output as it comes, raw (codex's commandExecution); hostd sends it on as Notifications.output.
  | { type: "output"; id: string; chunk: string }
  // A tool call whose input is still coming; hostd sends it on as Notifications.pending.
  | { type: "pending"; id: string; name: string }
  // A turn began that hostd may not have prompted (a queued send, a task notification); hostd opens one if none is.
  | { type: "turn_started" }
  // Plan limit windows (merged by label) and credits as the agent reported them mid-chat.
  | { type: "usage"; windows: UsageWindow[]; credits?: AgentUsage["credits"] }
  // The context window's fill after the agent's last model response; hostd keeps the latest as Session.context.
  | ({ type: "context" } & ContextUsage)
  // A background task started or changed. outputFile: where the agent says it writes the output; hostd keeps it.
  | { type: "task"; task: BgTask; outputFile?: string }
  // How many background tasks of any kind the agent process runs now (claude's background_tasks_changed), task
  // events or not: hostd keeps such an agent loaded.
  | { type: "background"; live: number }
  // The agent left or entered plan mode on its own (claude, once its plan is approved); hostd keeps it as Session.plan.
  | { type: "plan"; on: boolean }
  // The agent's own name for its session, as it makes or changes one; hostd retitles the chat unless renamed there.
  | { type: "title"; title: string }
  // The agent process is gone; hostd drops the adapter and resumes a fresh one on next send.
  // `error` events, by contrast, are logged and the session keeps going.
  // resume: it exited before taking the resumed session back (the id is gone, say); hostd then forgets that id.
  | { type: "exit"; message: string; resume?: true };

// Agent adapter. One instance per running agent session.
export interface SlashCommand { name: string; description: string; argumentHint?: string }
export interface AdapterStart {
  cwd: string;
  permission: PermissionMode;
  env?: Record<string, string>; // merged and secret-resolved; added on top of hostd's own env
  binary?: string;
  model?: string;
  effort?: string;
  fast?: boolean;
  options?: Record<string, string>;
  plan?: boolean;
  disallowedTools?: string[]; // tools the agent never gets (claude): a factory role chat's writes
  readOnly?: boolean; // a reviewer chat's: codex in a read-only sandbox; both with duckdock's MCP server alone
  instructions?: string; // project prompt
  trusted?: boolean; // the project file is trusted: the agent may load the project's own settings and hooks
  costUsd?: number; // the chat's stored cost, for an agent whose cost total resumes from its transcript
  // duckdock's own MCP server (`duckdock mcp`, stdio), named "duckdock", added beside the user's: present when hostd
  // can serve its calls. env: on top of what the agent gives a stdio server.
  mcp?: { command: string; args: string[]; env: Record<string, string> };
  // A long-lived child the adapter spawned in its own process group; hostd kills the group on its next start if it
  // outlives a crash. Returns what to call once the child is gone.
  spawned?: (pid: number) => () => void;

  resume?: string; // agent session id; a start that fails because it cannot be resumed throws an error with resume: true
  emit: (e: AdapterEvent) => void;
  // Awaited before each tool runs; hostd takes the turn's start checkpoint on the first call.
  beforeTool: () => Promise<void>;
}
// A sent image as an adapter gets it: path is hostd's stored copy (codex reads it from there).
export interface AdapterImage { mime: ImageMime; data: string; path: string }
export interface Adapter {
  readonly agentSessionId: string | null;
  send(text: string, images?: AdapterImage[]): void;
  interrupt(): Promise<void>;
  approve(id: string, decision: ApprovalDecision, message?: string): void;
  // Answers a question event it emitted (null: declined); absent on adapters that never ask.
  answer?(id: string, answers: string[][] | null): void;
  // The resolved model/effort/fast/options for the next turns (undefined: the agent's own default; fast, plan: off).
  // "restart": it can't take these options live; hostd restarts it before the next turn.
  configure?(c: { model?: string; effort?: string; fast?: boolean; options?: Record<string, string>; plan?: boolean }): Promise<void | "restart">;
  // Starts a compaction, reported like a turn: it ends with turn_complete.
  compact?(): void;
  commands?(): Promise<SlashCommand[]>;
  stopTask?(id: string): Promise<void>;
  // Names the agent's session, through the running agent (without it: import.ts renameAgentSession).
  rename?(title: string): Promise<void>;
  stop(): Promise<void>;
}
export type AdapterFactory = (opts: AdapterStart) => Promise<Adapter>;
// Each adapter module exports one as listModels. Must not call a model; dies with signal. untrusted: cwd is
// not a trusted project, read no project-level agent config (claude: user settings only; opencode: as at start).
export type ListModels = (o: { binary?: string; env?: Record<string, string>; cwd: string; signal?: AbortSignal; untrusted?: boolean }) => Promise<{ models: ModelInfo[]; options?: AgentOption[] }>;
// Each adapter module exports one as listCommands, under the same rules as ListModels.
export type ListCommands = (o: Parameters<ListModels>[0]) => Promise<SlashCommand[]>;
// Each adapter module exports one as listUsage, under the same rules as ListModels (always untrusted).
export type ListUsage = (o: { binary?: string; env?: Record<string, string>; cwd: string; signal?: AbortSignal }) => Promise<Omit<AgentUsage, "fetchedAt">>;
