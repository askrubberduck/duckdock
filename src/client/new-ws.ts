import type { Project, Result, Workspace } from '../protocol.ts'
import { slugOf, type Ticket } from '../tickets-shared.ts'
import { prOf } from './prs.ts'
import { state } from './store.ts'

// The new-workspace picker's lists, the app's dialog's and the TUI's n: a project's live workspaces on host, its
// branches (local, then origin's not local) and its open PRs, each with the workspace already on it (w), which a pick
// opens instead of making another.
export const liveWss = (host: string, p: Project) =>
  state.hosts.find((h) => h.name === host)?.workspaces.filter((w) => w.projectId === p.id && !w.archivedAt) ?? []
export const branchRows = (br: Result<'project.branches'>, wss: Workspace[]) =>
  [
    ...br.local.map((b) => ({ b, origin: false })),
    ...br.remote.filter((b) => !br.local.includes(b)).map((b) => ({ b, origin: true })),
  ].map((x) => ({ ...x, w: wss.find((w) => w.branch === x.b) }))
export const prRows = (list: Result<'pr.list'> | undefined, wss: Workspace[]) =>
  (list?.prs ?? [])
    .filter((x) => x.state === 'open')
    .map((x) => ({ x, w: wss.find((w) => prOf([x], w.branch, w.createdAt)) }))
// A new workspace from a ticket: by Linear's own branch name (it links the PR to the ticket), else
// <branchPrefix>eng-123-title, labelled by its title.
export const ticketParams = (x: Ticket) => ({
  ...(x.branch ? { branch: x.branch } : { name: slugOf(x) }),
  ...(x.title.trim() && { label: x.title.slice(0, 100) }),
})
