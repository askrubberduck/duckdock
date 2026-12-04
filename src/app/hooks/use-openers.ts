// What App opens in the overlay: Settings (a project's, the Factory's), the Factory, the add-project and add-host
// dialogs and the host's card, with the current host they work on and the views (lab) toasts.
import type { Dispatch, SetStateAction } from 'react'

import { currentHost } from '../../client/sidebar.ts'
import { key, msg, notifyAct, state } from '../../client/store.ts'
import type { HostState } from '../../client/types.ts'
import { lastLine } from '../../client/views.ts'
import { t } from '../../i18n/index.ts'
import type { Project, ProjectId } from '../../protocol.ts'
import type { FactoryCounts } from '../factory.tsx'
import type { AddProject, OpenFactory, OpenSettings } from '../main.tsx'
import { lab } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { prefs } from '../prefs.ts'
import { isRemote } from '../tauri.ts'
import type { Anchor } from '../ui/menu.tsx'
import type { WsRow } from './use-workspace.ts'

export function useOpeners({
  wsRow,
  facN,
  setOverlay,
  setHostOpen,
}: {
  wsRow: WsRow | undefined
  facN: FactoryCounts
  setOverlay: Dispatch<SetStateAction<Overlay | null>>
  setHostOpen: Dispatch<SetStateAction<{ host: string; at: Anchor } | null>>
}) {
  const settings: OpenSettings = (tab = 'general', extra = {}) =>
    setOverlay({ k: 'settings', tab, host: extra.host ?? wsRow?.host.name, ...extra })
  const facProject = (host: string, id: ProjectId) => settings('project', { host, project: key(host, id) })
  const projectSettings = (host: string, p: Project) => facProject(host, p.id)
  const facSetUp = (host: string, id?: string) => settings('factory', { host, ...(id && { project: key(host, id) }) })
  // The Factory in a view; settings: the host's Factory page, on the first set-up project if one is.
  const openFactory: OpenFactory = (fv, pre, item) =>
    fv === 'settings'
      ? facN.first
        ? facSetUp(facN.first.host, facN.first.id)
        : settings('factory')
      : setOverlay({ k: 'factory', fv, pre, ...(item && { item }) })
  // Its lab turned off elsewhere (the TUI, another window): the open Factory closes, the page under it returns.
  const facLab = lab('factory')
  // Views (the "views" lab): a workspace's from its menu and the palette; their builds' ends as toasts. Not on a
  // paired device: a view is a port forwarded to the Mac (url.forward).
  const viewsOn = lab('views') && !isRemote
  const viewFailed = (host: string, name: string, key: string, log: string) =>
    notifyAct(t('view.toastFailed', { name, key, line: lastLine(log) }), 'error', t('view.log'), () =>
      setOverlay({ k: 'viewLog', title: t('view.logTitle', { name, key }), log }),
    )
  const errText = (e: unknown, name: string) => msg(e).replace(`${name} failed: `, '')
  const viewsOf = (h: HostState, projectId: string) =>
    viewsOn ? (h.projects.find((p) => p.id === projectId)?.views ?? []) : []
  const curH = currentHost(state.hosts, wsRow?.host.name, prefs().host),
    curHost = curH?.name ?? 'local'
  // No host on: Settings, whose Hosts list turns one on.
  // A path given (the palette's, a folder asked for) opens the Folder tab at it; else the tab used last.
  const addProject: AddProject = (host = curH?.name, q) =>
    host
      ? setOverlay({ k: 'project', host, q: q ?? '~/', mode: q ? 'folder' : (prefs().addMode ?? 'folder') })
      : settings()
  const addHost = () => setOverlay({ k: 'host' })
  // the palette's: the current host's card, at its chip
  const hostCard = () => {
    const b = document.querySelector(`.statusbar [data-host="${CSS.escape(curHost)}"]`)
    if (b) setHostOpen({ host: curHost, at: b.getBoundingClientRect() })
  }
  return {
    settings,
    facProject,
    projectSettings,
    facSetUp,
    openFactory,
    facLab,
    viewsOn,
    viewFailed,
    errText,
    viewsOf,
    curH,
    curHost,
    addProject,
    addHost,
    hostCard,
  }
}
