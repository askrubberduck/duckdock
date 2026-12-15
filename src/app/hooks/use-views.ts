// The views lab: a workspace's views and their builds' ends as toasts.
import type { Dispatch, SetStateAction } from 'react'

import { notify } from '../../client/notices.ts'
import type { HostState } from '../../client/types.ts'
import { lastLine, viewCause } from '../../client/views.ts'
import { t } from '../../i18n/index.ts'
import { lab } from '../models.tsx'
import type { Overlay } from '../overlay.ts'
import { isRemote } from '../tauri.ts'

export function useViews({ setOverlay }: { setOverlay: Dispatch<SetStateAction<Overlay | null>> }) {
  // Views (the "views" lab): a workspace's from its menu and the palette; their builds' ends as toasts. Not on a
  // paired device: a view is a port forwarded to the Mac (url.forward).
  const viewsOn = lab('views') && !isRemote
  const viewFailed = (host: string, name: string, key: string, log: string) =>
    notify(t('view.toastFailed', { name, key, line: lastLine(log) }), 'error', {
      act: {
        label: t('view.log'),
        run: () => setOverlay({ k: 'viewLog', title: t('view.logTitle', { name, key }), log }),
      },
      cause: viewCause(host, key, name),
    })
  const viewsOf = (h: HostState, projectId: string) =>
    viewsOn ? (h.projects.find((p) => p.id === projectId)?.views ?? []) : []
  return { viewsOn, viewFailed, viewsOf }
}
