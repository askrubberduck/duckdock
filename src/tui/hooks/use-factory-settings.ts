import { useState } from 'react'

import { dockNone, takeFrom } from '../../client/dock-take.ts'
import { repoFirst } from '../../client/factory-keys.ts'
import { dockRead, patchDock } from '../../client/prefs.ts'
import { readSettings } from '../../client/scope.ts'
import { hostProjects } from '../../client/sidebar.ts'
import { notify, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type ProjectId, repoKey } from '../../protocol.ts'
import { type FacSettingsModel } from '../items/factory-settings.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type FactorySettingsModel = Pick<Nav, 'setPop'> & { call: Client['call']; client: Pick<Client, 'dockChanged'> }
// The host popup's factory settings: the view last read (settings.get of the host and a project, factory.list's out
// providers); open shows the popup at once and reads it, of the host's first project. app (All hosts): the app layer is
// dock.json's own, over the host's copy (a host a push missed has the old one); a project's repo layer too (dockRead). repo: the
// project column edits that layer; by default unless the local layer sets factory keys or roles (repoFirst).
export function useFactorySettings({ call, client, setPop }: FactorySettingsModel) {
  const [fs, setFs] = useState<Omit<FacSettingsModel, 'projects' | 'slots'>>()
  const projectsOf = (host: string) => hostProjects(state.hosts.find((h) => h.name === host) ?? { projects: [] })
  const load = (host: string, project?: ProjectId, app = false, repo?: boolean) =>
    Promise.all([call(host, 'settings.get', project ? { project } : {}), call(host, 'factory.list', {})]).then(
      async ([view, l]) => {
        const key =
          (project && repoKey(projectsOf(host).find((p) => p.id === project)?.approvedOrigin ?? null)) || undefined
        const file = app || key ? dockRead() : undefined
        const dock = file && 'dock' in file ? file.dock : undefined
        // none here: every connected host's copy, to take back (this host's from its view)
        const apps = dockNone(file)
          ? await Promise.all(
              state.hosts
                .filter((h) => h.connected)
                .map((h) =>
                  h.name === host
                    ? Promise.resolve({ host, app: view.app })
                    : readSettings(call, h.name).then(
                        (v) => ({ host: h.name, app: v.app }),
                        () => ({ host: h.name }),
                      ),
                ),
            )
          : []
        const takes = takeFrom(file, apps)
        setFs({
          host,
          project,
          app,
          repoKey: key,
          repo: !!key && (repo ?? repoFirst(view.local)),
          view: {
            ...view,
            ...(app && dock && { app: dock }),
            ...(key && dock && { repo: dock.repos?.[key] }),
          },
          // unparseable: said (its layers locked); none here while hosts keep a copy: offered back
          dockNote:
            file && 'error' in file ? file : takes.length ? { takes, missing: !!file && 'missing' in file } : undefined,
          providers: l.providers,
        })
      },
    )
  // An All hosts edit: into dock.json (refused while it does not parse), then to every connected host; a miss, a notice.
  const dock = async (patch: unknown, ifEmpty?: boolean) => {
    patchDock(patch, undefined, undefined, ifEmpty)
    for (const f of (await client.dockChanged?.()) ?? []) notify(t('settings.dockFailed', f), 'error')
  }
  const openFacSettings = (host: string) => {
    setPop({ k: 'menu', kind: 'facSettings', q: '', idx: 0, host })
    const same = fs?.host === host
    void run(load(host, same ? fs.project : projectsOf(host)[0]?.id, same && fs.app, same ? fs.repo : undefined))
  }
  return { fs, load, dock, projectsOf, openFacSettings }
}
export type FactorySettings = ReturnType<typeof useFactorySettings>
