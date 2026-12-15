import { notify, run } from '../../client/notices.ts'
// How App opens things outside it: an editor, a workspace's view.
import { msg, wsLabel } from '../../client/store.ts'
import { t } from '../../i18n/index.ts'
import type { Workspace } from '../../protocol.ts'
import type { WsClient } from '../app-types.ts'
import { links } from '../markdown.tsx'
import { prefs } from '../prefs.ts'

// What linkActs reads from App.
type LinkDeps = {
  client: WsClient
  call: WsClient['call']
  viewFailed: (host: string, name: string, key: string, log: string) => void
}

const errText = (e: unknown, name: string) => msg(e).replace(`${name} failed: `, '')

export function linkActs(deps: LinkDeps) {
  const openEditor = (host: string, dir: string, file?: string, editor = prefs().editor) =>
    run(
      deps.client
        .openEditor(host, dir, file, editor, prefs().editorTemplate)
        .then((r) =>
          notify(
            r.fallback
              ? t('toast.editorFallback', { editor, dir })
              : t('toast.editorOpened', { argv: r.argv.join(' ') }),
          ),
        ),
    )
  // Its end is hostd's to say (useViewEnds); a call that fails before any build, said here.
  const wsViewRun = (host: string, w: Workspace, name: string) =>
    void deps
      .call(host, 'view.run', { workspace: w.id, name })
      .catch((e: unknown) => deps.viewFailed(host, name, wsLabel(w), errText(e, name)))
  // In a tab at once: it builds there unless ready, and says there how that went.
  const wsViewOpen = (host: string, w: Workspace, name: string) =>
    links.view({ host, name, target: wsLabel(w), at: { workspace: w.id }, ws: w.id })
  return { openEditor, wsViewRun, wsViewOpen }
}
export type LinkActs = ReturnType<typeof linkActs>
