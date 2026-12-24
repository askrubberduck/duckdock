// JSON-RPC methods of the workspace domain: name -> result (rpc.ts Methods).
import type { BlobInfo, DiffAt, MovedTree, MoveMeta, TaskMeta } from '../params-schema.ts'
import type { Artifact, ArtifactThread, FileContent } from './artifact.ts'
import type { AgentKind } from './base.ts'
import type { PrDetail, PullRequest } from './pr.ts'
import type { SandboxBuild, SandboxEngineState, SandboxRow } from './sandbox.ts'
import type { ChatKind, DiffCommit, DiffSides, DiffStat, Review, Session } from './session.ts'
import type { Project, ScriptState, Workspace, WorkspaceStatus } from './workspace.ts'

// project.create's new repository, or why the forge refused it.
type RepoMade = { url: string } | { error: string }
export interface WorkspaceMethods {
  // Returns the existing project when the path is already added. A leading ~ is hostd's home.
  'project.add': Project
  'project.list': Project[]
  // Git projects whose origin is the same repo as origin (scp, ssh and https forms alike; .git and credentials ignored).
  'project.match': Project[]
  // `git clone url path` with the host env (credentials of this host), then project.add. path must not exist. A url
  // of GitHub's owner/repo form (ghShorthand) clones by `gh repo clone`. A failed clone leaves no folder.
  'project.clone': Project
  // A new git project parent/name: one empty commit on main, then project.add. With forge, a private owner/name is
  // created on that forge and pushed, refused before any write when it exists. A failed forge step keeps the project
  // and answers repo.error; a failed git step leaves no folder. Refused without git user.name and user.email.
  'project.create': { project: Project; repo?: RepoMade }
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
  // A project's workspaces in the order the human dragged them: ids get their index as rank, the project's rest lose theirs.
  'workspace.order': {}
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
  // task (a project that is a plain folder): a folder of its own with a worktree of each of repos (taskRepos), all on
  // <branchPrefix><name>; all of them or none. name defaults to a duck species free in every one. Its chats run in the
  // folder. A worktree of it takes no chat, switch, move, archive, restore or remove of its own.
  'workspace.create': Workspace & { existing?: true }
  'workspace.list': Workspace[]
  // Sets Workspace.label (as session.rename's title); the name and branch stay.
  'workspace.setTicket': Workspace
  'workspace.rename': Workspace
  // Removes its chats; worktree: also the worktree, checkpoints and the branch workspace.create made (renamed or not). Archived ones too.
  // undoImport (a move's rollback): a branch workspace.import created here is deleted, one it moved goes back to its
  // old tip; known only until hostd restarts.
  // Refused while a chat works, awaits approval or runs in its agent's own TUI, or a script or a terminal's program
  // runs, unless force, which ends them (a program started in a terminal after that check ends too); uncommitted work is saved to
  // refs/duckdock-checkpoints/removed-<id> first (kept).
  'workspace.remove': {}
  // Worktree or task (each of its worktrees; its folder stays). Stops its chats' agents and its scripts, saves uncommitted work (untracked files too) to
  // refs/duckdock-checkpoints/archive-<id>, runs teardown, deletes the worktree and frees its ports. The branch
  // and chats stay: chats can be read, not sent to; scripts don't run. Refused as workspace.remove is, unless force; and
  // during a merge or rebase.
  // expectTree + expectHead (a move's last step, from its export): refused before anything changes unless the tree as
  // it is now (tracked + untracked) and HEAD are still those, and expectSeqs: no chat got events past these (or is new).
  // expectTrees: a task's, by its worktrees' ids, each checked so. movedTo: kept on the row until restore.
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
  // missed: the chats of an @<name> that did not take it, each with why.
  'artifact.comment': ArtifactThread & { missed?: string[] }
  // The human closes a thread, or opens it again (open).
  'artifact.resolve': ArtifactThread
  'workspace.status': WorkspaceStatus
  // A git client's sync, in dir with this host's credentials, never prompting (60 s each); then the status. fetch:
  // origin, pruned. pull: git pull as the repo configures it, no editor; a conflict leaves the merge or rebase under
  // way (status op, conflicts). push: to the upstream; with none, publishes the branch to origin and sets it; never
  // forced. abort: the merge, rebase, cherry-pick or revert under way. pull and abort are refused while the workspace
  // is busy (as workspace.revert); pull also mid op, and outside a branch.
  // stackRebase: this workspace's own layer of a stack moved onto onto (the layer below, or the trunk): fetched, its
  // own commits since it left from (default onto; the branch it was based on before) replayed with rebase --onto, then
  // pushed with a lease on the upstream commit just fetched. Refused with uncommitted changes, merge commits in the
  // layer, or upstream commits the branch lacks. A failure other than a conflict aborts the rebase. stackContinue: the
  // rebase under way continued once its conflicted or staged files hold no conflict marker line that neither side of
  // the replayed commit holds as text. A rebase that stackRebase started is then pushed; refused when the upstream moved past the branch it
  // started from. Any other rebase (an agent's, a pull's) is only continued. A conflict leaves the rebase under way, as pull
  // does. Both are refused while busy, as pull. check (stackRebase only): fetched, then each of its refusals, and no
  // rebase or push.
  'workspace.git': WorkspaceStatus
  // One agent's own stored conversations whose cwd is the workspace's dir, newest first, less those a chat on this host
  // holds (a removed chat's comes back here); an agent with none to list, or that cannot be asked, gives []. At most
  // 100. One call per agent: codex's list can take seconds, claude's should not wait for it. kind: the removed chat's (ChatKind); one no chat held is the human's ('chat'). session.import with
  // workspace takes one back.
  'workspace.history': { agent: AgentKind; agentSessionId: string; title: string; at: number; kind: ChatKind }[]
  // A move's first step (worktree only). Refused when archived, on a detached HEAD, while a chat works or awaits
  // approval, or what workspace.archive would end in a terminal runs (the move's last step archives it), or a script
  // runs, and during a merge or rebase. Stops its chats' agents, saves the tree (tracked and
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
  // workspace.export of a task (mode task) and its import: each worktree as one of those, the chats the task's. path
  // is the worktree's folder in the task's. What the task's folder holds outside its repositories does not go.
  'workspace.exportTask': { trees: MovedTree[]; chats: BlobInfo; meta: TaskMeta }
  // project is a plain folder here with a repository for each of trees (landRepos); refused, before anything changes,
  // when one has none. All of it or nothing: a tree that fails takes the others back. An archived task of project that
  // meta.movedFrom names is revived when each worktree of it came with this one.
  'workspace.importTask': Workspace & { revived?: true }
  // The project's open PRs (at most 100) and its 20 latest merged ones, from `gh` on the host (its own login, or
  // GH_TOKEN in the host env). Cached 60 s per project; refresh skips the cache. A failure (gh missing, not logged
  // in, not a GitHub repo) returns error and no prs.
  'pr.list': { prs: PullRequest[]; error?: string; fetchedAt: number }
  // One PR in full (PrDetail), from `gh pr view` and its review threads from `gh api graphql`. Cached as pr.list; a
  // failure returns error. A check rerun (pr.rerun) reads pending until GitHub starts its new attempt.
  'pr.view': PrDetail
  // `gh pr edit`: the PR's title, body or base branch. The PR edits below drop the caches as pr.ready.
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
  // `gh stack merge --squash`: each open layer of the PR's stack up to it, squash-merged in one go (GitHub merges all
  // or none). Drops the caches as pr.ready.
  'pr.mergeStack': Record<string, never>
  // A GitHub Actions check's log tail, by its check url (…/actions/runs/<run>[/job/<job>]): the last lines of `gh run
  // view --log-failed`; all: of its whole log (`--log`), more lines. number: its PR; any other url than a CI job of it
  // (isPrJob), or no log, throws. No number: a client before 0.11.0, its PR one that pr.view has read here.
  'pr.checkLog': { tail: string }
  // `gh run rerun`: a GitHub Actions check run again, by its url (isPrJob: its job, or its whole run's failed jobs); no url:
  // the failed jobs of every run among the PR's failed checks. Drops the caches as pr.ready.
  'pr.rerun': Record<string, never>
  // The MCP server's artifact_publish: a file of the caller's workspace, checked as workspace.read checks it, goes
  // on the caller's chat as an artifact event.
  'artifact.publish': {}
  // The MCP server's open_url and `duckdock open` (BROWSER): an open_ask event on the caller's chat. It opens
  // nothing; the human's click on its card does, by the Links setting.
  'url.ask': {}
  // The MCP server's artifact_threads: the open threads of the caller's workspace (path: one file's).
  // workspace: its name, when it is another one's than the caller's.
  'artifact.threads_of': (ArtifactThread & { workspace?: string })[]
  // The MCP server's artifact_reply: the agent's answer in a thread of its own chat; resolve closes it.
  'artifact.reply': ArtifactThread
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
  // The MCP server's sandbox_run (Params take, fresh): a command in the sandbox of the caller's workspace. preparing: the
  // sandbox is not ready yet and goes on being made, the command did not run. timeout, stopped: it was ended, code null.
  // output: its last 64 KB, stdout and stderr. taken: the files now in the workspace; refused: why one is not.
  'sandbox.run': {
    // preparing, waiting: the command did not run. waiting: another one holds the sandbox, or max of them run
    state: 'done' | 'timeout' | 'stopped' | 'preparing' | 'waiting'
    code: number | null
    output: string
    taken?: string[]
    refused?: string[]
    // files that are not in there as they are here, for their names say a secret: up to 20 paths
    held?: string[]
  }
  // The host's sandboxes: its engine (none while they are off), how many may run at one time, each one that is there.
  // refresh: ask the engine again, not the minute's cache.
  // builds: the projects whose shared image is made now, each in a container of its own on top of max.
  'sandbox.list': { engine?: SandboxEngineState; max: number; boxes: SandboxRow[]; builds: SandboxBuild[] }
  'sandbox.drop': {} // a workspace's: its command ends, its files go; the next sandbox_run makes a new one
  'script.log': { text: string; truncated: boolean }
}
