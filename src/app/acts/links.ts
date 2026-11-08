// How App opens things outside it: an editor, a workspace's view.
import { notify, notifyAct, wsLabel } from '../../client/store.ts'
import { track } from '../../client/views.ts'
import { t } from '../../i18n/index.ts'
import type { Workspace } from '../../protocol.ts'
import { links } from '../markdown.tsx'
import { run, type Client } from '../modals.tsx'
import { prefs } from '../prefs.ts'

// What linkActs reads from App.
export type LinkDeps = {
  client: Client
  call: Client['call']
  viewFailed: (host: string, name: string, key: string, log: string) => void
  errText: (e: unknown, name: string) => string
}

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
  const wsViewRun = (host: string, w: Workspace, name: string) =>
    void track(
      host,
      w.id,
      name,
      deps
        .call(host, 'view.run', { workspace: w.id, name })
        .then((s) => (s.state === 'failed' ? Promise.reject(new Error(s.log ?? '')) : s)),
    ).then(
      () =>
        notifyAct(t('view.toastReady', { name, key: wsLabel(w) }), 'ok', t('view.open'), () =>
          wsViewOpen(host, w, name),
        ),
      (e) => deps.viewFailed(host, name, wsLabel(w), deps.errText(e, name)),
    )
  const wsViewOpen = (host: string, w: Workspace, name: string) =>
    void track(host, w.id, name, deps.call(host, 'view.open', { workspace: w.id, name })).then(
      ({ port }) => links.view({ host, port, name, target: wsLabel(w), at: { workspace: w.id } }),
      (e) => deps.viewFailed(host, name, wsLabel(w), deps.errText(e, name)),
    )
  return { openEditor, wsViewRun, wsViewOpen }
}
export type LinkActs = ReturnType<typeof linkActs>
