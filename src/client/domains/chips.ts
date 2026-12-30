// The chips domain (eddy): the composers' chips by chat key, every composer's (a chat's, a subchat's). The app loads
// them from its storage and saves after each write (app/chat/quote.tsx).
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { Quotes } from '../chat/quotes.ts'

type ChipsState = { by: Record<string, Quotes> }
type ChipsActions = { set: Reduce<Record<string, Quotes>> }

declare module '@askrubberduck/eddy' {
  interface Domains {
    chips: DomainType<ChipsState, ChipsActions>
  }
}

export const chips = defineDomain('chips', [], {
  state: { by: {} } as ChipsState,
  actions: { set: reduce((_, { input }) => ({ by: input })) },
})
