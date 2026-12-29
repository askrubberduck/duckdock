// The layouts domain (eddy): each workspace's main area (layout.ts), its focused pane and the pane of its chat focused
// last (chat: the workspace's open chat, reopened on coming back), by "host/workspaceId". The app loads them from its
// storage and saves after each write (app/hooks/use-panes.ts); the TUI has none. side: a pane of the right column clicked
// last, its group marked focused; focus stays the main area's (the app's view, keys and new chat's form are its).
// width: the right column's, in px, dragged (none: the stylesheet's); strip: its chatless groups folded (⌘D), a strip of
// their tab labels when it holds no chat. A group's own fold (⌘J) stays under it.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import { chatOf, columnOf, groupOf, type Layout } from '../layout.ts'

export type WsLayout = { tree: Layout; focus: string; chat?: string; side?: string; width?: number; strip?: true }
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
  side: undefined,
  focus: pane,
  ...(top && { chat: pane }),
})
// Whether pane is in the tree's main area: not in its right column, nor out of the tree.
export const inMain = (tree: Layout, pane: string) => !!groupOf(columnOf(tree).main, pane)
// A pane of the right column marked (side): the main area's focus kept, the new chat's form ('') too; else its chat's.
export const sideIn = (l: WsLayout, pane: string): WsLayout => ({
  ...l,
  side: pane,
  focus: !l.focus || inMain(l.tree, l.focus) ? l.focus : l.chat && groupOf(l.tree, l.chat) ? l.chat : '',
})
// The chat open last in a workspace (its layout's chat), to reopen there.
export const lastChatOf = (l: WsLayout | undefined) => (l?.chat ? chatOf(l.chat) : undefined)
