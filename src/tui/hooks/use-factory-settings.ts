import { useState } from 'react'

import { dockNone, takeFrom } from '../../client/dock-take.ts'
import { useCapacity, useOwnPolicy } from '../../client/factory-reads.ts'
import { notify } from '../../client/notices.ts'
import { dockRead, patchDock } from '../../client/prefs.ts'
import { readHost, readSettings } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import { type Client, type HostState } from '../../client/types.ts'
import { t } from '../../i18n/index.ts'
import { type SettingsView } from '../../protocol.ts'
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
// The host popup's factory settings: the host's view last read, the app layer dock.json's own over the host's copy (a
// host a push missed has the old one); the capacity of every connected host, read while the popup is open. open shows
// the popup at once and reads the view.
export function useFactorySettings({ call, client, pop, setPop }: FactorySettingsModel) {
  const [fs, setFs] = useState<{ host: string; view: SettingsView }>()
  const groups = useCapacity(client, pop?.k === 'menu' && pop.kind === 'facSettings')
  const own = useOwnPolicy()
  const load = (host: string) =>
    readHost(call, host, 'settings', {}).then((view) => {
      const file = dockRead()
      setFs({ host, view: { ...view, ...('dock' in file && { app: file.dock }) } })
    })
  // An All hosts edit: into dock.json (refused while it does not parse), then to every connected host; a miss, a notice.
  const dock = async (patch: unknown) => {
    patchDock(patch)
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
    void run(load(host))
  }
  return { fs, groups, own, load, dock, saveDock, openFacSettings }
}
export type FactorySettingsHook = ReturnType<typeof useFactorySettings>
