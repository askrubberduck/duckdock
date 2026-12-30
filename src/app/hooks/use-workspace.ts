// The workspace App shows: the picked one (or the selected chat's), its project, its chats in their tab order and the open
// chat.
import { checkOf, parentOf, withChecks, tabbed } from '../../client/chat/children.ts'
import { chatPane } from '../../client/layout.ts'
import { key, rows, selectedRow, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import type { Session, Workspace } from '../../protocol.ts'
import { shelf, shelfOp } from '../shared.ts'

// A workspace and its host, as App shows it.
export type WsRow = { host: HostState; ws: Workspace }

export function useWorkspace({ wsSel, projSel }: { wsSel: string | null; projSel: string | null }) {
  const picked = selectedRow()
  const wsKey = projSel ? null : (wsSel ?? (picked ? key(picked.host.name, picked.session.workspace.id) : null))
  const bare = state.hosts
    .flatMap((h) => h.projects.map((p) => ({ h, p })))
    .find((x) => key(x.h.name, x.p.id) === projSel)
  const wsRow: WsRow | undefined = state.hosts
    .flatMap((host) => host.workspaces.map((ws) => ({ host, ws })))
    .find((r) => key(r.host.name, r.ws.id) === wsKey)
  const project = wsRow?.host.projects.find((p) => p.id === wsRow.ws.projectId)
  const order = (wsKey && shelf().chatOrder[wsKey]) || []
  const pinnedChat = (k: string) => shelf().chatPins.includes(k)
  const pinChat = (k: string) => shelfOp({ t: 'chat.pin', key: k, on: !pinnedChat(k) })
  const orderAt = (k: string) => (order.indexOf(k) + 1 || order.length + 1) - (pinnedChat(k) ? 1e6 : 0) // stable sort: pinned first, unordered chats keep theirs, last
  // a reviewer's (review or factory) tab right after the chat it checks, a pinned subchat's after its parent (withChecks)
  const chats = withChecks(
    rows()
      .filter((r) => wsRow && r.host.name === wsRow.host.name && r.session.workspace.id === wsRow.ws.id)
      .sort((a, b) => orderAt(a.key) - orderAt(b.key)),
    (r) => r.session,
    undefined,
    (r) => (checkOf(r.session) || pinnedChat(r.key) ? parentOf(r.session) : undefined),
  )
  const checked = (s: Session) => {
    const of = checkOf(s)
    return of ? chats.find((c) => c.session.id === of)?.session : undefined
  }
  // A chat tab dropped beside another (a tab row's drag, usePaneDrag dropTab): the shelf keeps the chats' order for a new
  // tree and the other clients.
  const orderChat = (k: string, to: string, after: boolean) => {
    const ks = chats.map((c) => c.key).filter((x) => x !== k)
    if (!wsKey || k === to || !ks.includes(to)) return
    ks.splice(ks.indexOf(to) + (after ? 1 : 0), 0, k)
    shelfOp({ t: 'chat.order', ws: wsKey, keys: ks })
  }
  const cur = chats.find((r) => r.key === state.selected)
  // the chats with a tab (client/chat/children.ts tabbed), each in a pane of its own (tops, layout.ts chatPane): a child only pinned or
  // with no parent here. Another child opens beside its parent (use-children.ts) and has no tab, the open one too.
  const chatTabs = chats.filter((c) => {
    const p = parentOf(c.session),
      pin = pinnedChat(c.key)
    return tabbed(c.session, c === cur, pin) && (!p || pin || !chats.some((x) => x.key === key(c.host.name, p)))
  })
  const tops = chatTabs.map((c) => chatPane(c.key))
  return {
    wsKey,
    bare,
    wsRow,
    project,
    pinnedChat,
    pinChat,
    chats,
    chatTabs,
    tops,
    checked,
    orderChat,
    cur,
  }
}
export type WorkspaceState = ReturnType<typeof useWorkspace>
