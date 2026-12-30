// What App opens over the chat: Settings (a project's, the Factory's), the Factory, the add-project and add-host
// dialogs and the host's card, with the current host they work on.
import type { Dispatch, SetStateAction } from 'react'

import type { ForemanRow } from '../../client/factory/foremen.ts'
import { type Feedback, feedbackUrl } from '../../client/feedback.ts'
import { currentHost } from '../../client/sidebar.ts'
import { key, state } from '../../client/store.ts'
import type { ProjectId } from '../../protocol.ts'
import { links } from '../chat/markdown.tsx'
import type { AddProject, OpenFactory, OpenSettings, SetDialog, SetScreen } from '../overlay.ts'
import { prefs } from '../prefs.ts'
import { isRemote, tauri } from '../tauri.ts'
import type { Anchor } from '../ui/menu.tsx'
import type { WsRow } from './use-workspace.ts'

export function useOpeners({
  wsRow,
  foremen,
  setScreen,
  setDialog,
  setHostOpen,
}: {
  wsRow: WsRow | undefined
  foremen: readonly ForemanRow[]
  setScreen: SetScreen
  setDialog: SetDialog
  setHostOpen: Dispatch<SetStateAction<{ host: string; at: Anchor } | null>>
}) {
  const settings: OpenSettings = (tab = 'general', extra = {}) =>
    setScreen({ k: 'settings', tab, host: extra.host ?? wsRow?.host.name, ...extra })
  const projectSettings = (host: string, id: ProjectId, sec?: string) =>
    settings('project', { host, project: key(host, id), ...(sec && { sec }) })
  const facSetUp = (host: string, id?: string) => settings('factory', { host, ...(id && { project: key(host, id) }) })
  const line = foremen.find((r) => r.projects.length)
  // The Factory in a view; settings: the host's Factory page, on the first set-up project if one is.
  const openFactory: OpenFactory = (fv, pre, item) =>
    fv === 'settings'
      ? line
        ? facSetUp(line.host, line.projects[0])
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
  // the palette's: the current host's card, at the rail's host switcher
  const hostCard = () => {
    const b = document.querySelector('.host-sw')?.getBoundingClientRect()
    if (b) setHostOpen({ host: curHost, at: b })
  }
  // a bug, an idea or a question: its page on GitHub (client/feedback.ts)
  const feedback = (kind: Feedback) =>
    links.app(
      feedbackUrl(kind, {
        client: tauri ? 'Desktop app' : isRemote ? 'Phone' : 'Web UI',
        hosts: state.hosts,
        host: wsRow?.host.name,
      }),
    )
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
    feedback,
  }
}
