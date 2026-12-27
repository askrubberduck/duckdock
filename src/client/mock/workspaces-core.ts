// What the workspaces' modules share: a workspace's chats, its row's update, and why its tree can't change now.
import { midTurn } from '../../protocol.ts'
import type { SessionId, Workspace } from '../../protocol.ts'
import type { Ctx, Deps } from './index.ts'

// hostd's refusals of a workspace that is archived, one worktree of a task, or no worktree.
export const noAgents = () => {
  throw new Error('no agents in mock mode')
}
export const notArchived = (w: Workspace) => {
  if (w.archivedAt) throw new Error(`workspace ${w.name} is archived; restore it first`)
}
export const ofTask = (w: Workspace) => {
  if (w.parent) throw new Error(`workspace ${w.name} (${w.repoPath.split('/').pop()}) is part of a task; use the task`)
}
export const isWorktree = (w: Workspace) => {
  if (w.mode !== 'worktree') throw new Error(`workspace ${w.name} is a ${w.mode} workspace; this takes a worktree`)
  ofTask(w)
}

export function createRows(cx: Deps, mods: () => Ctx) {
  const { H, emit } = cx
  const chatsIn = (host: string, id: string) => H(host).sessions.filter((s) => s.workspace.id === id)
  const treesOf = (host: string, id: string) => H(host).workspaces.filter((w) => w.parent === id)
  // A workspace row changed. Its chats share its object, so with a chat in it the whole host goes (hostd's wsChanged
  // sends the workspace and each of its chats).
  const wsRow = (host: string, w: Workspace) =>
    emit(chatsIn(host, w.id).length ? { type: 'hosts', host } : { type: 'hosts', host, change: { workspace: w } })
  const shellsOf = (id: SessionId) =>
    mods()
      .events(id)
      .reduce((n, e) => n + (e.type === 'shell' ? 1 : e.type === 'shell_end' ? -1 : 0), 0)
  const nativesIn = (host: string, id: string) => {
    const chats = new Set(chatsIn(host, id).map((s) => s.id))
    return cx.natives.flatMap((x) => (x.host === host && chats.has(x.session) ? [x.session] : []))
  }
  const endTerms = (host: string, id: string) => {
    cx.endNatives(host, nativesIn(host, id))
    cx.terms.splice(0, Infinity, ...cx.terms.filter((x) => !(x.host === host && x.workspace === id)))
  }
  const termsWhy = (host: string, id: string) => {
    const open = nativesIn(host, id).length,
      busy = cx.terms.filter((x) => x.host === host && x.workspace === id && x.busy).length
    return [open && `${open} chat(s) open in the agent's terminal`, busy && `${busy} terminal(s) running a program`]
      .filter(Boolean)
      .join(', ')
  }
  // As hostd's: why the workspace's tree can't change under it now, or null. terms: what runs in its terminals
  // (termsWhy), for an archive, a remove or a move, which end them.
  const busyWhy = (host: string, w: Workspace, terms = '') => {
    const chats = chatsIn(host, w.parent ?? w.id),
      working = chats.filter((s) => midTurn(s.status)).length,
      tasks = chats.reduce((n, s) => n + (s.bg ?? 0), 0),
      shells = chats.reduce((n, s) => n + shellsOf(s.id), 0),
      runs = [w, ...treesOf(host, w.id)].reduce(
        (n, x) => n + (x.running ?? 0) + (x.setup?.state === 'running' ? 1 : 0),
        0,
      )
    const why = [
      working && `${working} chat(s) working`,
      tasks && `${tasks} background task(s) running`,
      shells && `${shells} shell run(s) going`,
      runs && `${runs} script(s) running`,
      terms,
    ].filter(Boolean)
    return why.length ? `workspace busy: ${why.join(', ')}` : null
  }
  return { chatsIn, treesOf, wsRow, termsWhy, endTerms, busyWhy }
}
export type Rows = ReturnType<typeof createRows>
