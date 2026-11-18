import { liveWss } from '../../client/new-ws.ts'
import { type ChatPlace, state, wsLabel } from '../../client/store.ts'
import { t, tn } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import { C } from '../views.tsx'
import type { Item } from './pop.ts'

// n in a git project of the chats layout: where the new chat runs, as the app's New chat (new-chat.tsx): the project's
// folder, a workspace of it (list: their rows), or a new one (n's sources, newWs). A place picked opens the new-chat
// form there (start); startChat makes the folder or new workspace as the chat starts.
export function newChatItems(
  { host, p, list }: { host: string; p: Project; list?: boolean },
  {
    start,
    pickWs,
    newWs,
  }: { start: (at: ChatPlace, label: string) => unknown; pickWs: () => unknown; newWs: () => unknown },
): Item[] {
  const live = liveWss(host, p),
    folder = live.find((w) => w.mode === 'folder'),
    wss = live.filter((w) => w.mode !== 'folder')
  if (list) {
    const ss = state.hosts.find((h) => h.name === host)?.sessions ?? []
    if (!wss.length) return [{ left: t('side.noWs'), right: '', fg: C.dim, keep: true, sticky: true }]
    return wss.map((w) => ({
      left: wsLabel(w),
      right: [w.branch, tn('newChat.chats', ss.filter((s) => s.workspace.id === w.id).length)]
        .filter(Boolean)
        .join(' · '),
      run: () => start({ k: 'workspace', id: w.id }, wsLabel(w)),
    }))
  }
  return [
    {
      left: t('newChat.folder'),
      right: folder?.dir ?? p.path,
      run: () => start({ k: 'folder' }, t('newChat.folder')),
    },
    { left: `${t('newChat.ws')}…`, right: String(wss.length), run: pickWs },
    { left: `${t('newChat.newWs')}…`, right: t('tui.nc.sources'), run: newWs },
  ]
}
