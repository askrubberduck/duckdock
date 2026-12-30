import { notify, run } from '../../client/notices.ts'
// What the selected workspace's PR views do (pr/parts.tsx PrActs): the panel's head and Checks tab and the PR tabs of the main
// area get the same. refresh is the panel's: tick + 1 and the PR list again, which both read; hard + 1, so pr.view skips
// hostd's cache once (a turn's tick does not).
import { defaultPick } from '../../client/prs/prs.ts'
import { syncKey, syncList, syncSaid, syncStack, syncSteps } from '../../client/prs/stack-sync.ts'
import { keepWsStatus, runGit } from '../../client/scope.ts'
import { loadPrs } from '../../client/store.ts'
import { wsLabel } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { isKind, type Project } from '../../protocol.ts'
import type { WsClient, Row } from '../app-types.ts'
import type { Confirm } from '../files/changes.tsx'
import type { WsRow } from '../hooks/use-workspace.ts'
import type { ShowChanges } from '../overlay.ts'
import { prAct, stackMergeAct, type PrActs } from '../pr/parts.tsx'
import type { TabActs } from './tabs.ts'
import type { WorkspaceActs } from './workspace.ts'

type PrDeps = Pick<WorkspaceActs, 'pickWs' | 'switchPr' | 'createWs' | 'archiveWs'>
  & Pick<TabActs, 'openPr'> & {
    client: WsClient
    call: WsClient['call']
    confirm: Confirm
    setTick: (f: (n: number) => number) => void
    hard: number
    setHard: (f: (n: number) => number) => void
    wsRow: WsRow | undefined
    project: Project | undefined
    cur: Row | undefined
    showChanges: ShowChanges
  }

export function prActs(d: PrDeps): PrActs | undefined {
  const { wsRow, project, cur } = d
  if (!wsRow || !project) return undefined
  const host = wsRow.host.name
  const refresh = () => (
    d.setHard((n) => n + 1),
    d.setTick((n) => n + 1),
    project.git && void loadPrs(d.client, host, project.id, true)
  )
  return {
    ...(project.forge && { forge: project.forge }),
    refresh,
    hard: d.hard,
    ready: (pr) => prAct('ready', d.call, d.confirm, host, project.id, pr, refresh),
    merge: (pr) => prAct('merge', d.call, d.confirm, host, project.id, pr, refresh),
    mergeStack: (pr, merges) => stackMergeAct(d.call, d.confirm, host, project.id, pr, merges, refresh),
    stackGit: function go(op, o, force = false): Promise<void> {
      const id = wsRow.ws.id,
        { retarget, ...g } = o
      return runGit(d.call, host, id, op, force, g).then(
        async (st) => {
          keepWsStatus(host, id, st)
          if (op !== 'abort' && !st.op && o.onto) {
            // the layer is on onto: its PR goes there too (layerRebase retarget)
            // a failed retarget leaves the rebase done: Rebase shows again and retries it
            const moved = retarget
              ? await d.call(host, 'pr.edit', { project: project.id, number: retarget, base: o.onto }).then(
                  () => true,
                  (e: Error) => (notify(e), false),
                )
              : true
            if (moved) notify(t('pr.stackRebased', { onto: o.onto }), 'ok')
          }
          refresh()
        },
        (e: Error) =>
          isKind(e, 'busy') && !force
            ? d.confirm(t('git.busyAsk', { why: e.message, op: op === 'abort' ? op : 'rebase' }), t('git.anyway'), () =>
                go(op, o, true),
              )
            : void notify(e),
      )
    },
    syncStack(stack, workspaces) {
      const own = wsRow.ws.id,
        { steps, missing } = syncSteps(stack, project.id, workspaces, own)
      if (missing) {
        const n = missing.number
        const open = () => run(d.createWs(host, project, { mode: 'worktree', pr: n }))
        return void notify(t('pr.syncNoWs', { n }), 'error', { act: { label: t('pr.newWs', { n }), run: open } })
      }
      if (!steps.length) return void notify(t('pr.syncNone'))
      d.confirm(t('pr.syncAsk', { list: syncList(steps, own) }), t('pr.syncBtn'), () =>
        syncStack(d.call, host, project.id, syncKey(host, stack), steps).then(
          (r) => {
            const { text, level } = syncSaid(r),
              at = r.conflict?.ws
            notify(
              text,
              level,
              at && { act: { label: t('pr.toWs', { name: wsLabel(at) }), run: () => d.pickWs(host, at.id) } },
            )
            refresh()
          },
          (e: Error) => void notify(e),
        ),
      )
    },
    archive: () => d.archiveWs(wsRow.host, wsRow.ws),
    jump: (w) => d.pickWs(host, w.id),
    switchTo: (pr) => run(d.switchPr(wsRow.host, wsRow.ws, pr)),
    newWs: (pr) => run(d.createWs(host, project, { mode: 'worktree', pr: pr.number })),
    confirm: d.confirm,
    openPr: (n) => d.openPr(host, wsRow.ws.parent ?? wsRow.ws.id, project.id, n),
    diff: ({ pr, path, commit }) => d.showChanges(path, commit ? `c:${commit}` : defaultPick(pr)),
    fix:
      cur && wsRow.host.connected
        ? (text) => d.call(cur.host.name, 'session.send', { session: cur.session.id, text })
        : undefined,
  }
}
