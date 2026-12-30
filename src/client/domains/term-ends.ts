// The terminal ends domain (eddy): what this client knows of terminals that ended, by scope.ts endKey. gone: ended
// here, till when a list that names it is stale (Infinity: ending now). dying: ended by itself, till when its number is
// not free (tmux keeps its session a moment, lib/tmux.ts). The dock (app/layout/dock.tsx) sets and reads them.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

type TermEndsState = { gone: Record<string, number>; dying: Record<string, number> }
type TermEndsActions = {
  gone: Reduce<{ k: string; until: number | null }> // null: not ended any more
  dying: Reduce<{ k: string; until: number }>
  clear: Reduce // the dock unmounts: as its own refs went
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    termEnds: DomainType<TermEndsState, TermEndsActions>
  }
}

const EMPTY: TermEndsState = { gone: {}, dying: {} }
// m with k set to until (null: dropped) and each lapsed entry gone; an Infinity one stays.
const set = (m: Record<string, number>, k: string, until: number | null) => {
  const now = Date.now()
  return Object.fromEntries(Object.entries({ ...m, [k]: until ?? 0 }).filter(([, u]) => u > now))
}

export const termEnds = defineDomain('termEnds', ['hosts'], {
  state: EMPTY,
  actions: {
    gone: reduce((s, { input: { k, until } }) => ({ gone: set(s.gone, k, until) })),
    clear: reduce(EMPTY),
    dying: reduce((s, { input: { k, until } }) => ({ dying: set(s.dying, k, until) })),
  },
  on: { 'hosts.reset': reduce(EMPTY) }, // resetStore
})
