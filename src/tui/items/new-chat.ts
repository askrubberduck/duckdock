import { liveWss, NEW_BRANCH, SPOT_LABEL, spots } from '../../client/new-ws.ts'
import type { ChatPlace } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Project } from '../../protocol.ts'
import type { Item } from './pop.ts'

// n: where the new chat runs, the app's New workspace screen's places (new-ws.ts spots): the project's folder, a new
// branch, a branch, PR or ticket from n's sources (src). A place picked opens the new-chat form there (start);
// startChat makes the folder or new workspace as the chat starts.
export function newChatItems(
  { host, p }: { host: string; p: Project },
  { start, src }: { start: (at: ChatPlace, label: string) => unknown; src: (s: 'branch' | 'pr' | 'ticket') => unknown },
): Item[] {
  const folder = liveWss(host, p).find((w) => w.mode === 'folder')
  return spots(p).map((s): Item => ({
    left: t(SPOT_LABEL[s]),
    right: s === 'folder' ? (folder?.dir ?? p.path) : '',
    run: () =>
      s === 'folder'
        ? start({ k: 'folder' }, t(SPOT_LABEL[s]))
        : s === 'new'
          ? start(NEW_BRANCH.at, t(SPOT_LABEL[s]))
          : src(s),
  }))
}
