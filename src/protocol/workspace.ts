// Projects, workspaces, their setup and status, and secret references. Free of zod and node imports: the app bundles it.
import type { WorkspaceTicket } from '../params-base-schema.ts'
import type { ProjectId, SessionId, WorkspaceId } from '../params-schema.ts'
import type { HostSettings, ProjectSettings } from '../settings-schema.ts'
import type { AgentKind, WorkspaceMode } from './base.ts'
import type { ViewState } from './board.ts'
import type { ForgeInfo } from './forge.ts'
import type { ProgramStatus } from './osc-status.ts'
import { SECRET_REF } from './secret-ref.ts'
import { originKey } from './session.ts'
import type { SessionStatus } from './turn.ts'

// Project.layout: what the sidebar lists under a project, its chats or its workspaces. set: the effective setting
// (ProjectSettings.layout); unset, a git project's are workspaces, a folder's chats. hostd's and the mock's.
export const LAYOUTS = ['chats', 'workspaces'] as const
export type ProjectLayout = (typeof LAYOUTS)[number]
export const layoutOf = (git: boolean, set?: ProjectLayout): ProjectLayout => set ?? (git ? 'workspaces' : 'chats')
// A path on one host the user added. git: the path is a git repo root (worktrees allowed).
export interface Project {
  id: ProjectId
  path: string // realpath, unique per host
  name: string
  git: boolean
  createdAt: number
  trustMode: TrustMode
  // green: trusted mode, or ask with the file approved; yellow: ask with the file not (or no longer)
  // approved; red: unsafe; grey: no project file. Recomputed when hostd next reads the file
  // (settings.get, chat start, workspace.create); a change is sent as a project notification.
  trustColor: 'green' | 'yellow' | 'red' | 'grey'
  origin: string | null // git origin URL, credentials stripped; null: none or not git
  // The origin the human approved for this copy (hostd's settings.approvedOrigin): its tracker scope, MCP servers, hub
  // placing and clones follow it; origin is for display. Differs from origin's repository while SettingsView.originChanged.
  approvedOrigin: string | null
  // The git remote this copy fetches, pushes and opens PRs on, and whose URL is its origin (project.setRemote);
  // absent: origin.
  remote?: string
  forge?: ForgeInfo // the approved origin's forge (hostd's forges.ts); absent: a local origin
  layout: ProjectLayout // hostd's layoutOf of the gated layers' layout, as views; a change is sent as a project notification
  views?: string[] // its views' names (ProjectSettings.views), as the gated layers give them; absent: none
  subchats?: true // ProjectSettings.subchats as the gated layers give it: a chats layout nests subchats under their parent
  // ProjectSettings.feed as the gated layers give it: false, its chats are out of the feed
  feed?: false
  boardYou?: number // board posts tagging @human since the human last opened the board (board.seen); absent: none
  rank?: number // its place among the host's projects as the human dragged them (project.order); absent: after those, by creation
}
// How the project file is gated. ask (default): applies once the user approved this exact content
// (settings.trust). trusted: applies as is, edits included; a file that fails validation blocks
// workspace creation and chat starts. unsafe: ignored entirely (branchPrefix too), and chats default
// to permission "ask" whatever the agent's defaultPermission.
// In this order wherever they are listed (the human, 2026-11-30).
export const TRUST_MODES = ['trusted', 'ask', 'unsafe'] as const
export type TrustMode = (typeof TRUST_MODES)[number]

// Where chats run. A project has any number of worktree workspaces and at most one folder
// workspace (dir = the project path itself).
export type { WorkspaceTicket }
export function sameTicket(a: WorkspaceTicket | null | undefined, b: WorkspaceTicket | null | undefined) {
  return a?.tracker === b?.tracker && a?.key === b?.key
}
export interface Workspace {
  ticket?: WorkspaceTicket | null // absent on hostd before 0.10.0, null when detached
  id: WorkspaceId
  projectId: ProjectId
  name: string
  // workspace.rename's, else its first titled chat's while name is the default (a duck name, optionally -N, or the id on older workspaces). Absent: show name.
  label?: string
  repoPath: string // the project path
  dir: string // where the agents run
  mode: WorkspaceMode
  parent?: WorkspaceId // a task's worktree: the task, which holds the chats and is archived, restored and removed whole
  branch: string | null // checked out in dir as hostd last looked (a turn's end, workspace.list/status); a duck worktree's placeholder may be renamed once, see session.rename
  // Its own base is where HEAD left this branch, computed each time (workspace.diff): a PR's base for one made from or
  // switched to a PR, else the project path's branch a new one was cut from; null (an adopted branch, older rows): the
  // repo's default (origin/HEAD, else main or master, else the project path's branch).
  baseBranch: string | null
  port?: number // first of 10 consecutive ports (DUCKDOCK_PORT..+9) reserved for its scripts
  setup?: SetupState // absent: no setup script ran (folder workspace, none set, or project file not trusted)
  createdAt?: number // hostd's clock (ms); a merged PR on its branch before this is an earlier workspace's. Absent: older rows.
  archivedAt?: number // workspace.archive: worktree deleted, branch and chats kept, no port; workspace.restore undoes it
  feedOff?: true // board.workspaceOff: its chats are out of the feed
  rank?: number // its place among the project's workspaces as the human dragged them (workspace.order); absent: after those
  movedFrom?: { host: string; workspace: WorkspaceId } // created by workspace.import; host: the client's name for it
  movedTo?: { host: string; workspace: WorkspaceId } // archived by a move to there; workspace.restore drops it
  running?: number // run scripts going now (hostd's memory, not setup or teardown); absent: none
  // Its run scripts' own word on their state (OSC 7501, osc-status.ts), by name; this hostd run's. working and blocked
  // end with the script, done and error stay till its next run. Absent: none said one.
  scriptStatus?: Record<string, ProgramStatus>
  // Lines of workspace.diff's default view (the whole branch, uncommitted and untracked too), as of hostd's last look:
  // its start, a create, restore or switch, a revert, a fetch, a chat's turn end, and every 2 min. Absent outside git, archived.
  // ahead: commits since its own base (WorkspaceStatus.ahead), 0 on the base branch itself.
  diff?: { added: number; removed: number; ahead: number }
  review?: { session: SessionId; round: number; pass: boolean | null } // its latest review round (workspace.review): the reviewed chat's
  views?: ViewState[] // the last builds of views in its dir, this hostd run's (building while one runs); absent: none ran
}
// The repositories that a task in folder can take: the host's git projects under its path, none inside another.
export function taskRepos<P extends Pick<Project, 'path' | 'git'>>(
  folder: Pick<Project, 'path' | 'git'>,
  projects: P[],
) {
  if (folder.git) return []
  const under = projects.filter((x) => x.git && x.path.startsWith(`${folder.path}/`))
  return under.filter((x) => !under.some((y) => x.path.startsWith(`${y.path}/`)))
}
// The repository of folder that takes each worktree of a moved task (its path in the task, its origin): one of the same
// origin, first at the same path; without an origin, the one at that path that has none either. Each takes one.
export function landRepos<P extends Pick<Project, 'path' | 'git' | 'approvedOrigin'>>(
  folder: Pick<Project, 'path' | 'git'>,
  projects: P[],
  trees: { path: string; origin: string | null }[],
): (P | undefined)[] {
  const left = new Set(taskRepos(folder, projects)),
    of = (o: string | null) => (o ? originKey(o) : null)
  const take = (t: (typeof trees)[number], at: boolean) => {
    const x = [...left].find(
      (p) => of(p.approvedOrigin) === of(t.origin) && (at ? p.path === `${folder.path}/${t.path}` : !!t.origin),
    )
    if (x) left.delete(x)
    return x
  }
  const same = trees.map((t) => take(t, true))
  return trees.map((t, i) => same[i] ?? take(t, false))
}
// code: exit code; null when killed, failed to start, or interrupted by a hostd restart.
export interface SetupState {
  state: 'running' | 'ok' | 'failed'
  code?: number | null
}
// startedAt/endedAt: hostd's clock (ms), of the last run since hostd started.
export interface ScriptState {
  name: string
  title?: string // display name; name stays the key
  command: string
  default: boolean
  running: boolean
  code?: number | null // last exit, once one ran
  startedAt?: number
  endedAt?: number
}

export interface WorkspaceStatus {
  branch: string | null // checked out in dir now
  baseBranch: string | null // the workspace's base branch (Workspace.baseBranch, the default resolved); null when baseSha is
  baseSha: string | null // where HEAD left baseBranch now, the nearer of its local and origin copies (workspace.diff's own base); null on baseBranch itself, outside git
  ahead: number | null // commits since baseSha; null when it is
  behind: number | null // baseBranch's (origin's copy first) not in HEAD
  dirty: number | null // changed + untracked paths; null outside git
  sessions: { id: SessionId; agent: AgentKind; title: string; status: SessionStatus; costUsd: number }[]
  origin?: string | null // the project's origin URL, credentials stripped; null: none
  // Against the branch's upstream as of the last fetch (git's own refs; workspace.git fetch moves them). upstream: its
  // name (origin/x); null: none set (push publishes the branch). Absent outside git, detached.
  upstream?: string | null
  sync?: { ahead: number; behind: number } | null // null: no upstream, or it is gone on the remote
  fetchedAt?: number | null // hostd's clock (ms), the repo's last fetch by anyone; null: never
  head?: { sha: string; subject: string; at: number } | null // the commit checked out; at: committer time (ms)
  op?: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null // under way in dir; workspace.git abort ends it
  conflicts?: string[] // unmerged paths, at most 200
}

// The ${secret:NAME} names env values of these settings use: host, every agent's, project and local layers.
export const secretNames = (s: Pick<HostSettings & ProjectSettings, 'env' | 'agents'>): string[] =>
  [
    ...new Set(
      [s.env, ...Object.values(s.agents ?? {}).map((a) => a?.env)]
        .flatMap((e) => Object.values(e ?? {}))
        .flatMap((v) => [...String(v).matchAll(SECRET_REF)].map((m) => m[1]!)),
    ),
  ].sort()
