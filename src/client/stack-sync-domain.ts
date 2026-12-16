// The stack syncs domain (eddy): a stack's sync under way (stack-sync.ts), by "host/stack": the layer it moves now (i of
// n, from 1) and a stop asked for. The app's stack block and the TUI's panel read it.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

export type StackSync = { i: number; n: number; stop?: true }
type StackSyncsState = { by: Record<string, StackSync> }
type StackSyncsActions = {
  at: Reduce<{ k: string; i: number; n: number }>
  stop: Reduce<{ k: string }>
  end: Reduce<{ k: string }>
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    stackSyncs: DomainType<StackSyncsState, StackSyncsActions>
  }
}

export const stackSyncs = defineDomain('stackSyncs', [], {
  state: { by: {} } as StackSyncsState,
  actions: {
    at: reduce((s, { input: { k, i, n } }) => ({ by: { ...s.by, [k]: { ...s.by[k], i, n } } })),
    stop: reduce((s, { input: { k } }) => (s.by[k] ? { by: { ...s.by, [k]: { ...s.by[k], stop: true } } } : s)),
    end: reduce((s, { input: { k } }) => ({ by: Object.fromEntries(Object.entries(s.by).filter(([x]) => x !== k)) })),
  },
})
