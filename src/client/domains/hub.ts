// The hub domain (eddy): the host a move of the hub (or its stop: "local") was refused to last, as both sides hold kits
// or secrets. The Kits page's banner shows while it is set (kits/reads.ts).
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

type HubState = { refused: string | null }
type HubActions = { refused: Reduce<string | null> }

declare module '@askrubberduck/eddy' {
  interface Domains {
    hub: DomainType<HubState, HubActions>
  }
}

export const hub = defineDomain('hub', [], {
  state: { refused: null } as HubState,
  actions: { refused: reduce((_, { input }) => ({ refused: input })) },
})
