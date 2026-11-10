import { useState } from 'react'

import { state } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { type ProjectId } from '../../protocol.ts'
import { type FacSettingsModel } from '../items/factory-settings.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type FactorySettingsModel = Pick<Nav, 'setPop'> & { call: Client['call'] }
// The host popup's factory settings: the view last read (settings.get of the host and a project, factory.list's out
// providers); open shows the popup at once and reads it, of the host's first project.
export function useFactorySettings({ call, setPop }: FactorySettingsModel) {
  const [fs, setFs] = useState<Omit<FacSettingsModel, 'projects' | 'slots'>>()
  const load = (host: string, project?: ProjectId) =>
    Promise.all([call(host, 'settings.get', project ? { project } : {}), call(host, 'factory.list', {})]).then(
      ([view, l]) => setFs({ host, project, view, providers: l.providers }),
    )
  const projectsOf = (host: string) => state.hosts.find((h) => h.name === host)?.projects ?? []
  const openFacSettings = (host: string) => {
    setPop({ k: 'menu', kind: 'facSettings', q: '', idx: 0, host })
    void run(load(host, fs?.host === host ? fs.project : projectsOf(host)[0]?.id))
  }
  return { fs, load, projectsOf, openFacSettings }
}
export type FactorySettings = ReturnType<typeof useFactorySettings>
