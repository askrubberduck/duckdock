import { useState } from 'react'

import { dockNone, takeFrom } from '../../client/dock-take.ts'
import { repoFirst } from '../../client/factory-keys.ts'
import { readFactory, useFactoryList } from '../../client/factory-reads.ts'
import { dockRead, patchDock } from '../../client/prefs.ts'
import { readHost, readSettings } from '../../client/scope.ts'
import { hostProjects } from '../../client/sidebar.ts'
import { notify, state } from '../../client/store.ts'
import { type Client, type HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type ProjectId, repoKey } from '../../protocol.ts'
import { type FacSettingsModel } from '../items/factory-settings.ts'
import { run } from '../nav.ts'
import { type Nav } from './use-nav.ts'

type FactorySettingsModel = Pick<Nav, 'pop' | 'setPop'> & {
  call: Client['call']
  client: Pick<Client, 'call' | 'on' | 'dockChanged'>
}
// dock.json missing or empty: the connected hosts that keep, or may keep, a copy that a save would replace.
export async function dockKeeps(call: Client['call'], hosts: HostState[]) {
  const d = dockRead()
  if (!dockNone(d)) return []
  const apps = await Promise.all(
    hosts
      .filter((h) => h.connected)
      .map((h) =>
        readSettings(call, h.name).then(
          (v) => ({ host: h.name, app: v.app }),
          () => ({ host: h.name, failed: true }),
        ),
      ),
  )
  return [...takeFrom(d, apps).flatMap((x) => x.hosts), ...apps.filter((x) => 'failed' in x).map((x) => x.host)]
}
// The host popup's factory settings: the view last read (settings.get of the host and a project, factory.list's out
// providers); open shows the popup at once and reads it, of the host's first project. app (All hosts): the app layer is
// dock.json's own, over the host's copy (a host a push missed has the old one); a project's repo layer too (dockRead). repo: the
// project column edits that layer; by default unless the local layer sets factory keys or roles (repoFirst).
export function useFactorySettings({ call, client, pop, setPop }: FactorySettingsModel) {
  const [got, setFs] = useState<Omit<FacSettingsModel, 'projects' | 'slots' | 'providers'>>()
  // the open popup's host's list, read while it is open (factory-reads.ts): its out providers
  const list = useFactoryList(client, pop?.k === 'menu' && pop.kind === 'facSettings' ? pop.host : undefined)?.v
  const fs = got && { ...got, providers: list?.providers ?? [] }
  const projectsOf = (host: string) => hostProjects(state.hosts.find((h) => h.name === host) ?? { projects: [] })
  const load = (host: string, project?: ProjectId, app = false, repo?: boolean) =>
    Promise.all([readHost(call, host, 'settings', project ? { project } : {}), readFactory(call, host)]).then(
      async ([view]) => {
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
          hostView: view,
          view: {
            ...view,
            ...(app && dock && { app: dock }),
            ...(key && dock && { repo: dock.repos?.[key] }),
          },
          // unparseable: said (its layers locked); none here while hosts keep a copy: offered back
          dockNote:
            file && ('error' in file || file.copy)
              ? 'error' in file
                ? file
                : { copy: true }
              : takes.length
                ? { takes, missing: !!file && 'missing' in file }
                : undefined,
        })
      },
    )
  // An All hosts edit: into dock.json (refused while it does not parse), then to every connected host; a miss, a notice.
  const dock = async (patch: unknown, ifEmpty?: boolean) => {
    patchDock(patch, undefined, undefined, ifEmpty)
    for (const f of (await client.dockChanged?.()) ?? []) notify(t('settings.dockFailed', f), 'error')
  }
  // The host popup's own rows of every host: refused while hosts keep a copy.
  const saveDock = async (patch: unknown) => {
    const keeps = await dockKeeps(call, state.hosts)
    if (keeps.length) throw new Error(t('settings.dockNone', { host: keeps.join(', ') }))
    return dock(patch)
  }
  const openFacSettings = (host: string) => {
    setPop({ k: 'menu', kind: 'facSettings', q: '', idx: 0, host })
    const same = fs?.host === host
    void run(load(host, same ? fs.project : projectsOf(host)[0]?.id, same && fs.app, same ? fs.repo : undefined))
  }
  return { fs, load, dock, saveDock, projectsOf, openFacSettings }
}
export type FactorySettingsHook = ReturnType<typeof useFactorySettings>
