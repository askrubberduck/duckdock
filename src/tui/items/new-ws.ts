import { branchRows, liveWss, prRows } from '../../client/new-ws.ts'
import { peekPrs } from '../../client/scope.ts'
import { wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Params, Project, Result, Workspace } from '../../protocol.ts'
import { C } from '../views.tsx'
import { type Item, NEW_WS_SRC, type NewWsSrc } from './pop.ts'

export type NewWs = Omit<Params<'workspace.create'>, 'project' | 'rid'>
// The sources n's tab cycles: a folder project has only a new (folder) workspace.
export const newWsSrcs = (p: Project | undefined): readonly NewWsSrc[] => (p?.git ? NEW_WS_SRC : ['new'])
// A row that is only a note (loading, an error, nothing to make): kept whatever is typed, enter does nothing.
const note = (left: string, fg: string): Item => ({ left, right: '', fg, sticky: true, keep: true })

// n's rows, by source (the app's NewWorkspace; client/new-ws.ts the lists): new, a row to create (q its name) and the
// folder workspace while the project has none; branch, its branches; pr, its open PRs; ticket, ticketItems' (passed in).
// A branch or PR some workspace already has opens that one instead.
export function newWsItems(
  {
    host,
    p,
    src,
    q,
    branches,
    tickets,
  }: { host: string; p: Project; src: NewWsSrc; q: string; branches?: Result<'project.branches'>; tickets: Item[] },
  { create, open }: { create: (v: NewWs) => unknown; open: (w: Workspace) => unknown },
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
  if (src === 'pr') {
    const list = peekPrs(host, p.id)
    if (!list) return [note(t('common.loading'), C.dim)]
    if (list.error) return [note(list.error, C.err)]
    return prRows(list, wss).map(({ x, w }) => ({
      left: `#${x.number} ${x.title}`,
      right: inWs(w) || (x.draft ? t('pr.state.draft') : x.head),
      run: () => (w ? open(w) : create({ mode: 'worktree', pr: x.number })),
    }))
  }
  const name = q.trim(),
    folder = wss.some((w) => w.mode === 'folder')
  return [
    ...(p.git
      ? [
          {
            left: name ? t('tui.nw.named', { name }) : t('tui.nw.auto'),
            right: t('modal.worktree'),
            sticky: true,
            run: () => create({ mode: 'worktree', ...(name && { name }) }),
          },
        ]
      : []),
    folder
      ? note(`${t('modal.folderMode')}${t('modal.exists')}`, C.dim)
      : { left: t('modal.folderMode'), right: p.path, sticky: true, run: () => create({ mode: 'folder' }) },
  ]
}
