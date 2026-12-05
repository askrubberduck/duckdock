// JSON-RPC: the methods and their results, notifications, the agent-callable set, error kinds. Free of zod and node imports: the app bundles it.
import type {
  BlobInfo,
  DiffAt,
  MoveMeta,
  ParamsOf,
  ProjectId,
  RelayChat,
  RelayPost,
  SessionId,
  TrackerArgs,
  WorkspaceId,
} from '../params-schema.ts'
import type { FactorySettings, GroupId, HostSettings, ProjectSettings } from '../settings-schema.ts'
import type { AgentProvider, SlashCommand, SubagentAnswer } from './adapter.ts'
import type { ArchiveFile, ArchiveStatus } from './archive.ts'
import type { Artifact, ArtifactThread, FileContent } from './artifact.ts'
import type { AgentKind, Tool } from './base.ts'
import type { BoardChat, Channel, Peer, Post, SpawnBounds, ViewAt, ViewState } from './board.ts'
import type {
  FactoryCounted,
  FactoryEvent,
  FactoryHalt,
  FactoryItem,
  FactoryLesson,
  FactoryLog,
  FactoryMetrics,
  FactoryNext,
  FactoryReady,
  FactoryReleases,
  FactoryReview,
  FactoryRoute,
} from './factory-item.ts'
import type {
  FactoryAdmission,
  FactoryDecision,
  FactoryRoom,
  FactoryState,
  FactoryWatchEval,
  HubClaim,
  HubLines,
  PlaceNote,
  ProviderOut,
} from './factory.ts'
import type { HostGroups } from './groups.ts'
import type {
  AgentUsage,
  GitSigning,
  HostInfo,
  HostLoad,
  HostOp,
  HostProcs,
  HostStatus,
  HostSystem,
  WorkspacePort,
  WorkspaceTerm,
} from './host.ts'
import type { HubEpoch, LibraryState } from './hub.ts'
import type { HostKit, KitReview, KitShow, LibraryKit, Marketplace, VaultEntry, VaultHostState } from './kits.ts'
import type { PrDetail, PullRequest } from './pr.ts'
import type {
  ChatKind,
  DiffCommit,
  DiffSides,
  DiffStat,
  ImageMime,
  MessageHit,
  Review,
  Session,
  SessionEvent,
} from './session.ts'
import type { SettingsView, Trust } from './settings.ts'
import type { TrackerOp, TrackerReply } from './tracker.ts'
import type { LiveKind, SessionStatus } from './turn.ts'
import type { AgentOption, ModelInfo, UsageReport } from './usage.ts'
import type { Project, ScriptState, Workspace, WorkspaceStatus } from './workspace.ts'

// JSON-RPC methods: name -> result. Params are PARAMS' (params-schema.ts), as Params<M>.
interface Methods {
  'host.info': HostInfo
  // Stops hostd (sessions resume from the DB on the next start; scripts die). Refused while
  // host.info's busy is non-zero unless force. With hold, the next start alone starts no chat by itself (no resend of a
  // delivery the stop cut, no board wake) and halts every factory line of the host (factory.halt, by the human).
  'host.shutdown': {}
  // Returns the existing project when the path is already added. A leading ~ is hostd's home.
  'project.add': Project
  'project.list': Project[]
  // Subdirectories of path (default and leading ~: hostd's home; absolute otherwise), to pick a project.
  // Names only, never file contents; symlinks to directories count, other entries are skipped. git: the
  // dir has a .git entry; on macOS never probed through a symlink, in /Volumes or in ~'s consent-guarded
  // folders (Documents, Music…), whose first look in asks the user. Sorted git first, then by name, hidden last; at most 500 (truncated).
  'fs.list': { path: string; home: string; git: boolean; dirs: { name: string; git: boolean }[]; truncated: boolean }
  // Git projects whose origin is the same repo as origin (scp, ssh and https forms alike; .git and credentials ignored).
  'project.match': Project[]
  // `git clone url path` with the host env (credentials of this host), then project.add. path must not exist. A url
  // of GitHub's owner/repo form (ghShorthand) clones by `gh repo clone`. A failed clone leaves no folder.
  'project.clone': Project
  // Makes one folder (its parent must exist, its name passes dirName, it must not exist); answers its realpath.
  'fs.mkdir': { path: string }
  // The host gh's owners (its login, then its orgs where gh may read them) and owner's repos (default: the login),
  // at most 200, by gh's order. name: owner/repo. Kept 60 s per owner. No gh or no login: kind gh.
  'gh.repos': {
    owners: string[]
    repos: { name: string; private: boolean; updatedAt: string; description: string }[]
  }
  // A new git project parent/name: one empty commit on main, then project.add. With github, a private
  // github.owner/name is created and pushed, refused before any write when it exists. A failed GitHub step keeps the
  // project and answers github.error; a failed git step leaves no folder. Refused without git user.name and user.email.
  'project.create': { project: Project; github?: { url: string } | { error: string } }
  // Refuses while workspaces exist unless force, which removes them (and their chats) first.
  'project.remove': {}
  // Branches by last commit, newest first (at most 500 in all). remote: origin's, as last fetched; fetch runs
  // `git fetch --prune origin` first (60 s cap), and its failure is error alongside the lists.
  // remote: the project remote's branches; remotes: the copy's remote names.
  'project.branches': { local: string[]; remote: string[]; remotes: string[]; error?: string }
  'project.setTrust': Project
  'project.setRemote': Project
  // The display name only (default: the folder name); the path stays.
  'project.rename': Project
  // The host's projects in the order the human dragged them: ids get their index as rank, the rest lose theirs.
  'project.order': {}
  // worktree: needs a git project; branch defaults to <branchPrefix setting><name>, name to a duck species
  // free in the project (no workspace, branch here or on origin, or worktree dir has it; then <duck>-2…), which also
  // names the dir. Copies the project's `files` (gitignored only; at most 1000 files / 100 MB) into
  // the new worktree; a failed copy is a notice, the workspace stands.
  // A branch only on origin (fetched before, see project.branches) is checked out tracking origin/<branch>.
  // pr (worktree, instead of branch; name defaults to pr-<n>): an open PR's head, fetched from origin; a fork
  // PR's as branch pr/<n>. Branches that existed or came from origin or a PR are never deleted by workspace.remove.
  // existing: the branch is checked out in this other workspace already; nothing was created. A branch
  // checked out elsewhere (say, the project dir) is refused.
  // label: the new workspace's Workspace.label (as workspace.rename), say a ticket's title; not set on an existing one.
  'workspace.create': Workspace & { existing?: true }
  'workspace.list': Workspace[]
  // Sets Workspace.label (as session.rename's title); the name and branch stay.
  'workspace.rename': Workspace
  // Removes its chats; worktree: also the worktree, checkpoints and the branch workspace.create made (renamed or not). Archived ones too.
  // undoImport (a move's rollback): a branch workspace.import created here is deleted, one it moved goes back to its
  // old tip; known only until hostd restarts.
  // Refused while a chat works or awaits approval or a script runs, unless force; uncommitted work is saved to
  // refs/duckdock-checkpoints/removed-<id> first (kept).
  'workspace.remove': {}
  // Worktree only. Stops its chats' agents and its scripts, saves uncommitted work (untracked files too) to
  // refs/duckdock-checkpoints/archive-<id>, runs teardown, deletes the worktree and frees its ports. The branch
  // and chats stay: chats can be read, not sent to; scripts don't run. Refused while a chat works or awaits
  // approval or a script runs, unless force; and during a merge or rebase.
  // expectTree + expectHead (a move's last step, from its export): refused before anything changes unless the tree as
  // it is now (tracked + untracked) and HEAD are still those, and expectSeqs: no chat got events past these (or is new).
  // movedTo: kept on the row until restore.
  'workspace.archive': Workspace
  // Checks the branch out again at the same dir (chats resume there), puts the saved work back with everything
  // unstaged (what was staged too), copies `files` and runs setup, which rebuilds ignored files (node_modules...)
  // the worktree removal deleted. Refused when the branch is gone or checked out elsewhere.
  'workspace.restore': Workspace
  // Worktree: checks out another branch, or an open PR's head (resolved as workspace.create does), in place.
  // Refused while a chat works or awaits approval or a script runs, and during a merge or rebase. Uncommitted
  // changes are refused unless force, which saves them to refs/duckdock-checkpoints/switch-<id>-<ms> and then
  // discards tracked changes (untracked files stay). Each chat gets a branch_switch event; its agent restarts
  // on the next send, whose text tells it about the switch. baseBranch becomes the PR's base (else null: the
  // default); workspace.remove deletes neither branch afterwards. existing: the target is
  // checked out in this other workspace; nothing changed.
  'workspace.switch': Workspace & { existing?: true }
  // The whole branch (incl. uncommitted + untracked) vs its own base: where HEAD left the workspace's baseBranch
  // (the nearer of its local and origin copies), computed each time; on that branch itself, HEAD: what is not committed. Or
  // instead one of: base, a branch (a PR stack's lower PR, the default branch): vs where HEAD left it, origin's copy
  // first; uncommitted: vs HEAD; commit: one commit of HEAD's history vs its parent; turn (with sessionId): one chat turn; pr: a merged PR's own
  // changes, its head vs where it left the merge commit's first parent (squash, merge or rebase alike). A branch view (default or base) also says
  // what it was taken against (at) and which files workspace.revert takes. commits: the branch's own since its base,
  // newest first, at most 50 (on the base branch itself: its last 20).
  'workspace.diff': { patch: string; stat: DiffStat[]; at?: DiffAt; sides?: DiffSides; commits: DiffCommit[] }
  // A file of a diff's side (DiffSides: a tree), whole: its text; null when binary or past workspace.read's 1 MB.
  'workspace.blob': { text: string | null }
  // One path of a branch diff back to how it is at the same base, through git restore: written, or removed when
  // the base lacks it; a rename's from goes back with it, in the same restore. Only a path git tracks, or one only
  // the base has with nothing on disk there; never untracked or ignored files, directories or submodules. at: the
  // diff's own; refused when the base, HEAD or branch moved since. Refused while the workspace is busy (a chat
  // working, a task, shell or script running) or mid merge/rebase. The tree is checkpointed first
  // (refs/duckdock-checkpoints/revert-<id>-<ms>).
  'workspace.revert': Record<string, never>
  'workspace.files': { files: string[]; truncated: boolean }
  // A review round of chat session's work (default: the workspace's latest chat not a reviewer; turn: the turn it was
  // asked from, its prompt the task): a read-only reviewer chat of the other agent family (claude for any but claude,
  // codex for claude; as the matrix's review row says, else that agent's default model) on HEAD as it is now (its
  // verdict void if HEAD moves or the tree gets dirty before it), linked to that chat (Session.reviewOf). It
  // answers with factory_verdict; its round goes on the chat's review card and the workspace, its table to the branch's
  // PR. Refused while a round of that chat is running, the tree is dirty or there is no HEAD. The reviewer chat.
  'workspace.review': Session
  // The user dismisses an open finding of a chat's review, with a reason.
  'workspace.review_dismiss': Review
  // A file of the workspace, or of the host when the path is absolute or under ~ (a link in a chat). Never one of
  // duckdock's own.
  'workspace.read': FileContent
  // The workspace's artifacts, newest first, one a path: those its chats published (artifact.publish) and the
  // document files its branch changed (isDoc; vs its own base, with uncommitted and untracked ones). A published
  // one wins over the same path changed; a file gone is left out.
  'workspace.artifacts': Artifact[]
  // A workspace's comment threads (path: one file's), oldest first.
  'artifact.threads': ArtifactThread[]
  // The human's note: a new thread on path (quote: the selection; none, the whole file) for session, or one more in
  // thread. Its chat gets it as a message (threadMessage): at once, or after its turn by the commentWake setting.
  'artifact.comment': ArtifactThread
  // The human closes a thread, or opens it again (open).
  'artifact.resolve': ArtifactThread
  'workspace.status': WorkspaceStatus
  // A git client's sync, in dir with this host's credentials, never prompting (60 s each); then the status. fetch:
  // origin, pruned. pull: git pull as the repo configures it, no editor; a conflict leaves the merge or rebase under
  // way (status op, conflicts). push: to the upstream; with none, publishes the branch to origin and sets it; never
  // forced. abort: the merge, rebase, cherry-pick or revert under way. pull and abort are refused while the workspace
  // is busy (as workspace.revert); pull also mid op, and outside a branch.
  'workspace.git': WorkspaceStatus
  // One agent's own stored conversations whose cwd is the workspace's dir, newest first, less those a chat on this host
  // holds (a removed chat's comes back here); an agent with none to list, or that cannot be asked, gives []. At most
  // 100. One call per agent: codex's list can take seconds, claude's should not wait for it. kind: the removed chat's (ChatKind); one no chat held is the human's ('chat'). session.import with
  // workspace takes one back.
  'workspace.history': { agent: AgentKind; agentSessionId: string; title: string; at: number; kind: ChatKind }[]
  // A move's first step (worktree only). Refused when archived, on a detached HEAD, while a chat works or awaits
  // approval or a script runs, and during a merge or rebase. Stops its chats' agents, saves the tree (tracked and
  // untracked, as archive does) to refs/duckdock-checkpoints/move-<id> (always a new commit on HEAD), and bundles
  // that ref into a blob: only what origin lacks, or everything with full. chats (default true): the chats with
  // their events, as a JSON MovedChat[] blob (empty array without).
  // copy: a copy of that chat of the workspace, not a move: its events up to seq (as session.fork's) the one chat
  // carried, meta.fork set, lastSeqs empty; a folder workspace in git goes too, a busy one too, no chat stops, and the
  // checkpoint ref goes once bundled.
  'workspace.export': { bundle: BlobInfo; chats: BlobInfo; meta: MoveMeta }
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
  // meta.fork (a copy): a new worktree workspace on a new branch at the saved tree, its one chat made as
  // session.create would (this host's default permission), with the source's agent if it is on here (else the first
  // agent on, its own settings; a model or option it refuses: the agent's defaults), the events and a forked event
  // naming the source; no moved event, nothing revived. envDropped: the chat's env refs to secrets not here, left out.
  // A meta.origin of another repository than the project's here is refused.
  'workspace.import': Workspace & { revived?: true; envDropped?: string[] }
  // permission defaults to "ask" in an unsafe project, else the agent's defaultPermission setting, else "bypass". env/model/effort
  // are the last settings layer and stay with the chat; options as session.configure checks them. plan defaults to the plan setting (AGENT_TRAITS plan only). Fails naming any missing secret. prompt and images: the first
  // session.send (images checked as there, before the chat is made).
  // from and handed: a plan's hand-off. The first message is the plan (implementPlan), then prompt, the human's comment
  // (a leading / is no command); its user event says so (planFrom). Without title the plan waits in chat from on this
  // host (else kind stale): from gets a handoff event and the new chat's handoffFrom is from. With title from is on
  // another host, which this one cannot see: no check, no link. A first send that fails leaves no chat.
  'session.create': Session
  // Changes the chat's model/effort/fast layer (null: back to the settings default), and plan mode. Persisted; a running agent
  // picks it up from its next turn. fast on a model the cached listing says has no fast mode is refused, plan on an agent without one.
  // options: merged per id (null: back to the agent's default); an id or value the cached listing lacks is refused. An
  // agent that can't switch one live restarts (resuming its session) before the next turn, after its background tasks.
  // agent: only while Session.agentOpen; the chat takes the new agent's settings (model, effort, fast, options and plan
  // as given, permission as given or its default) and the title gets the agent (handoffTitle).
  // aside false: an aside (Session.aside) becomes a plain subchat; true is refused (only session.fork ask makes one).
  'session.configure': Session
  // title: whitespace collapsed, 1-100 characters. A chat still titled with its workspace's name (made without a
  // prompt) takes its first message's first line (60 characters, redacted) instead when that is sent; a message of
  // more than 5 words in a Codex chat gets a summary from Codex, unless a rename came first.
  // The same answer names the branch: in a duck-named worktree, the chat that labels it renames its placeholder
  // branch <branchPrefix><duck> to <branchPrefix><english-slug> (then -2…), only while that branch is still checked
  // out there, created by workspace.create and has no upstream or origin copy (a workspace.switch, or a user's or
  // agent's checkout or rename, wins). Name and dir stay; a workspace event carries the new branch.
  'session.rename': Session
  // Resets the chat to its event seq (below lastSeq, not rewound away): the agent stops and its session and context
  // are dropped, and a rewound event marks what came after seq as rewound away; the next send carries the condensed
  // transcript up to seq (as a moved chat's). Files are never reverted. Refused while working, awaiting approval or released.
  'session.rewind': Session
  // A new chat with the source's agent, permission and model/effort/fast (created as session.create would, with its
  // checks) holding the source's events up to seq (one not rewound away; seq and ts kept), then a forked event; no
  // agent session: its first send carries the condensed transcript. The source gets a handoff event; the fork's
  // handoffFrom is the source.
  // newWorkspace: in a new worktree workspace of the source's project, as workspace.create makes one from the project
  // menu (a new branch from the project's base, `files`, setup); none of the source's tree goes with it. Anything failing
  // removes it. Taken mid-turn too: the copy holds the events up to seq.
  // sub: a subchat of the source (Session.parent), in its workspace, read-only (Session.readOnly); not with newWorkspace.
  // ask (sub only): an aside (Session.aside), whose first session.send of ask goes in this call; the parent's log stays
  // as it was. A failed send removes the aside.
  'session.fork': Session
  // A subchat's answer, its assistant_text at seq, waits in its parent as a message event (returned) for the human's
  // session.deliver; the subchat logs message_sent. Refused for a chat with no parent, or a parent archived or gone.
  'session.return': {}
  // Lands in the folder workspace of the session's cwd, adding project/workspace as needed; workspace: in that one.
  'session.import': Session
  'session.list': Session[]
  // images and files: each its bytes inline (data, base64) or a slice (at, size) of a blob.write blob (one for the
  // message: removed once read); n, its tag's number in text.
  // images: each at most MAX_IMAGE_BYTES decoded, its bytes matching mime; text may be empty
  // then. Stored on the host (<home>/images/<session>/) until the chat is removed; not with a slash command.
  // The shell runs (session.shell) that ended since the last send go first in the text the agent gets, once (the
  // last 16 KB of each); the stored user event has the text alone. Held in memory: a hostd restart drops them.
  // files: each at most MAX_FILE_BYTES. Written to
  // <worktree>/.duckdock/attachments/<session>/ (git ignores it; refused through a symlink) and kept at
  // <home>/files/<session>/ until the chat is removed; the agent's text ends with their paths, the stored user event
  // has the text alone.
  'session.send': {}
  // Acts on a queued message (Session.queue): delete drops it, edit drops it and returns its text to the composer,
  // steer sends it now (mid-turn where steersMidTurn, or starts a new turn when idle).
  'session.queue': { text?: string; droppedAttachments?: number }
  // A user event's image (ImageRef.id), read on the host.
  'session.image': { mime: ImageMime; data: string }
  // A user event's file (FileRef.id), copied into a blob the client reads (blob.read).
  'session.file': { name: string; token: string }
  // Runs command as `<shell setting or $SHELL> -lc <command>` in the workspace dir with the host/project/local env
  // less every entry that uses a secret (the client reads the output: `!env` must not hand one over; the agent's
  // secrets are still redacted from it), stdin /dev/null, at most 10 min, in its own process group (killed by the
  // next hostd start if this one dies first). Reported as shell/shell_end events (output notifications between); doesn't change the chat's status. Refused for a released chat and
  // an archived workspace or a missing dir.
  'session.shell': { id: string }
  // Also stops the chat's running shells (SIGTERM to their groups, SIGKILL after 5 s).
  'session.interrupt': {}
  'session.resumeLimit': {}
  'session.scheduleLimit': {}
  // message: the user's words with the answer, to the agent with it (claude) and appended to the chat as a user event; a
  // plan's on its approval_resolved instead. to: a plan handed off to that chat (an existing one): the turn stops; host:
  // to's host, when it is another one.
  'session.approve': {}
  // Answers a pending question event: one array per question (labels among its options, or typed text when custom;
  // one at most unless multi); null declines. Refused when not pending or not fitting the questions.
  'session.answer': {}
  // A pending message event of the chat resolved by its user: deliver sends its text, framed as relayed and untrusted,
  // as session.send would (after a working chat's turn); else it is discarded. Refused once resolved. id absent: the
  // chat's oldest one waiting (a client may hold only its newest events).
  'session.deliver': {}
  // Has the agent summarize the conversation so far to free context (a model call), run as a turn whose user
  // text is "/compact". Refused while working, awaiting approval or released, before the agent reported any
  // context, and for an agent that cannot compact.
  'session.compact': {}
  // The agent's own slash commands (starts its adapter; none for a released chat or an agent without them).
  // Sent as "/name args" through session.send. duckdock's own (/compact) are the client's.
  'session.commands': { commands: SlashCommand[] }
  // Returns the newest events with seq > since, then the caller is subscribed to live ones: at most `limit`, and only
  // as many as fit a reply (a quarter of hostd's output cap; at least one, an event over it with its long strings cut,
  // as live ones are). Seqs are contiguous, so a first seq above since+1 means older ones exist. before: only
  // seq < before, for loading older pages; the caller is not (re)subscribed then.
  'session.events': SessionEvent[]
  // The chats' messages matching q (FTS5 over the host's every chat, archived ones too; rewound-away ones left out).
  // q's words must all match, the last as a prefix too. See MessageHit, SearchMode.
  'session.search': { hits: MessageHit[]; total: number }
  // The heavy fields of event seq (what an event too large to send leaves out, see `omitted`), in full and redacted,
  // as text in a file on the host (its tmp, wiped at hostd start) for a pager there: the bytes never leave the host.
  'session.dump': { path: string }
  // The last 16 KB of a Session.tasks entry's output, read on the host from the file the agent reported for that
  // task (never a path from the caller); with no file, the tail its call streamed (a codex terminal's, at most
  // 2 × OUTPUT_TAIL), kept while the task runs; else empty. Secrets redacted.
  'session.taskOutput': { text: string; truncated: boolean }
  // Stops one running background task; its end arrives as a Session.tasks update.
  'session.stopTask': {}
  'session.mcpRestart': {}
  // Hand the agent session to a native TUI and back.
  'session.release': { agentSessionId: string | null; dir: string; exe?: string } // exe: the agent's executable on the host (its settings path, else PATH)
  'session.reclaim': {}
  // Removes the chat only; its workspace stays.
  'session.remove': {}
  // Archive stops the chat's agent (mid-turn too) and keeps its transcript; restore lets it go on, the same agent
  // session. Archive refuses a chat a factory item on the line holds; restore one in an archived workspace.
  'session.archive': Session
  'session.restore': Session
  // Remote Control: on mirrors the chat to a claude.ai code session made with the host's claude.ai login (hostd reads
  // it; it never leaves the host), both ways: the chat's events out (redacted, as session.events gives them, its
  // history first), and what is done there in as a client's would be: messages with their images, approval answers
  // (always where offered), interrupts, a model, a title (never a permission mode). Off closes it. Kept across hostd
  // restarts; an archived workspace turns it off. A failure (no login, refused) is an error event in the chat, and
  // Remote goes off. A released chat's mirror carries no new turns until it is reclaimed.
  'session.remote': Session
  // Login state is checked with the agent CLIs; credential files are never read.
  // gh's auth (a GitHub API call) is cached 60 s; refresh skips the cache (after a gh login) and re-reads the login
  // shell's PATH (after an install), so a tool just installed is found without restarting hostd.
  'host.status': HostStatus
  // The newer versions of the host's tools, asked the way each was installed (ToolStatus.via): `brew outdated`, the
  // npm registry, GitHub's latest release; latest holds only tools with a newer version than installed. Cached 1 h;
  // refresh skips the cache (after an update). A failure returns error (short, no secrets) beside what was found.
  'tool.updates': { latest: Partial<Record<Tool, string>>; fetchedAt: number; error?: string }
  'host.system': HostSystem
  'host.procs': HostProcs
  'host.ports': { ports: WorkspacePort[] }
  // sessions: the chats whose agent's own TUI (native-cmd.ts) runs in a terminal.
  'host.terms': { terms: WorkspaceTerm[]; sessions: SessionId[] }
  // After its answer this connection is tmux's control mode (term-control.ts) on that terminal, both ways, byte for byte,
  // and no RPC: a host that no ssh command reaches (behind a hub). open: started if it is not there; else no such one.
  // session: that chat's agent in its own TUI. hostd builds its command, and starts it only for a released chat.
  'term.attach': {}
  // Ends a terminal for every client; one already gone is no error, a busy one is (kind busy) unless force.
  'term.kill': {}
  // on: this connection gets the load notification; hostd samples its load while one connection has it on.
  'host.load': {}
  'git.signing': GitSigning
  // What the agent CLI offers, asked with the env an agent of that project would start with (no model
  // call). A project whose file is not trusted is listed from the duckdock home with user-level agent
  // config only, so opening a picker runs none of its hooks, plugins or MCP servers. Cached 10 min per agent, binary, cwd and env; refresh skips the cache. A failure returns
  // error (secrets redacted) and no models.
  'agent.models': { models: ModelInfo[]; options?: AgentOption[]; error?: string; fetchedAt: number }
  // The slash commands a new chat of the agent would offer (the new-chat window's, before there is a session to ask
  // with session.commands): asked, cached and failing as agent.models, from the same env and dir. antigravity has none.
  'agent.commands': { commands: SlashCommand[]; error?: string; fetchedAt: number }
  // The model ids TypeSafe's API lists (GET <HostSettings.typesafe.url>/models, with the host's TYPESAFE_KEY), asked each call. A failure
  // returns error and no models.
  'typesafe.models': { models: string[]; error?: string }
  // Plan limits and balance of the host's agent account, asked with the host's env from the duckdock home (no
  // model call). Cached 60 s per agent (refresh skips it); running chats' rate-limit events update the cache
  // and go out as usage notifications. A failure returns error (secrets redacted) and no windows.
  'agent.usage': AgentUsage
  // A sign-in hostd runs (AgentLogin): the page to open, the code to type there (device); its end comes as a login
  // notification of this id.
  'agent.login': { id: string; url: string; code?: string }
  'agent.loginCancel': {}
  'agent.providers': AgentProvider[]
  'usage.report': UsageReport
  // Recorded cost (unpriced as 0) and turns per workspace branch, most costly first; rows without a branch left out.
  // estimated: some turn priced from the table; unpriced: some turn had no price (as UsageRow's).
  'usage.byBranch': { branch: string; costUsd: number; turns: number; estimated: boolean; unpriced: boolean }[]
  // The project's open PRs (at most 100) and its 20 latest merged ones, from `gh` on the host (its own login, or
  // GH_TOKEN in the host env). Cached 60 s per project; refresh skips the cache. A failure (gh missing, not logged
  // in, not a GitHub repo) returns error and no prs.
  'pr.list': { prs: PullRequest[]; error?: string; fetchedAt: number }
  // One PR in full (PrDetail), from `gh pr view` and its review threads from `gh api graphql`. Cached as pr.list; a
  // failure returns error. A check rerun (pr.rerun) reads pending until GitHub starts its new attempt.
  'pr.view': PrDetail
  // `gh pr edit`: the PR's title or body. The PR edits below drop the caches as pr.ready.
  'pr.edit': Record<string, never>
  // `gh pr comment`: a new comment on the PR.
  'pr.comment': Record<string, never>
  // A comment (PrNote id) edited or deleted, through `gh api graphql`.
  'pr.noteEdit': Record<string, never>
  'pr.noteDelete': Record<string, never>
  // A reply in a review thread (PrThread id); a thread resolved or opened again.
  'pr.reply': Record<string, never>
  'pr.resolve': Record<string, never>
  // `gh pr update-branch`: the base merged into a PR behind it. `gh pr close`.
  'pr.updateBranch': Record<string, never>
  'pr.close': Record<string, never>
  // `gh pr ready`: a draft PR marked ready for review. Drops the project's cached listing and view.
  'pr.ready': Record<string, never>
  // `gh pr merge --squash`: an open PR squash-merged (its branch kept). Drops the caches as pr.ready.
  'pr.merge': Record<string, never>
  // A GitHub Actions check's log tail, by its check url (…/actions/runs/<run>[/job/<job>]): the last lines of `gh run
  // view --log-failed`; all: of its whole log (`--log`), more lines. Any other url, or no log, throws.
  'pr.checkLog': { tail: string }
  // `gh run rerun`: a GitHub Actions check run again, by its url (its job, or its whole run's failed jobs); no url:
  // the failed jobs of every run among the PR's failed checks. Drops the caches as pr.ready.
  'pr.rerun': Record<string, never>
  'settings.get': SettingsView
  // JSON merge patch: null deletes a key. Returns the new host settings.
  'settings.setHost': HostSettings
  // Replaces the app layer (SettingsView.app): the client's dock.json, whole, sent on connect and on each change. A hub
  // keeps it as its copy, with the Labs, and sends both to its members at their join and on each change; a member takes
  // them from its hub alone (else kind hub).
  'settings.dock': {}
  // The client's Labs hostd acts on (prefs.json), sent with the app layer: board off, no chat sees the board.
  'settings.labs': {}
  // The host's group's env and MCP servers, whole, over the app layer's (hostd/settings.ts), from the kits' source:
  // a hub's member from its hub alone (else kind hub).
  'settings.group': {}
  // JSON merge patch on the copy's local layer, or edit: one factory key's, refused (kind stale) when keyMoved by the
  // settings as they are at the write. Returns the new local layer.
  'settings.setLocal': ProjectSettings
  // hash: Trust.hash as shown by settings.get; refused if the file changed since.
  'settings.trust': Trust
  'settings.untrust': Trust
  // A copy's opt-in to its repository's layer (SettingsView.useRepo) without trusting it: no other trust follows.
  'settings.useRepo': {}
  // The copy's current origin approved (SettingsView.originChanged): its repo layer, MCP servers, tracker scope, hub
  // placing and releases follow it. now: the origin shown; one that moved again since is refused with kind stale.
  'settings.approveOrigin': {}
  // The host's own secrets: write-only, no call returns a value. list: the shared ones (vault.secrets) too, from vault,
  // where the host has none of its own by the name; over: an own one over a shared one. delete: of a shared one, the
  // host's copy, only while this host's hub does not answer (its source sends it again later); else refused.
  'secret.set': {}
  'secret.delete': {}
  'secret.list': { name: string; updatedAt: number; from?: 'vault'; over?: true }[]
  // This host becomes the hub of members (none: not a hub): it keeps a connection to each, as a client does, without
  // a client open. key: its public ssh key, for each member's authorized_keys.
  // A member it drops gets hub.leave, at once or, off line, once it is back (the hub keeps it till then).
  'hub.set': { key: string }
  // The human removes a host from duckdock. drop: its hub lets go of that member, the others' epoch as it is, and
  // the tickets it held, or was about to, are free at once. Its last member stays in the config, let go all the same: the
  // hub stays one, for its library. forget: on the host itself: the shared secrets' layer erased, and nothing else
  // (its own secrets and its vault stay), its hub left, no join of that epoch again. No connection open by then can
  // send it shared secrets again.
  'hub.drop': {}
  'host.forget': {}
  // A member's side of its hub (hub-member.ts): join, the hub's name and epoch kept in the host settings
  // (HostSettings.hub), at each connection of the hub, taken by hubJoins (else refused with kind hub); the connection
  // that joined is the hub's: its hub.answer, factory.enqueue with hub and factory.release are taken only from it, with
  // its epoch. leave: a new epoch with no hub (hubLeaves; removed: the
  // human removed this host, so its tickets are free: what it had not started is dropped), sent by a hub.set without the member, at once or, off line,
  // once it is back. A member with a hub takes no intake itself: the hub places its tickets (factory.enqueue with hub),
  // and every put of a tracker key asks the hub's claim first (hub.ask); no hub connected, or none answering in
  // HUB_ASK_MS, refuses it with kind hub. key: the hub's public key. A join of another hub or epoch takes the other
  // hubs' lines out of the member's authorized_keys; a leave takes its own hub's alone: the next hub's is there already.
  'hub.join': {}
  'hub.leave': {}
  'hub.answer': {}
  // The hub's relay of a post another member of origin wrote (hub-feed.ts), from its joined connection in its epoch:
  // stored in this host's project of origin under its id (again: its hidden alone), its tags read here, its wakes by
  // the board's rules. host: the writer, as the hub names it. chat: a hatch's or gone's chat (feed_read's list).
  'board.relay': {}
  // The hub's placing of factory tickets on its members (hub-line.ts), in an origin active in its epoch: enqueue, the
  // human's ticket for an origin, on host if given (only its eligibility checked), else where place() finds room; a key
  // another host holds is refused with kind claimed. move, a key held, not started (proposed, deferred, queued), from
  // its member to another: releasing till the source drops it (as moved), then moving till the target's enqueue
  // answers, held there; a started item is refused (kind started), back on its source. lines: what the hub sees.
  'hub.enqueue': HubClaim
  'hub.move': HubClaim
  // The human's end of a conflict claim: the key held by host (one of its hosts).
  'hub.resolve': HubClaim
  'hub.lines': HubLines
  // Project MCP servers (DockSettings.mcp under HostSettings.mcp, but SettingsView.mcpMissing's) for this host's chats whose repo they list. offer: this connection runs
  // these (a hub, hub.ts): it answers their mcp.ask, the newest offerer of a name first. relay: `duckdock mcp --relay`'s
  // call, token as tracker.call's: this host's own server of that name for the chat's origin, else asked of the newest
  // offerer of one (an error when none, or no answer in 80 s). answer: an mcp.ask's, from the connection it went to.
  'mcp.offer': {}
  'mcp.relay': unknown
  'mcp.answer': {}
  // Agent ticket access, relayed (tracker.ask) to a client that holds the tracker tokens. on: this connection answers
  // tracker.ask from now on (off, or its close: no longer).
  'tracker.offer': {}
  // Replaces the synced trackers (null: none).
  'tracker.sync': {}
  // A tracker.ask's answer, from the connection it went to: result, or error (a message, no token in it).
  'tracker.answer': {}
  // The MCP server's call. token: its chat's (DUCKDOCK_MCP_TOKEN, valid while that chat's agent runs). Served with
  // the host's synced trackers when set, else asked of the last connection that offered (an error when none did,
  // or no answer in 30 s). comment and move are refused in a project whose file is not trusted. A line chat's write
  // (FactoryWrite): its result when a [[factory.writes]] rule applied it, else { proposed: the batch's key, why }.
  'tracker.call': TrackerReply
  // The answer to hostd's ping, n as it came. Any line from a connection shows it alive (ALIVE).
  pong: {}
  // The MCP server's chat tools, token as tracker.call's. peers: this host's other chats outside archived workspaces.
  'session.peers': Peer[]
  // The project board. post: an agent's (its token), say: the human's (a project; never an agent's method, so no agent
  // posts as the human); parent a post of the same project; refused past MAX_MESSAGE. read: the caller's project's posts by others since its cursor (or since), and its live chats; a line's reviewer, role or product reads only between its calls, only its ticket's posts; at most
  // BOARD_PAGE, hidden ones left out; moves the cursor. list: the human's page, newest first, hidden ones too, before a
  // ts. hide, mute: the human's; a hidden post, or one by a muted chat, wakes nobody.
  'board.post': Post
  'board.say': Post
  // Private channels: a chat makes one, calls others in, leaves; the human lists them, joins one called to, closes any.
  'channel.create': Channel
  'channel.invite': Channel
  'channel.leave': Channel
  'channel.list': Channel[]
  'channel.join': Channel
  'channel.close': Channel
  'board.read': { posts: Post[]; chats: BoardChat[]; channels: Channel[] }
  'board.list': Post[]
  'board.remote': BoardChat[] // the origin's chats on other hosts, for @ completion
  'board.hide': {}
  'board.mute': {}
  'board.off': {}
  'board.workspaceOff': {}
  // The human opened the project's board: Project.boardYou drops to none.
  'board.seen': {}
  // An agent's tools for its subchats, token as session.peers'; a factory chat and a subchat start none (canSubchat).
  // start: a subchat of agent (any family; or of task, the matrix's pick), in its project's bounds (SpawnBounds), else refused naming them. Read-only
  // in the caller's workspace unless workspace is new; write: in a new worktree, never with rights above the caller's
  // (its permission; none from plan mode). ticket: a key of the project's tracker its prompt names, the new worktree on
  // the ticket's branch or slug. mode on: prompt goes at once as a message event (auto); ask: it waits for the human's
  // Deliver (queued). tell: one more message to a subchat the caller started, as start's prompt. close: such a subchat archived, which frees its place.
  // Each turn's end, failure or ask of it returns to the caller by itself once the caller is settled (ChildNews), till
  // the human writes to it. options: the bounds, the models in them and what is used.
  // read: a chat of the caller's project: its status, its last assistant text, the workspace's diffstat vs its base
  // (null: none could be taken), turns and dollars.
  'session.start': Session & { queued: boolean }
  'session.tell': { queued: boolean }
  'session.close': {}
  'session.options': Omit<SpawnBounds, 'agents'> & {
    agents: { agent: AgentKind; models: string[] }[]
    only: string // the picks the bounds allow (spawnText)
    tasks: { name: string; when?: string; runs: string; write: boolean }[] // the matrix (Labs), none while off
    open: number // its subchats not archived
    spentUsd: number
  }
  // wait: the caller's turn waits for a subchat it started (Labs subagents): till its turn ends or it asks the human
  // (done), timeoutSec passes (timeout), or the caller's turn ends or hostd stops (stopped). read's result then. done
  // takes that turn's news: it comes no more as a message.
  'session.wait': Methods['session.read'] & { waited: 'done' | 'timeout' | 'stopped' }
  'session.read': {
    id: SessionId
    title: string
    status: SessionStatus
    result: string | null
    stat: DiffStat[] | null
    turns: number
    costUsd: number
  }
  // The agent's own subagent start (claude's Agent or Workflow, codex's spawn_agent), as its hook asks (`duckdock hook`,
  // AdapterStart.subagent), token as session.peers'. deny: the reason for the agent, the start refused; none: it runs.
  // Its params: SubagentStart's (adapter.ts). With spawn.native duckdock, a start may run another model: model and
  // effort go into its input, context tells the agent why.
  'session.subagent': SubagentAnswer
  // The MCP server's review_request and review_read, token as session.peers': review is workspace.review of the
  // caller's own chat, its task the caller's current turn (the review button's, refused as it is); review_read
  // that chat's review (null: none yet).
  'session.review': { reviewer: SessionId; round: number }
  'session.review_read': Review | null
  // The MCP server's artifact_publish: a file of the caller's workspace, checked as workspace.read checks it, goes
  // on the caller's chat as an artifact event.
  'artifact.publish': {}
  // The MCP server's artifact_threads: the open threads of the caller's workspace (path: one file's).
  'artifact.threads_of': ArtifactThread[]
  // The MCP server's artifact_reply: the agent's answer in a thread of its own chat; resolve closes it.
  'artifact.reply': ArtifactThread
  // The factory line (FactoryItem). Enqueuing is the human's act of trust in a ticket (its text the user read): no agent tool reaches these (factory.verdict below is the reviewer's, factory.propose the builder's and factory.submit a dispatcher's: to the gate). enqueue: refused without the project's factory settings, outside git, and
  // while the key has an item still on the line (not merged, closed or dropped). list: the items, and the newest 500 log rows. halt: on, nothing
  // starts and no PR is made: no act is begun once it holds; one already under way (a turn, a message being
  // delivered, a push, a gh call) finishes. resolve: a waiting-human item to queued (it is judged
  // again, in the same chat, with fresh limits), dropped, or pr (a code item only, its branch with commits ahead and a
  // clean tree, the line not halted: its HEAD pushed and a draft PR opened as the line does, over the reviewer's
  // verdict; else an error naming why); a pr item to dropped. stop: a working, claimed or
  // reviewing item to waiting-human, its chats interrupted. escape: the key's newest run still in its held window to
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
  // notes: with before, each ticket that did not take the place asked, and why (PlaceNote). hub, epoch: the placing
  // hub's (hub.join's), from its connection; another hub, epoch or connection is refused with kind hub. rid: a placing's id: the
  // same rid again (the hub's resend after a restart) gets the first call's result, run once.
  'factory.enqueue': { items: FactoryItem[]; skipped: { key: string; reason: string }[]; notes?: PlaceNote[] }
  // The readiness card for a key (FactoryReady): its facts as enqueue checks them, read from the mapped tracker now
  // (none, or unreadable: E1 red; no trusted [factory] or no git repo: E8 red; neither refuses the card). An epic (a ticket with children): a row for each open child, the epic itself none.
  'factory.ready': FactoryReady
  // A member's room for its hub (FactoryRoom): its git projects with an origin, their line and this host's.
  'factory.room': FactoryRoom
  // The keys of the project's mapped listing in its [factory.intake] status that its line never had, as its own intake
  // takes them (none set, or a listing failed: none).
  'factory.intake': { keys: string[] }
  // A key not started yet (proposed, deferred, queued) taken off this line for the hub's move: dropped, why moved. One
  // dropped as moved already: as it is. A started one is refused with kind started; one whose start or judgment runs
  // now, with kind busy (the hub asks again). Only the hub's connection, with its epoch (hub.join).
  'factory.release': FactoryItem
  'factory.list': {
    items: FactoryItem[]
    log: FactoryLog[]
    events: FactoryEvent[]
    halted: Record<ProjectId, FactoryHalt>
    next: FactoryNext
    paused: ProjectId[]
    decisions: FactoryDecision[]
    configured: Record<string, FactorySettings>
    admission: Record<string, FactoryAdmission>
    lessons: FactoryLesson[]
    signoff?: Record<string, string>
    settingsError?: Record<ProjectId, string> // FactoryCounted's
    providers: ProviderOut[]
    slots: { wip: number | null; held: Record<ProjectId, number> }
    week: Record<ProjectId, number>
    mergeQueue: Partial<Record<ProjectId, string[]>>
    releases: Partial<Record<ProjectId, FactoryReleases>>
  } // events: the last 200 (FactoryEvent), oldest first; releases: by project with a [factory.release] rule, its candidate and last tags (FactoryReleases); mergeQueue: by project with a [factory.merge] rule and a PR, its pr keys in merge order (mergeQueueOf); halted: by project, its halt; week: by configured project, the spent of the runs let go without the human in the last 7 days (an auto rule, the product, decide: the week cap's); next: the host's next start (FactoryNext), over all its projects; slots: the host's wip places (wip: its cap, null none) and those held by project, over all its projects; providers: the host's out ones; signoff: by project, the release candidate's sha waiting for the human's factory.release_signoff (R5); configured: by project, its settings with the defaults; lessons: those proposed (the human's to approve); paused: projects whose autopass is paused (factory.resume); decisions: of the matters still open, those pending (the human's), under way, or decide's answers (listed); admission: by project with a watch model
  // factory.list cut to what its counts read (FactoryCounted): no log, events or verdicts. The closed Factory's
  // watcher and serve's push read it.
  'factory.counts': FactoryCounted
  'factory.halt': {}
  // The review rounds on the PR of the item's current run (FactoryReview), from GitHub (cached a minute); none: no PR.
  'factory.reviews': FactoryReview[]
  'factory.resolve': FactoryItem
  'factory.stop': FactoryItem
  'factory.escape': FactoryItem
  // [factory.release]'s human facts: signoff, the human's sign-off on the release candidate (its sha, 7 to 40 hex: one
  // that is not the candidate signs nothing); settle, the key's newest escaped run settled (it no longer blocks a release).
  'factory.release_signoff': {}
  'factory.settle': FactoryItem
  'factory.metrics': FactoryMetrics[]
  'factory.route': FactoryRoute[] // by project, as metrics; the human's
  // The gate's verdict on a proposed (or deferred) item: go queues it (an agent's FP-<n> gets a ticket in the repo's
  // mapped tracker first, and its key; none or a failure: it goes as FP-<n>), clarify leaves it proposed with the
  // note (required), defer to deferred, kill to dropped. research: a new research item FP-<n> (spawnedFrom: this one;
  // its prompt asks to look into this one's text first) queued at once, this one deferred (reason "after FP-<n>").
  // A clarify whose note starts with J1–J5 or a question's name (one_task, clear, fits, injected, duplicate) is the
  // human's no to that question (FactoryWatchEval.question). kind: an FP-<n>'s kind from now on (not with research or kill). class: the human's
  // class (FactoryItem.class), with go only. blockedBy: an FP-<n>'s, with go only: each on the
  // line or a ticket of the mapped tracker, no cycle. A ticket's kind and blockers are its own: refused. The human's;
  // never an agent's. rows: a write batch's checked rows (indexes of writes; default every one), with go only, written
  // in order; a checked row whose ticket changed in the tracker since its proposal refuses the go (marked changed).
  'factory.gate': FactoryItem
  // The human's class of an item not done (FactoryItem.class); its limits from the next check. The human's; never an agent's.
  'factory.class': FactoryItem
  // The human's order of a queued item within its project's queue (rerank): before another queued key, null: last.
  'factory.rank': FactoryItem
  // The acceptor's verdict on a delivered document: accept → accepted (its ticket, with the tracker on, gets the
  // document as a comment and goes to done); reject → back to working in the same chat with the note, an attempt (past
  // retries: waiting-human). Refused while the line is halted. seen: an accepted item's report (FactoryItem.report)
  // seen. Under [factory.merge], accept on a pr item: the human's accept on its sha (FactoryMerge M5, M6), nothing moves.
  // The human's; never an agent's: a role's is factory.accept_verdict.
  'factory.accept': FactoryItem
  // The MCP server's factory_verdict, token as tracker.call's: accepted only from the reviewer chat of an item in
  // reviewing, or a reviewer chat (workspace.review) with its round running, once per round, naming each of its
  // criteria once, with evidence on a pass; else an error (retry). findings: a reviewer's, each file:line in the repo.
  'factory.verdict': {}
  // The MCP server's factory_propose, token as tracker.call's: only the builder chat of an item in a live state
  // (working, claimed, reviewing, pr, waiting-human), at most 3 a run; a new item FP-<n> in proposed (or queued by an
  // auto rule), its text untrusted. key: the new item's. kind: a suggestion, the human's to change at the gate; default code.
  'factory.propose': { key: string }
  // The MCP server's factory_enqueue, token as tracker.call's: any chat but a line's. The ticket key of the caller's
  // project's mapped tracker, read as enqueue reads it, in proposed (source chat: the human's go or an auto rule), never
  // queued by this call. Refused for a key the line has had. A fact failed: proposed all the same, reason
  // "not ready: <fact>: <what to fix>" (its ticket's status comment too), checked again when the ticket changes.
  'factory.submit': { key: string; state: FactoryState; reason: string | null; notReady?: true } // notReady: as FactoryItem's

  // The MCP server's factory_result, token as tracker.call's: only the builder chat of a working item of a document
  // kind; text: markdown, 1 to MAX_FACTORY_RESULT characters, untrusted, stored redacted (as the chat's events). Each
  // replaces the stint's document: that one is judged, shown and, accepted, sent to the ticket.
  'factory.result': {}
  // The MCP server's factory_ask, token as tracker.call's: only a working item's builder chat, one open at a time, at
  // most MAX_ASKS an attempt, question 1 to MAX_ASK characters. to: a role of [roles], else (or "human") the human.
  // options: up to MAX_ASK_OPTIONS, label 1 to 80 characters, description up to 300.
  // The answer comes as the builder's next message, once its turn is over.
  'factory.ask': {}
  // The MCP server's factory_already, token as tracker.call's: only a working code item's builder chat, its branch with
  // no commits. ref (the PR, commit or ticket that did it) and evidence: untrusted, stored redacted. Its turn's end
  // claims the base as the candidate; a reviewer's pass ends the item in already (no PR), a fail sends it back.
  'factory.already': {}
  // The MCP server's factory_answer, token as tracker.call's: only the asked role's chat of that item, while its
  // question is open; text untrusted, stored redacted, sent to the builder framed as the role's.
  'factory.role_answer': {}
  // The human's answer to an item's question asked of the human (FactoryItem.asking). Never an agent's.
  'factory.answer': FactoryItem
  // The MCP server's factory_dispute, token as tracker.call's: only a working item's builder chat, of a criterion the
  // latest verdict of its run failed, not one of its kind's two fixed ones, one open at a time, at most 2 a run; why
  // 1 to MAX_ASK characters, untrusted, stored redacted (FactoryItem.dispute).
  'factory.dispute_open': {}
  // The human's verdict on an open dispute: keep (the builder told, with the note) or drop (the criterion is out of
  // this run's reviews from the next round on). Never an agent's.
  'factory.dispute': FactoryItem
  // The MCP server's factory_accept_verdict, token as tracker.call's: only the acceptor role's chat of a delivered item
  // (accept: as factory.accept's accept or reject, by role:<name>); revert: the item it accepted, in its held window,
  // to escaped. note: untrusted, stored redacted.
  'factory.accept_verdict': {}
  // The MCP server's factory_decide, token as tracker.call's: only the project's product chat, on a matter put to it
  // (subject: its item's key) and not decided yet; verdict one of DECIDE_VERDICTS for it, reason 1 to MAX_ASK
  // characters, text (a question's answer) 1 to MAX_FACTORY_RESULT; all untrusted, stored redacted. It takes effect
  // past the watch, else waits for the human (FactoryDecision.outcome).
  'factory.decide': {}
  // The human on a pending decision: ok puts it in effect as the human's own verdict (confirmed); not ok leaves the
  // matter to the human (rejected). Never an agent's.
  'factory.confirm': FactoryDecision
  // The journal, newest first: query matches key, verdict, reason, matter (case-insensitive); limit default 200.
  'factory.decisions': FactoryDecision[]
  // The human resumes a project's autopass paused after watch.blocks blocked decisions in a row.
  'factory.resume': {}
  // The human brings an out provider back (ProviderOut.key) at once: its waiting items carry on.
  'factory.providerResume': {}
  // The MCP server's factory_revise, token as tracker.call's: only a project's product chat, on a decision of the
  // product's in effect in that project's journal, still the latest on its matter: a gate's kill or defer to go (its
  // proposal back on the line), its go to kill before the task started; a dispute's keep to drop or back, before the
  // next review round began. why: 1 to MAX_ASK characters, untrusted, stored redacted. Journaled with revises; how
  // heavy it is (FactorySettings.product.revise) says whether the watch or the human decides.
  'factory.revise': {}
  // The human runs the project's watch over the recorded set (FactoryWatchEval), its dollars the project's watch spend.
  // Never an agent's.
  'factory.watch_eval': FactoryWatchEval
  // The human runs the project's decide model over each question's recorded set (FactoryWatchEval.question).
  'factory.decide_eval': FactoryWatchEval[]
  // The project's lessons (FactoryLesson), newest first. lesson: the human's verdict on one: approve a proposed one
  // (text: the human's edit of it), reject it, or retire an active one. Never an agent's.
  'factory.lessons': FactoryLesson[]
  'factory.lesson': FactoryLesson
  // A view (ViewSettings) of a workspace (its dir, stage manual) or of a factory item (project and key: at the gate its
  // gate worktree, else its workspace). run builds it again, answered once built (a failure: state failed, log its
  // tail); a build under way is joined. open answers once its serve listens: built first unless its last build is
  // ready; a serve still running is reused. port: a workspace's last (Workspace.port + 9), else one the OS gives.
  'view.run': ViewState
  'view.open': { port: number }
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
  'script.run': ScriptState
  'script.stop': {} // SIGTERM to the group, SIGKILL after 5s
  'script.list': { run: ScriptState[] }
  // The last 1 MB of output (stdout + stderr) of setup (default), teardown or a run script; kept in memory.
  'script.log': { text: string; truncated: boolean }
  // Byte transfer through hostd-owned temp files (<home>/tmp/blob-<token>, wiped when hostd starts), for moves and
  // a message's attachments (session.send, session.create, session.file).
  // read: at most 1 MiB (base64) from offset; the blob is deleted once a read reaches eof. write: appends at
  // offset, which must equal the blob's size; no token starts a new blob. At most MAX_MOVE_BYTES per blob. path: its
  // file on the host (the TUI's ticket edit opens $VISUAL on it there, then reads it back).
  'blob.read': { data: string; eof: boolean }
  'blob.write': { token: string; path: string }
  // The host's archive set (src/archive.ts pulls it): state.db, the agents' transcripts and data, attachments, and paths
  // (the client's extra ones for this host). list snapshots the SQLite ones first; read serves only what the last list
  // named, at most 1 MiB from offset.
  // cut: what the walk could not take (its cap, a dir it could not read): a pull of it is no full copy
  'archive.list': { files: ArchiveFile[]; list: string; roots: string[]; cut?: string }
  'archive.read': { data: string }
  // The hub's archive of its members (dock.json archive to "hub"; client/archive-run.ts in hub.ts), in
  // <home>/archive/<member>: each one's status and that root; now runs a member's pull (or joins the one under way),
  // answered once it ends. A host that is no hub: no members, and now refused.
  'archive.status': { hosts: Record<string, ArchiveStatus>; root: string }
  'archive.now': {}
  // The hub's restore of a member's archive (from) onto another member (to), as a client's (client/archive-restore.ts).
  'archive.restoreTo': {}
  // A restore here of another host's archive (hostd/restore.ts), in two steps. write: a file of it by its wire path
  // (ArchiveFile's), staged in <home>/restore/<stamp>/, appended at offset (0 starts it), the last chunk checked by the
  // whole file's sha256; nothing live is touched. skipped: a path outside the set's roots (an archive's extra paths),
  // not written. restore: marks the stage done (its state.db written, no other stage waiting) and stops hostd; its next
  // start puts every staged file in place, each one replaced moved to <home>/restore/before-<stamp>/, starts held
  // (host.shutdown's hold) and clones the projects and worktrees it lacks. A stage never marked done is dropped then.
  'archive.write': { skipped?: true }
  'archive.restore': {}
  // The transcripts it deleted, of those named: what the archive holds whole, past days, of no chat kept here.
  'archive.clean': { files: number; bytes: number }
  // The kit library (hostd/kit-library.ts), on the kits' source: local, or the hub. list: its folder's kits and
  // kits.json's groups; get: a kit's .ddkit as a blob; put: a .ddkit written as a blob, into the folder (a kit of that
  // name replaced, its groups kept; groups: set them too); assign: its groups ([] none), kept taken off; remove: its
  // file and groups.
  // Each change sends kits {library: true}. Nothing here approves anything.
  // pending: the library moves here from that host (a hub's move, client/kit-sync.ts copyLibrary): till its copy
  // lands, kit-sync drops nothing anywhere.
  'kit.list': { dir: string; kits: LibraryKit[] } & LibraryState
  // get: the ready version (current: the folder's, to edit it; export: the folder's to give away, refused when
  // something in it looks like a key). review: what the folder's version may run, against
  // the ready one; to.exec: what approve takes, the whole version for one an agent made. approve: the folder's version's
  // exec, for every host of the kit (stale when it changed since).
  'kit.get': BlobInfo
  'kit.review': KitReview
  'kit.approve': LibraryKit
  // put's from: pack (a pack, a capture: what looks like a key refuses it) or import (it warns: someone else's kit); as:
  // the kit under that name; dry: nothing written, the blob kept for the put that follows (what it would replace).
  'kit.put': LibraryKit & { warnings?: string[]; replaces?: LibraryKit }
  // capture: a kit from this host's agent dir (kit.capturable lists its skills, agents and commands), as a blob for
  // the source's kit.put; nothing is approved, and a key in it refuses it.
  'kit.capturable': { dir: string; skills: string[]; agents: string[]; commands: string[]; mcp: string[] }
  'kit.capture': BlobInfo
  // The kit editor's marketplaces on this host, for an agent (antigravity and opencode: Claude's): the connected ones,
  // then those of KNOWN_MARKETS (src/marketplaces.ts) and added not, unread. marketplace: one read from its source
  // (a shallow clone into hostd's cache; connected: read from the agent's own copy). capture's market takes a
  // marketplace's skills as files from the same place. marketplace with a source and no name: one the human adds, by
  // the name its marketplace.json gives (the name its CLI registers).
  'kit.marketplaces': { marketplaces: Marketplace[] }
  'kit.marketplace': Marketplace
  'kit.show': KitShow
  'kit.file': { data: string }
  // edit: one new version, all its merges (each capture's token) in it.
  'kit.edit': LibraryKit
  // The MCP server's kit tools (hostd/kit-agent.ts), token as session.peers': refused to a line's or a reviewer's chat,
  // and off the library's host. They never approve, assign or remove. agent_save: a new kit from a folder of the
  // caller's workspace, or (base) a version over the one read; it waits for kit.approve, whatever it runs.
  // groups: each group's name, by id
  'kit.agent_list': {
    dir: string
    kits: LibraryKit[]
    pending?: string
    items: string[]
    groups: Record<GroupId, string>
  }
  'kit.agent_read': { kit: KitShow } | { version: string; text: string }
  'kit.agent_save': LibraryKit
  'kit.assign': {}
  'kit.remove': {}
  // Host groups on the kits' source (protocol/groups.ts), groups.json; made with its main on the first read. put: no id
  // makes a group (its id returned), else changes the one named, its env and MCP servers by name (null: out); delete:
  // refused for main (kind refused), its kits' and entries' assignment to it gone. Each change sends kits {library: true}.
  'group.list': HostGroups
  'group.put': { id: GroupId }
  'group.delete': {}
  // A hub's move (client/hub.ts moveHub, kit-sync.ts moveLibrary), so that the vault is always whole in one place. The
  // rules: hostd/library-marks.ts. pending: this library waits for from's copy of that move (null: the human's fresh start,
  // its kits and vault erased; refused on a frozen one, and kind stale when its marks are not the ones seen). Ops: freeze, on the old source: it moves to from; unfreeze: it
  // serves again; cancel: it waits no more, yet stays no source; lift: its wait undone. state: its id and marks. export:
  // the whole library of a frozen one as a blob (its kits, their ready versions, kits.json, the vault). import: into
  // the one that waits for that very move; done already: nothing. Kind choose, pending and import: kits or secrets are
  // kept here, no copy lands over them. wipe: a frozen one's vault erased once its copy landed, its mark kept.
  // wiped: that library's wipe is done (the new source's wipe list).
  'kit.pending': {}
  'library.state': LibraryState
  'library.export': BlobInfo
  'library.import': {}
  'library.wipe': {}
  'library.wiped': {}
  // A host's kits (hostd/kits.ts), one call at a time. apply: the kit in a blob, checked against version and exec, put in
  // place: a file of the kit's is written, one that left it removed if unchanged; a file not the kit's, edited, or
  // another kit's is left as it is (a conflict). A retry of the same version does nothing new. drop: its files
  // removed as apply would, its instructions gone. resolve: a conflict's path, take (the kit's file) or keep (the disk's),
  // refused (stale) unless disk and kit are the sha256s the human saw ('' for none). A hub's member takes apply and drop
  // only from its hub's connection (kind hub).
  'kit.apply': HostKit
  'kit.drop': {}
  'kit.status': { kits: HostKit[]; group?: GroupId } // group: HostSettings.group, none when unset
  'kit.resolve': HostKit
  // rerun: its tools checked and the missing ones installed again; script: its install.sh run again too. log: the
  // tools' and install.sh's last output here, redacted, its last KIT_LOG bytes; tail: at most that many of
  // its last characters (logTail).
  'kit.rerun': HostKit
  // answer: text and a newline to the kit's run that asks (a tool's, by kind:name, else its install.sh); refused
  // (stale) when nothing of the kit asks now, or it asks a question other than the one at names (KitAsk.at).
  'kit.answer': {}
  // The vault on the kits' source (hostd/vault.ts): secrets and files, each for the groups it names, never archived
  // (a hub's move carries it, with the library).
  // list: no value in it; set: a new entry, or one's value, data or groups, no secret by a reservedSecret name; get: one's
  // value or data (base64), for its route only (kit-sync): the one call that returns a secret's value. take: a file put
  // on a hub's member over the host's own, while that is the sha256 seen there (the human's Replace).
  'vault.list': { entries: VaultEntry[] }
  'vault.set': VaultEntry
  'vault.delete': {}
  'vault.get': { value: string }
  // A host's side. put: a file under $HOME (not in duckdock's own home), 0600 or 0644, at most VAULT_FILE bytes; one
  // there that is not the vault's is refused unless over is its sha256 (the human's Replace). drop: the vault's file, if it is still the sha256 it put.
  // secrets: the host's shared layer, whole, in one write: a name not there goes, null leaves it as it is (the source
  // has the entry but lost its value). The host's own value of a name acts over it.
  // state: what the host has of these secrets (the shared layer's) and files (sha256s; kept: the human chose the
  // host's own), and every one the vault put here (owned). keep: the host's own file stays, while it is the sha256 seen.
  'vault.secrets': {}
  'vault.take': {}
  'vault.put': {}
  'vault.drop': {}
  'vault.state': VaultHostState
  'vault.keep': {}
  'kit.log': { text: string }
  // The host's one queue (hostd/host-ops.ts): tool installs and updates, and kit runs (kit.apply, kit.rerun), one at a
  // time in order. install: a tool's install, or with up its update the way it was installed (hostd reads ToolStatus.via
  // itself), hidden; its key is the tool's, and one queued or running is returned, never run twice. ops: those queued
  // or running and the last finished ones (in memory: a restart forgets them), oldest first. opLog: an op's output,
  // redacted, its last KIT_LOG bytes. opDrop: a finished op gone.
  // terminal: the install or update in the human's terminal (sudo's password and installer prompts work there), queued
  // at the head, after the op running now; it resolves once the op starts (state terminal), with the terminal's argv
  // and the run's id. The op holds the queue till terminalDone gives that run's exit (or for TERMINAL_MS at most):
  // hostd reads its PATH again and the tool (installResult), checks updates again after an update, and ends the op.
  'tool.install': { key: string }
  'tool.terminal': { key: string; run: string; argv: string[] }
  'tool.terminalDone': { state: 'ok' | 'missing' | 'failed' }
  'host.ops': HostOp[]
  'host.opLog': { text: string }
  'host.opDrop': {}
}
export type Method = keyof Methods
// All a client hostd started itself (an agent, its shell, a script; hostd/peer.ts) may call: its chat's MCP token
// methods. Anything else speaks for the user (send, approve, deliver, enqueue, trust...), so an agent in bypass can
// neither approve its own work nor talk to another chat as the user: what these let an agent put on the line
// (factory.propose, factory.submit) waits for the user's go (or the owner's auto rule), and what it puts in a subchat
// (session.start, session.tell) stays in the human's bounds (SpawnBounds).
export const AGENT_METHODS: readonly Method[] = [
  'mcp.relay',
  'session.peers',
  'board.post',
  'board.read',
  'channel.create',
  'channel.invite',
  'channel.leave',
  'session.start',
  'session.tell',
  'session.close',
  'session.options',
  'session.read',
  'session.wait',
  'session.subagent',
  'session.review',
  'session.review_read',
  'artifact.publish',
  'artifact.threads_of',
  'artifact.reply',
  'kit.agent_list',
  'kit.agent_read',
  'kit.agent_save',
  'factory.submit',
  'tracker.call',
  'factory.verdict',
  'factory.propose',
  'factory.result',
  'factory.ask',
  'factory.already',
  'factory.role_answer',
  'factory.dispute_open',
  'factory.accept_verdict',
  'factory.decide',
  'factory.revise',
]
// What a second run would do again (a chat, a send, a script, a pull, a factory move). Their params take rid, the
// client's uuid for one call: hostd runs a rid once and keeps it the host's retentionDays (hostd/once.ts), and a client
// that lost the answer sends it again with the same rid (client/conn.ts). A retry gets the first run's result for
// ONCE_MS, kind done after, and runs again once the row is gone; kind unknown if that run was cut before its end (a
// hostd restart). The agents' token methods (board.post,
// session.start, session.review, factory.decide, factory.revise) take it too, though the MCP server sends none: an
// agent's repeat is a new call. An agent's ticket_create and ticket_comment carry their own rid (hostd/trackers.ts).
export const ONCE: readonly Method[] = [
  'session.create',
  'session.fork',
  'session.return',
  'session.import',
  'session.send',
  'session.queue',
  'session.resumeLimit',
  'session.shell',
  'session.deliver',
  'session.compact',
  'board.post',
  'board.say',
  'channel.create',
  'session.start',
  'session.tell',
  'session.review',
  'workspace.create',
  'workspace.review',
  'script.run',
  'workspace.git',
  'factory.enqueue',
  'factory.gate',
  'factory.resolve',
  'factory.accept',
  'factory.answer',
  'factory.dispute',
  'factory.decide',
  'factory.confirm',
  'factory.revise',
  'factory.stop',
  'factory.escape',
  'factory.settle',
  'factory.release_signoff',
  'factory.release',
]
// A project's git remote unless project.setRemote names another (Project.remote).
export const DEFAULT_REMOTE = 'origin'
export const ONCE_MS = 30 * 86_400_000
// The host settings' retentionDays when unset: off, everything kept (the human, 2026-11-23). A number: a ONCE row and an
// untouched chat's events go after it (hostd/server.ts).
export const RETENTION_DAYS: number | 'off' = 'off'
// What a paired device (`duckdock serve --remote`, a phone over the tailnet) may not call; serve refuses it before hostd
// sees it (the human, 2026-11-25: the phone is a control panel, as the app). Its serve ops: REMOTE_DENIED_OPS (wire.ts).
export const REMOTE_DENIED: ReadonlySet<Method> = new Set<Method>([
  // The dock client's own roles: the hub, the MCP and tracker relays, kit sync's routes (the Mac's kitSyncClient), the
  // archive's pulls and restores (the Mac's or the hub's runner), the dock's layer and labs, the keepalive.
  'hub.set',
  'hub.join',
  'hub.leave',
  'hub.drop',
  'host.forget',
  'hub.answer',
  'board.relay',
  'hub.enqueue',
  'hub.move',
  'hub.resolve',
  'hub.lines',
  'mcp.offer',
  'mcp.answer',
  'mcp.relay',
  'tracker.offer',
  'tracker.answer',
  'tracker.call',
  'tracker.sync',
  'kit.apply',
  'kit.drop',
  'vault.put',
  'vault.take',
  'vault.secrets',
  'vault.drop',
  'library.export',
  'library.import',
  'library.wipe',
  'library.wiped',
  'kit.pending', // its fresh start erases a vault too
  'archive.write',
  'archive.restore',
  'archive.restoreTo',
  'archive.clean',
  'archive.now',
  'settings.dock',
  'settings.labs',
  'settings.group',
  'pong',
  // Secret values never reach a device: the vault's value, a host's state.db (archive.read serves it). Nor does a
  // device delete a vault entry: it replaces a secret's value alone.
  'vault.get',
  'vault.delete',
  'archive.list',
  'archive.read',
  // No terminal on a device (but term.kill with its terminals on: REMOTE_TERM, wire.ts): a shell, nor a tool's install held for one (its queue would wait for no terminal).
  'session.shell',
  'term.attach',
  'term.kill',
  'tool.terminal',
  'tool.terminalDone',
])
export type Params<M extends Method> = ParamsOf[M]
export type Result<M extends Method> = Methods[M]

// Server -> client notifications. A client more than 16 MB behind in reading is disconnected; it
// reconnects and resyncs.
export interface Notifications {
  event: SessionEvent
  session: Session // any change to a session row (status, title, agentSessionId)
  removed: { session: SessionId }
  project: Project // added, or its trustMode / trustColor changed
  projectRemoved: { project: ProjectId }
  workspace: Workspace // created, or its setup state changed
  workspaceRemoved: { workspace: WorkspaceId }
  // Workspace setup state changes arrive as workspace notifications.
  script: { workspace: WorkspaceId; name: string; chunk: string } // output, redacted, whole lines where possible, batched ~50ms
  // A running session.shell's or tool call's (by id) output so far, to the session's subscribers: its tail (OUTPUT_LINES,
  // OUTPUT_TAIL; a line redrawn by \r as it shows last), redacted, whole lines where possible, at most every ~250 ms.
  // Not logged: the shell_end / tool_result is the record, and clients drop the tail with it.
  output: { session: SessionId; id: string; tail: string }
  // A tool call the agent is still writing (opencode streams its input; others send calls whole), to the session's
  // subscribers. Not logged: its tool_call follows; clients drop it then or at the turn's end.
  pending: { session: SessionId; id: string; name: string }
  // A block the agent is still writing (AdapterEvent delta), to the chat's subscribers, redacted, at most every ~100 ms:
  // chunk is its text from offset at on. A client appends a chunk only at its copy's end (at equals it); full, its
  // first, after a retry and then every ~2 s, is the block's whole text (its tail when long, redacted again, so at may
  // be below 0): a client replaces its copy and ends it at at plus the chunk's length. parent: a sub-agent's block (its
  // call's id). Not logged: its assistant_text or thinking (of the same parent) follows, and clients drop the block
  // then or at the turn's end.
  live: { session: SessionId; id: string; kind: LiveKind; at: number; chunk: string; full?: true; parent?: string }
  scriptExit: { workspace: WorkspaceId; name: string; code: number | null; startedAt?: number; endedAt?: number } // hostd's clock
  usage: { agent: AgentKind; usage: AgentUsage } // the cached agent.usage after a live update
  login: { id: string; ok: boolean; error?: string } // an agent.login's end, to every client
  // A view's build ended (ready or failed), to every client. ws: the workspace whose tab row shows it (a card's own;
  // null: a card without one).
  view: { at: ViewAt; v: ViewState; ws: WorkspaceId | null }
  notice: { workspace: WorkspaceId; text: string } // what hostd did not do on its own, and why (autoArchiveOnMerge)
  // The project's part of factory.list changed (hostd compares after every factory.* call and every 2 s): read it again.
  factory: { project: ProjectId }
  // To one connection that called tracker.offer: run op with the client's trackers, answer with tracker.answer.
  // trusted: the chat's project file is trusted (writes are refused otherwise). rid: an agent's create's or comment's
  // (its chat's id and tracker.call's rid), the same on its retry.
  'tracker.ask': { id: string; op: TrackerOp; args: TrackerArgs; trusted: boolean; rid?: string }
  member: { hub: HubEpoch | null } // this host took a hub's join, or its leave (host.info member)
  hub: { members: string[] } // hub.set changed this host's members (none: no longer a hub)
  trees: { pending: boolean } // a restore's worktrees: not all back (host.info trees), or all back now
  'hub.lines': HubLines // the hub's view changed (a tick, hub.enqueue, hub.move)
  // To the hub's connection (the one whose hub.join this host took): its claim on key of origin, in epoch, before a
  // put; answer with hub.answer, the same answer for the same id. rid: the hub's factory.enqueue's whose put it is.
  // drop: a claim this host holds whose put failed (no item): the key free of it, placed by no one.
  // handle (DD-237): chat's handle in origin, key the one it wants (hub-policy.ts handleOf); granted with the handle it
  // holds now, key if free, else the hub's pick by ws's breed. fixed: a rename's, refused (kind refused) if held.
  // gone: when the chat left (archived or removed), its handle held a week after.
  'hub.ask':
    | { id: string; op: 'claim' | 'drop'; origin: string; key: string; epoch: number; rid?: string }
    | {
        id: string
        op: 'handle'
        origin: string
        key: string
        epoch: number
        chat: SessionId
        ws: string
        aliases: string[]
        fixed?: true
        gone?: number
      }
  // To the hub's connection: a post of this host's project of origin (not a channel's), written or hidden, for the
  // hub to relay to the other members of origin (board.relay). Sent from the outbox: again after a lost connection.
  'hub.post': { origin: string; epoch: number; post: RelayPost; chat?: RelayChat }
  // To the newest connection that offered server for origin: run method with params there for a chat of that git
  // origin, answer with mcp.answer.
  'mcp.ask': { id: string; server: string; method: 'tools/list' | 'tools/call'; params: unknown; origin: string }
  // To every connection each ALIVE.pingMs: answer with pong {n}.
  ping: { n: number }
  // library: the kit library changed (hostd/kit-library.ts; kit-sync follows it); else this host's kits did.
  kits: { library: boolean }
  hostOps: { ops: HostOp[] } // the host's queue (host.ops) after any op's change
  load: { load: HostLoad } // each LOAD_EVERY_MS, to the connections that asked (host.load)
  post: Post & { new?: true } // a board post: new on its first broadcast (written); again when it wakes, hides, shows
  channel: Channel // a private channel made, its members changed, closed
}

// Liveness of a connection to hostd (and serve's UI socket): hostd pings every pingMs; a side that hears no line from
// the other for deadMs closes it, as a hung peer would never close it itself. Mutable for tests.
export const ALIVE = { pingMs: 15_000, deadMs: 45_000 }

export type RpcRequest = { id: number; method: string; params: unknown }
export type RpcResponse = {
  id: number
  result?: unknown
  error?: { code: number; message: string; kind?: ErrorKind; host?: string }
}

// What an error is, for code that acts on it; its message is for the human only. hostd throws a HostError, the wire
// carries its kind (RpcResponse, serve's FromServe), each transport rejects with a HostError again.
// busy: the workspace's tree is in use (a turn, task, shell or script); force goes ahead anyway.
// dirty: workspace.switch found uncommitted changes; force checkpoints them.
// bundle: workspace.import's bundle builds on commits the host lacks; a full export goes through.
// diverged: workspace.import's branch has commits the moved one lacks; onDiverged decides.
// unknown_method: hostd has no such method (an older build).
// disconnected: the client's connection to the host is down (set by the transport); a call may have run or not.
// refused: serve --remote does not allow it from a paired device.
// hub: a call of a hub this member has not joined, or not in its epoch (an old hub, after the member's hub moved);
// or a put of a tracker key the member's hub did not answer (none connected, silent, its origin not active yet).
// claimed: the hub gave the key's claim to another host (HostError.host names it), or holds it while it moves.
// started: factory.release of an item that started: it stays where it is.
// unknown: a write was sent and no answer came (a silent or closed peer): it may have run or not, so it is not sent
// to another; the same call asked again gets that one's late answer, if any. A ONCE call's retry gets it too when its
// first run was cut before its end (hostd/once.ts).
// choose: a library's move to a host that holds kits or secrets: its source does too (the human starts again on one),
// or does not answer (host names it, or 'unknown'; the human confirms).
// done: a ONCE call's retry whose first run ended past ONCE_MS, its row still kept: it ran, its result is gone; nothing
// runs.
export type ErrorKind =
  | 'busy'
  | 'dirty'
  | 'bundle'
  | 'diverged'
  | 'unknown_method'
  | 'disconnected'
  | 'refused'
  | 'hub'
  | 'claimed'
  | 'started'
  | 'unknown'
  | 'done'
  | 'choose'
  // the state the call was made on changed since it was shown (settings.approveOrigin's origin; a factory key's edit that
  // another write made unsafe: keyMoved; a plan's hand-off whose plan no longer waits, or whose chat is not the one its
  // hand-off made: handOffOk)
  | 'stale'
  // a settings or secrets file that does not read (hostd's secrets.json): nothing starts from it till it reads
  | 'settings'
  // what the call names is there, its value not (a vault secret indexed without one)
  | 'absent'
  // the host's gh is missing or not logged in
  | 'gh'
  // a private channel refused it: a judge called in, a tag of a chat not in it, the human posting uncalled
  | 'channel'
  // this machine's dock.json is a moved panel's copy: the shared list (dock.json, the vault) is not changed from here
  | 'copy'
// host: kind claimed's holder; kind choose's source that does not answer (moveHub's own goes on), none: both hold
// (the wire carries it).
export class HostError extends Error {
  kind: ErrorKind
  host?: string
  constructor(kind: ErrorKind, message: string, host?: string) {
    super(message)
    this.kind = kind
    if (host) this.host = host
  }
}
// By the field, not instanceof: a second bundle's HostError is still one.
export const isKind = (e: unknown, kind: ErrorKind) => e instanceof Error && 'kind' in e && e.kind === kind
// The source that did not answer, of a hub move's refusal that the human may confirm (client/hub.ts moveHub).
export const silentSource = (e: unknown) =>
  isKind(e, 'choose') && e instanceof Error && 'host' in e && typeof e.host === 'string' ? e.host : null
// A JSON-RPC reply's error as each transport rejects with it.
export const rpcError = (e: { message: string; kind?: ErrorKind; host?: string }) =>
  e.kind ? new HostError(e.kind, e.message, e.host) : new Error(e.message)
