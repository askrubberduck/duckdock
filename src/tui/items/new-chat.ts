import { liveWss, NEW_BRANCH, SPOT_LABEL, spots, taskPlace } from '../../client/new-ws.ts'
import { type ChatPlace, state, wsLabel } from '../../client/store.ts'
import { repoPath, reposIn, toggleRepo } from '../../client/task-folder.ts'
import { t, tn } from '../../i18n/index.ts'
import type { Project, ProjectId } from '../../protocol.ts'
import { heading, type Item } from './pop.ts'

// n: where the new chat runs, the app's New workspace screen's places (new-ws.ts spots): the project's folder, a new
// branch, a branch, PR or ticket from n's sources (src), then the project's live workspaces. A place picked opens the
// new-chat form there (start); startChat makes the folder or new workspace as the chat starts. A new task's repositories
// are under it, checked: enter turns one on or off (on: the checked ones, all while undefined).
export function newChatItems(
  { host, p, on }: { host: string; p: Project; on?: ProjectId[] },
  {
    start,
    src,
    setRepos,
  }: {
    start: (at: ChatPlace, label: string) => unknown
    src: (s: 'branch' | 'pr' | 'ticket') => unknown
    setRepos: (on: ProjectId[]) => unknown
  },
): Item[] {
  const live = liveWss(host, p),
    folder = live.find((w) => w.mode === 'folder'),
    wss = live.filter((w) => w.mode !== 'folder' && !w.parent)
  const h = state.hosts.find((x) => x.name === host),
    ss = h?.sessions ?? []
  const repos = reposIn(h, p),
    checked = repos.filter((r) => !on || on.includes(r.id)),
    ids = checked.map((r) => r.id)
  return [
    ...spots(p, repos).flatMap((s): Item[] => [
      {
        left: t(SPOT_LABEL[s]),
        right: s === 'folder' ? (folder?.dir ?? p.path) : s === 'task' ? t('newWs.hint.task') : '',
        run: () =>
          s === 'folder'
            ? start({ k: 'folder' }, t(SPOT_LABEL[s]))
            : s === 'new'
              ? start(NEW_BRANCH.at, t(SPOT_LABEL[s]))
              : s === 'task'
                ? start(taskPlace(ids).at, `${t(SPOT_LABEL[s])}: ${checked.map((r) => repoPath(p, r)).join(', ')}`)
                : src(s),
      },
      ...(s === 'task' ? repos : []).map((r) => ({
        left: `  ${ids.includes(r.id) ? '[x]' : '[ ]'} ${repoPath(p, r)}`,
        right: '',
        keep: true,
        run: () => setRepos(toggleRepo(ids, r.id)),
      })),
    ]),
    ...(wss.length ? [heading(t('newWs.workspaces'))] : []),
    ...wss.map((w): Item => ({
      left: wsLabel(w),
      right: [w.branch, tn('newChat.chats', ss.filter((s) => s.workspace.id === w.id).length)]
        .filter(Boolean)
        .join(' · '),
      run: () => start({ k: 'workspace', id: w.id }, wsLabel(w)),
    })),
  ]
}
