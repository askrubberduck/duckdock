// The layouts domain (eddy): each workspace's main area (layout.ts) and its focused pane, by "host/workspaceId". The app
// loads them from its storage and saves after each write (app/hooks/use-panes.ts); the TUI has none.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { Layout } from './layout.ts'

export type WsLayout = { tree: Layout; focus: string }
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
