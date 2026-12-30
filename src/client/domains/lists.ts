// The lists domain (eddy): each project's PR listing and each origin's ticket listing, as store.ts's loadPrs and
// loadTickets last read them, and the trackers' repo map (tickets/links.ts setTrackers). Only the latest read of a
// listing lands: an older one answering later (a poll begun before a refresh after pr.ready, or before a filter
// change) must not put the old state back.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { Result } from '../../protocol.ts'
import type { RepoEntry, TicketList } from '../../trackers/shared.ts'

type List = 'prs' | 'tickets'
type ListsState = {
  prs: Record<string, Result<'pr.list'>> // "host/projectId"
  tickets: Record<string, TicketList> // by Project.approvedOrigin (its tracker scope)
  asked: Record<List, Record<string, number>> // the latest read of each listing; its answer alone lands
  repos: Record<string, RepoEntry> // Trackers.repos (by originKey)
  names: Record<string, string> // each tracker's, by its id
}
type ListsActions = {
  ask: Reduce<{ list: List; k: string; n: number }>
  prs: Reduce<{ k: string; n: number; r: Result<'pr.list'> }>
  tickets: Reduce<{ k: string; n: number; r: TicketList }>
  repos: Reduce<Record<string, RepoEntry>>
  names: Reduce<Record<string, string>>
  reset: Reduce
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    lists: DomainType<ListsState, ListsActions>
  }
}

const EMPTY: ListsState = { prs: {}, tickets: {}, asked: { prs: {}, tickets: {} }, repos: {}, names: {} }

export const lists = defineDomain('lists', [], {
  state: EMPTY,
  actions: {
    ask: reduce((s, { input: { list, k, n } }) => ({ asked: { ...s.asked, [list]: { ...s.asked[list], [k]: n } } })),
    prs: reduce((s, { input: { k, n, r } }) => (s.asked.prs[k] === n ? { prs: { ...s.prs, [k]: r } } : undefined)),
    tickets: reduce((s, { input: { k, n, r } }) =>
      s.asked.tickets[k] === n ? { tickets: { ...s.tickets, [k]: r } } : undefined,
    ),
    repos: reduce((_, { input }) => ({ repos: input })),
    names: reduce((_, { input }) => ({ names: input })),
    reset: reduce(EMPTY),
  },
})
