// The hidden subagents domain (eddy): by chat key, the ids of the subagents the human hid from its children list
// (chat/child-list.ts). The app loads it from its storage and saves after each write (app/chat/children.tsx); the TUI keeps it in
// memory.
// ponytail: the TUI forgets them on restart; store them if the human asks.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

type HiddenState = { by: Record<string, string[]> }
type HiddenActions = { set: Reduce<Record<string, string[]>> }

declare module '@askrubberduck/eddy' {
  interface Domains {
    hidden: DomainType<HiddenState, HiddenActions>
  }
}

export const hidden = defineDomain('hidden', [], {
  state: { by: {} } as HiddenState,
  actions: { set: reduce((_, { input }) => ({ by: input })) },
})
