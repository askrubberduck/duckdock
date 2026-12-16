// The git ops domain (eddy): the workspace.git op that runs on a workspace, by "host/workspace". scope.ts runGit sets
// and drops it; the app's Status tab and the TUI's f P U read it.
import { defineDomain, reduce } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

export type GitOp = 'fetch' | 'pull' | 'push' | 'abort' | 'stackRebase' | 'stackContinue'
type GitOpsState = { by: Record<string, GitOp> }
type GitOpsActions = {
  start: Reduce<{ k: string; op: GitOp }>
  end: Reduce<{ k: string }>
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    gitOps: DomainType<GitOpsState, GitOpsActions>
  }
}

export const gitOps = defineDomain('gitOps', [], {
  state: { by: {} } as GitOpsState,
  actions: {
    start: reduce((s, { input: { k, op } }) => ({ by: { ...s.by, [k]: op } })),
    end: reduce((s, { input: { k } }) => ({ by: Object.fromEntries(Object.entries(s.by).filter(([x]) => x !== k)) })),
  },
})
