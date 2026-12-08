import { branchRows, liveWss, prRows } from '../../client/new-ws.ts'
import { peekPrs } from '../../client/scope.ts'
import { wsLabel, type WsParams } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project, Result, Workspace } from '../../protocol.ts'
import { C } from '../views.tsx'
import { type Item, type NewWsSrc, note } from './pop.ts'

// n's source rows (the app's New workspace screen's lists; client/new-ws.ts): branch, its branches; pr, its open PRs;
// ticket, ticketItems' (passed in).
// A branch or PR some workspace already has opens that one instead.
export function newWsItems(
  {
    host,
    p,
    src,
    branches,
    tickets,
  }: { host: string; p: Project; src: NewWsSrc; branches?: Result<'project.branches'>; tickets: Item[] },
  { create, open }: { create: (v: WsParams) => unknown; open: (w: Workspace) => unknown },
): Item[] {
  const wss = liveWss(host, p)
  const inWs = (w?: Workspace) => (w ? t('pr.inWs', { name: wsLabel(w) }) : '')
  if (src === 'ticket') return tickets
  if (src === 'branch') {
    if (!branches) return [note(t('common.loading'), C.dim)]
    return [
      ...(branches.error ? [note(branches.error, C.err)] : []),
      ...branchRows(branches, wss).map(({ b, origin, w }) => ({
        left: b,
        right: inWs(w) || t(origin ? 'modal.origin' : 'modal.local'),
        run: () => (w ? open(w) : create({ mode: 'worktree', branch: b })),
      })),
    ]
  }
  const list = peekPrs(host, p.id)
  if (!list) return [note(t('common.loading'), C.dim)]
  if (list.error) return [note(list.error, C.err)]
  return prRows(list, wss).map(({ x, w }) => ({
    left: `#${x.number} ${x.title}`,
    right: inWs(w) || (x.draft ? t('pr.state.draft') : x.head),
    run: () => (w ? open(w) : create({ mode: 'worktree', pr: x.number })),
  }))
}
