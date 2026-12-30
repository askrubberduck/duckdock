// A task (Workspace.mode "task") as the app and the TUI show it: its repositories, each a worktree of its own
// (Workspace.parent) that has no row outside the task, and what their PRs add up to.
import { t } from '../i18n/index.ts'
import { landRepos, taskRepos, type Project, type ProjectId, type PullRequest, type Workspace } from '../protocol.ts'
import type { GhRole } from './look.ts'
import { prOf } from './prs/prs.ts'
import { peekPrs } from './scope.ts'
import type { Client, HostState } from './types.ts'

// Whether a workspace's row has a changes view: a git one's, and a task's (its chat's turns over its repositories).
export const hasChanges = (p: Pick<Project, 'git'>, w?: Pick<Workspace, 'mode'>) => p.git || w?.mode === 'task'
// path: the repository's folder in the task's, as its chats name it ("api", "services/web").
export type TaskRepo = { w: Workspace; path: string; pr?: PullRequest }
type Trees = Pick<HostState, 'name' | 'workspaces'>
export const taskTrees = (h: Trees, task: Workspace): TaskRepo[] =>
  h.workspaces
    .filter((w) => w.parent === task.id)
    .map((w) => {
      const pr = prOf(peekPrs(h.name, w.projectId)?.prs ?? [], w.branch, w.createdAt)
      return { w, path: w.dir.slice(task.dir.length + 1), ...(pr && { pr }) }
    })
// A path of the task's folder as its repository's own; undefined: in none (the task's root).
export function inTree(trees: TaskRepo[], path: string) {
  const at = trees.find((x) => path.startsWith(`${x.path}/`))
  return at && { at, path: path.slice(at.path.length + 1) }
}
// A task's row badge: how many of its PRs are merged, purple from the first one; undefined: no PR yet.
export function mergedSum(trees: TaskRepo[]) {
  const prs = trees.flatMap((x) => x.pr ?? []),
    n = prs.filter((p) => p.state === 'merged').length
  const role: GhRole = n ? 'gh-done' : 'gh-neutral'
  return prs.length ? { text: t('task.merged', { n, of: prs.length }), role } : undefined
}
// The panel's head: how many repositories have a PR, and the open PRs' checks as one (the worst); no checks: undefined.
export function checksSum(trees: TaskRepo[]) {
  const open = trees.flatMap((x) => (x.pr?.state === 'open' ? [x.pr] : []))
  const state = (['fail', 'pending', 'pass'] as const).find((s) => open.some((p) => p.checks === s))
  const role = state && ({ fail: 'gh-danger', pending: 'gh-attention', pass: 'gh-success' } as const)[state]
  return {
    prs: t('task.prs', { n: trees.filter((x) => x.pr).length, of: trees.length }),
    checks: state && { text: t(`pr.checks.${state}`), role: role! },
  }
}

// The repositories a new task in project p can take (protocol taskRepos), and each one's folder in it.
export const reposIn = (h: Pick<HostState, 'projects'> | undefined, p: Pick<Project, 'path' | 'git'>) =>
  taskRepos(p, h?.projects ?? [])
export const repoPath = (p: Pick<Project, 'path'>, repo: Pick<Project, 'path'>) => repo.path.slice(p.path.length + 1)
// The projects of another host (to) that what is in project p can move into: those of its approved origin (never an
// agent's set-url); a plain folder's, the folder at the same path from the home; a task's, the plain folders with a
// repository for each of its (protocol landRepos). repos: those, as text.
export async function moveTargets(call: Client['call'], from: HostState, p: Project, to: HostState, task?: Workspace) {
  if (!task) {
    const origin = p.approvedOrigin,
      at = from.home && p.path.startsWith(`${from.home}/`) ? `${to.home}${p.path.slice(from.home.length)}` : p.path
    const projects = origin
      ? await call(to.name, 'project.match', { origin })
      : p.git
        ? []
        : to.projects.filter((x) => !x.git && x.path === at)
    return { projects, repos: '' }
  }
  const trees = taskTrees(from, task).map(({ w, path }) => ({
    path,
    origin: from.projects.find((p) => p.id === w.projectId)?.approvedOrigin ?? null,
  }))
  return {
    projects: to.projects.filter((p) => !p.git && landRepos(p, to.projects, trees).every(Boolean)),
    repos: trees.map((x) => x.path).join(', '),
  }
}
// The checked repositories with one more or less; the last one stays: a task has at least one.
export const toggleRepo = (on: ProjectId[], id: ProjectId) =>
  !on.includes(id) ? [...on, id] : on.length > 1 ? on.filter((x) => x !== id) : on
// The workspace that has the row of id: a task's worktree is shown in its task.
export const rowWs = (h: Pick<HostState, 'workspaces'> | undefined, id: string) =>
  h?.workspaces.find((w) => w.id === id)?.parent ?? id
