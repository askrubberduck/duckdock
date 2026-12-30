// A stack's sync (pr-stack.html 3b): the layer Rebase (workspace.git stackRebase) as a cascade, one open layer at a
// time from the lowest that needs it upward, each in the workspace that holds it. The app and the TUI only ask and tell.
import { t } from '../../i18n/index.ts'
import type { ProjectId, PullRequest, Workspace, WorkspaceId } from '../../protocol.ts'
import type { StackSync } from '../domains/stack-sync.ts'
import { keepWsStatus, report, runGit, scope, useDomainValue } from '../scope.ts'
import { wsLabel, type Client } from '../types.ts'
import { holderOf, layerRebase } from './prs.ts'

type SyncStep = { pr: PullRequest; ws: Workspace; onto: string; from?: string; retarget?: true }
type SyncResult = { done: PullRequest[]; conflict?: SyncStep; stopped?: true; failed?: { step: SyncStep; why: string } }

// Some open layer needs a rebase: the sync is offered (the app's ⋯, the TUI's palette).
const firstDue = (stack: PullRequest[]) => stack.findIndex((p) => p.state === 'open' && layerRebase(stack, p).due)
export const syncDue = (stack: PullRequest[]) => firstDue(stack) >= 0

// The steps: every open layer from the lowest that layerRebase marks due, upward. A layer below moved makes each one
// above need it too, before GitHub says so. missing: the first of them that no live workspace of the project holds.
// ponytail: a fork's layer (crossRepo) is left out, as duckdock cannot push it; GitHub's stacks hold none.
export function syncSteps(stack: PullRequest[], project: ProjectId, workspaces: Workspace[], own?: WorkspaceId) {
  const first = firstDue(stack)
  const steps: SyncStep[] = []
  for (const p of first < 0 ? [] : stack.slice(first).filter((x) => x.state === 'open' && !x.crossRepo)) {
    const ws = holderOf(p, project, workspaces, own)
    if (!ws) return { steps: [], missing: p }
    const { onto, from, retarget } = layerRebase(stack, p)
    steps.push({ pr: p, ws, onto, ...(from && { from }), ...(retarget && { retarget }) })
  }
  return { steps }
}

// A stack's key in the stackSyncs domain: its host and GitHub's stack number (a guessed stack: its bottom PR's).
export const syncKey = (host: string, stack: PullRequest[]) => `${host}/${stack[0]?.stack?.number ?? stack[0]?.number}`
export const useStackSync = (k: string) => useDomainValue('stackSyncs', (s) => s.by[k])
export const stopSync = (k: string) => void scope.emit('stackSyncs.stop', { k }).catch(report)
export const syncOn = (k: string) => !!scope.read('stackSyncs').by[k]
// A sync under way in words: its layers asked first, then the one it moves.
export const syncPlace = (x: StackSync) => (x.i ? t('pr.syncing', { i: x.i, n: x.n }) : t('pr.syncChecking'))

// "#1514 (here), #1516 (stack-hostd)": the confirm's and the toasts' list.
export const syncList = (steps: SyncStep[], own?: WorkspaceId) =>
  steps.map((s) => `#${s.pr.number} (${s.ws.id === own ? t('pr.here') : wsLabel(s.ws)})`).join(', ')

const named = (s: SyncStep) => (e: Error) =>
  Promise.reject(new Error(`#${s.pr.number} (${wsLabel(s.ws)}): ${e.message}`))

// The cascade. One at a time for a stack: a second is refused. First each layer's own refusals (stackRebase check), so
// nothing moves while one would refuse: those throw. Then each layer in turn, its PR retargeted after it as the Rebase
// button does. It ends at a conflict (that layer's rebase stays under way, its banner in its workspace), at a failure
// (failed: its layer and why), or after the layer under way once stopSync asks; done names the layers moved before.
export async function syncStack(
  call: Client['call'],
  host: string,
  project: ProjectId,
  k: string,
  steps: SyncStep[],
): Promise<SyncResult> {
  if (syncOn(k)) throw new Error(t('pr.syncBusy'))
  const git = (s: SyncStep) => ({ onto: s.onto, ...(s.from && { from: s.from }) }),
    stop = () => !!scope.read('stackSyncs').by[k]?.stop,
    done: PullRequest[] = []
  await scope.emit('stackSyncs.at', { k, i: 0, n: steps.length })
  try {
    for (const s of steps) {
      if (stop()) return { done, stopped: true }
      await call(host, 'workspace.git', { id: s.ws.id, op: 'stackRebase', ...git(s), check: true }).catch(named(s))
    }
    for (const [i, s] of steps.entries()) {
      if (stop()) return { done, stopped: true }
      await scope.emit('stackSyncs.at', { k, i: i + 1, n: steps.length })
      try {
        const st = await runGit(call, host, s.ws.id, 'stackRebase', false, git(s))
        keepWsStatus(host, s.ws.id, st)
        if (st.op) return { done, conflict: s }
        if (s.retarget) await call(host, 'pr.edit', { project, number: s.pr.number, base: s.onto })
      } catch (e) {
        return { done, failed: { step: s, why: e instanceof Error ? e.message : String(e) } }
      }
      done.push(s.pr)
    }
    return { done }
  } finally {
    void scope.emit('stackSyncs.end', { k }).catch(report)
  }
}

// The toast after a sync: done, stopped, or the conflict or failure that ended it, with the layers moved before it.
export function syncSaid(r: SyncResult) {
  const list = r.done.map((p) => `#${p.number}`).join(', '),
    moved = list ? ` ${t('pr.syncMoved', { list })}` : ''
  const at = r.conflict ?? r.failed?.step
  if (at) {
    const o = { n: at.pr.number, ws: wsLabel(at.ws) }
    const text = r.conflict ? t('pr.syncConflict', o) : t('pr.syncFailed', { ...o, why: r.failed!.why })
    return { text: text + moved, level: 'error' as const }
  }
  if (r.stopped) return { text: list ? t('pr.syncStopped', { list }) : t('pr.syncStoppedNone'), level: 'info' as const }
  return { text: t('pr.syncDone', { list }), level: 'ok' as const }
}
