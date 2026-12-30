// The host moves domain (eddy): a host's move into a group that waits for the host to connect (Settings › Hosts), by
// host name. kits/reads.ts writes and applies them; the app keeps them in its storage (prefs.ts movesPref).
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type { GroupId } from '../../protocol.ts'

// to: the group it goes into; from: its group when the human queued it (none: not known then).
export type HostMove = { to: GroupId; from?: GroupId }
export type HostMoves = Record<string, HostMove>
type MovesState = { by: HostMoves }
type MovesActions = { set: Reduce<HostMoves> }

declare module '@askrubberduck/eddy' {
  interface Domains {
    hostMoves: DomainType<MovesState, MovesActions>
  }
}

export const hostMoves = defineDomain('hostMoves', [], {
  state: { by: {} } as MovesState,
  actions: { set: reduce((_, { input }) => ({ by: input })) },
})
