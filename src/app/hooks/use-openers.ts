// What App opens over the chat: Settings (a project's, the Factory's), the Factory, the add-project and add-host
// dialogs and the host's card, with the current host they work on.
import type { Dispatch, SetStateAction } from 'react'

import { currentHost } from '../../client/sidebar.ts'
import { key, state } from '../../client/store.ts'
import type { ProjectId } from '../../protocol.ts'
import type { FactoryCounts } from '../factory.tsx'
import type { AddProject, OpenFactory, OpenSettings, SetDialog, SetScreen } from '../overlay.ts'
import { prefs } from '../prefs.ts'
import type { Anchor } from '../ui/menu.tsx'
import type { WsRow } from './use-workspace.ts'

export function useOpeners({
  wsRow,
  facN,
  setScreen,
  setDialog,
  setHostOpen,
}: {
  wsRow: WsRow | undefined
  facN: FactoryCounts
  setScreen: SetScreen
  setDialog: SetDialog
  setHostOpen: Dispatch<SetStateAction<{ host: string; at: Anchor } | null>>
}) {
  const settings: OpenSettings = (tab = 'general', extra = {}) =>
    setScreen({ k: 'settings', tab, host: extra.host ?? wsRow?.host.name, ...extra })
  const projectSettings = (host: string, id: ProjectId) => settings('project', { host, project: key(host, id) })
  const facSetUp = (host: string, id?: string) => settings('factory', { host, ...(id && { project: key(host, id) }) })
  // The Factory in a view; settings: the host's Factory page, on the first set-up project if one is.
  const openFactory: OpenFactory = (fv, pre, item) =>
    fv === 'settings'
      ? facN.first
        ? facSetUp(facN.first.host, facN.first.id)
        : settings('factory')
      : setScreen({ k: 'factory', fv, pre, ...(item && { item }) })
  const curH = currentHost(state.hosts, wsRow?.host.name, prefs().host),
    curHost = curH?.name ?? 'local'
  // No host on: Settings, whose Hosts list turns one on.
  // A path given (the palette's, a folder asked for) opens the Folder tab at it; else the tab used last.
  const addProject: AddProject = (host = curH?.name, q) =>
    host
      ? setDialog({ k: 'project', host, q: q ?? '~/', mode: q ? 'folder' : (prefs().addMode ?? 'folder') })
      : settings()
  // over Settings › Hosts, which lists the new host
  const addHost = () => (settings('hosts'), setDialog({ k: 'host' }))
  // the palette's: the current host's card, at its status bar chip (a tablet's), else at the rail's host switcher
  const hostCard = () => {
    const b = [
      document.querySelector(`.statusbar [data-host="${CSS.escape(curHost)}"]`),
      document.querySelector('.host-sw'),
    ]
      .map((x) => x?.getBoundingClientRect())
      .find((r) => r?.width)
    if (b) setHostOpen({ host: curHost, at: b })
  }
  return {
    settings,
    projectSettings,
    facSetUp,
    openFactory,
    curH,
    curHost,
    addProject,
    addHost,
    hostCard,
  }
}
