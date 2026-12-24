import { notify, run } from '../../client/notices.ts'
// How App opens things outside it: an editor.
import { t } from '../../i18n/index.ts'
import type { WsClient } from '../app-types.ts'
import { prefs } from '../prefs.ts'

// What linkActs reads from App.
type LinkDeps = { client: WsClient }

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
  return { openEditor }
}
export type LinkActs = ReturnType<typeof linkActs>
