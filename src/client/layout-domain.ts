// The layouts domain (eddy): each workspace's main area (layout.ts), its focused pane and the pane of its chat focused
// last (chat: the workspace's open chat, reopened on coming back), by "host/workspaceId". The app loads them from its
// storage and saves after each write (app/hooks/use-panes.ts); the TUI has none.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import { chatOf, type Layout } from './layout.ts'

export type WsLayout = { tree: Layout; focus: string; chat?: string }
type LayoutsState = { by: Record<string, WsLayout> }
type LayoutsActions = { set: Reduce<Record<string, WsLayout>> }

declare module '@askrubberduck/eddy' {
  interface Domains {
    layouts: DomainType<LayoutsState, LayoutsActions>
  }
}

export const layouts = defineDomain('layouts', [], {
  state: { by: {} } as LayoutsState,
  actions: { set: reduce((_, { input }) => ({ by: input })) },
})

// The one rule of a focus: a workspace's own chat focused (top) becomes its chat, which the caller selects; any other
// pane keeps the chat focused last.
export const focusIn = (l: WsLayout, pane: string, top: boolean): WsLayout => ({
  ...l,
  focus: pane,
  ...(top && { chat: pane }),
})
// The chat open last in a workspace (its layout's chat), to reopen there.
export const lastChatOf = (l: WsLayout | undefined) => (l?.chat ? chatOf(l.chat) : undefined)
