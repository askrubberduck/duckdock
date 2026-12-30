import { t, type MsgKey } from '../i18n/index.ts'
import type { Project, ProjectId, Result, Workspace } from '../protocol.ts'
import { decomposeDraft, slugOf, type Ticket, type TicketView, type Tracker } from '../trackers/shared.ts'
import { prOf } from './prs/prs.ts'
import { state, type ChatPlace } from './store.ts'
import { linkOf } from './tickets/workspace-ticket.ts'

// The new workspace's lists, the app's New workspace screen's and the TUI's n's: a project's live workspaces on host, its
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
  ticket: linkOf(x),
  ...(x.branch ? { branch: x.branch } : { name: slugOf(x) }),
  ...(x.title.trim() && { label: x.title.slice(0, 100) }),
})

// Where a new workspace's first chat runs, the app's New workspace screen and the TUI's n alike: the project's folder,
// a new branch, or a branch, PR or ticket picked from its list. A project outside git has its folder, and a new task
// while there are repositories in it (repos: task-folder.ts reposIn).
export type Spot = 'task' | 'folder' | 'new' | 'branch' | 'pr' | 'ticket'
// Each place's name.
export const SPOT_LABEL: Record<Spot, MsgKey> = {
  task: 'newWs.task',
  folder: 'newChat.folder',
  new: 'modal.src.new',
  branch: 'newWs.branch',
  pr: 'newWs.pr',
  ticket: 'newWs.ticket',
}
export const spots = (p: Pick<Project, 'git'>, repos: readonly unknown[] = []): Spot[] =>
  p.git ? ['folder', 'new', 'branch', 'pr', 'ticket'] : repos.length ? ['task', 'folder'] : ['folder']
// A pick: its spot, where the chat runs (startChat's place), and a source pick's name (its row shows it).
export type Placed = { spot: Spot; at: ChatPlace; name?: string }
export const FOLDER: Placed = { spot: 'folder', at: { k: 'folder' } }
export const NEW_BRANCH: Placed = { spot: 'new', at: { k: 'create', params: { mode: 'worktree' } } }
export const taskPlace = (repos: ProjectId[]): Placed => ({
  spot: 'task',
  at: { k: 'create', params: { mode: 'task', repos } },
})
// The repositories a task's place takes.
export const placeRepos = ({ at }: Pick<Placed, 'at'>) => (at.k === 'create' && at.params.repos) || []
// A new chat's place till the human picks one (both frontends): a new branch in git, a task in every repository of a
// folder that has some, else the folder.
export const defaultPlace = (p: Pick<Project, 'git'>, repos: readonly Pick<Project, 'id'>[] = []) =>
  p.git ? NEW_BRANCH : repos.length ? taskPlace(repos.map((r) => r.id)) : FOLDER
// A ticket's draft as the first message while the text is empty or still the last draft filled (last); once edited,
// the human's text stays.
export const nextDraft = (text: string, last: string, draft: string) => (!text.trim() || text === last ? draft : text)

// The draft a ticket fills: its key and title (the agent reads it with ticket_get), or a breakdown's from its view in
// its own tracker (a failed read breaks down the listed ticket alone).
export const ticketDraft = (
  view: (key: string, origin?: string, refresh?: boolean, tracker?: Tracker) => Promise<TicketView>,
  x: Ticket,
  origin: string | undefined,
  breakdown: boolean,
): Promise<string> =>
  breakdown
    ? view(x.key, origin, false, x.tracker)
        .catch(() => ({ ticket: x, body: '', comments: [] }))
        .then(decomposeDraft)
    : Promise.resolve(t('lane.startDraft', { key: x.key, title: x.title }))
