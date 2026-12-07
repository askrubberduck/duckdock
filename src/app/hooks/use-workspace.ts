// The workspace App shows: the picked one (or the selected chat's), its project, its chats in their tab order and the open
// chat.
import { useState } from 'react'

import { checkOf, parentOf, withChecks, tabbed } from '../../client/children.ts'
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
  // A chat tab dragged onto another: dropped before it, or after it past its middle.
  const [dragChat, setDragChat] = useState<{ k: string; to?: string; after?: boolean } | null>(null)
  const dropChat = () => {
    if (!dragChat?.to || !wsKey || dragChat.to === dragChat.k) return
    const ks = chats.map((c) => c.key).filter((k) => k !== dragChat.k)
    ks.splice(ks.indexOf(dragChat.to) + (dragChat.after ? 1 : 0), 0, dragChat.k)
    shelfOp({ t: 'chat.order', ws: wsKey, keys: ks })
  }
  const cur = chats.find((r) => r.key === state.selected)
  const chatTabs = chats.filter((c) => tabbed(c.session, c === cur, pinnedChat(c.key))) // children.ts tabbed
  // the chats in their own panes (layout.ts chatPane): a child only pinned or with no parent here, else beside its parent
  const tops = chatTabs.flatMap((c) => {
    const p = parentOf(c.session)
    return !p || pinnedChat(c.key) || !chats.some((x) => x.key === key(c.host.name, p)) ? [chatPane(c.key)] : []
  })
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
    dragChat,
    setDragChat,
    dropChat,
    cur,
  }
}
export type WorkspaceState = ReturnType<typeof useWorkspace>
