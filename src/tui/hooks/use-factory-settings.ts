import { useState } from 'react'

import { patchDock, readDock } from '../../client/prefs.ts'
import { notify, state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type ProjectId } from '../../protocol.ts'
import { type FacSettingsModel } from '../items/factory-settings.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type FactorySettingsModel = Pick<Nav, 'setPop'> & { call: Client['call']; client: Pick<Client, 'dockChanged'> }
// The host popup's factory settings: the view last read (settings.get of the host and a project, factory.list's out
// providers); open shows the popup at once and reads it, of the host's first project. app (All hosts): the app layer is
// dock.json's own, over the host's copy (a host a push missed has the old one).
export function useFactorySettings({ call, client, setPop }: FactorySettingsModel) {
  const [fs, setFs] = useState<Omit<FacSettingsModel, 'projects' | 'slots'>>()
  const load = (host: string, project?: ProjectId, app = false) =>
    Promise.all([call(host, 'settings.get', project ? { project } : {}), call(host, 'factory.list', {})]).then(
      ([view, l]) =>
        setFs({
          host,
          project,
          app,
          view: app ? { ...view, app: readDock() ?? view.app } : view,
          providers: l.providers,
        }),
    )
  // An All hosts edit: into dock.json (refused while it does not parse), then to every connected host; a miss, a notice.
  const dock = async (patch: unknown) => {
    patchDock(patch)
    for (const f of (await client.dockChanged?.()) ?? []) notify(t('settings.dockFailed', f), 'error')
  }
  const projectsOf = (host: string) => state.hosts.find((h) => h.name === host)?.projects ?? []
  const openFacSettings = (host: string) => {
    setPop({ k: 'menu', kind: 'facSettings', q: '', idx: 0, host })
    void run(load(host, fs?.host === host ? fs.project : projectsOf(host)[0]?.id, fs?.host === host && fs.app))
  }
  return { fs, load, dock, projectsOf, openFacSettings }
}
export type FactorySettings = ReturnType<typeof useFactorySettings>
