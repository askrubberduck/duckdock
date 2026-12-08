import { liveWss, NEW_BRANCH, spots, type Spot } from '../../client/new-ws.ts'
import { type ChatPlace, state, wsLabel } from '../../client/store.ts'
import { t, tn, type MsgKey } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import { heading, type Item } from './pop.ts'

const LABEL: Record<Spot, MsgKey> = {
  folder: 'newChat.folder',
  new: 'modal.src.new',
  branch: 'newWs.branch',
  pr: 'newWs.pr',
  ticket: 'newWs.ticket',
}
// n: where the new chat runs, the app's New workspace screen's places (new-ws.ts spots): the project's folder, a new
// branch, a branch, PR or ticket from n's sources (src), then the project's live workspaces. A place picked opens the
// new-chat form there (start); startChat makes the folder or new workspace as the chat starts.
export function newChatItems(
  { host, p }: { host: string; p: Project },
  { start, src }: { start: (at: ChatPlace, label: string) => unknown; src: (s: 'branch' | 'pr' | 'ticket') => unknown },
): Item[] {
  const live = liveWss(host, p),
    folder = live.find((w) => w.mode === 'folder'),
    wss = live.filter((w) => w.mode !== 'folder')
  const ss = state.hosts.find((h) => h.name === host)?.sessions ?? []
  return [
    ...spots(p).map((s): Item => ({
      left: t(LABEL[s]),
      right: s === 'folder' ? (folder?.dir ?? p.path) : '',
      run: () =>
        s === 'folder' ? start({ k: 'folder' }, t(LABEL[s])) : s === 'new' ? start(NEW_BRANCH.at, t(LABEL[s])) : src(s),
    })),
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
