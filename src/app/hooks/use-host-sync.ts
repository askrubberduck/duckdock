import { useEffect } from 'react'

import { refreshStatus } from '../../client/scope.ts'
import { state } from '../../client/store.ts'
import type { WsClient } from '../app-types.ts'
import type { Overlay } from '../overlay.ts'
import { prefs, setPrefs } from '../prefs.ts'
// App's hosts kept in step: the open workspace's host made the current one, and what a host can run read again as
// settings close, it connects or the window comes back.
import type { WsRow } from './use-workspace.ts'

export function useHostSync({
  overlay,
  wsRow,
  call,
  settled,
}: {
  overlay: Overlay | null
  wsRow: WsRow | undefined
  call: WsClient['call']
  settled: boolean
}) {
  // Opening a workspace anywhere (a pick, the palette, a restore) makes its host the current one and its last there; not
  // the store's first selection before the restore (settled), which would overwrite that host's last.
  const openAt = wsRow && ([wsRow.host.name, wsRow.ws.id] as const)
  useEffect(() => {
    const [h, w] = openAt ?? []
    if (settled && h && w && (prefs().host !== h || prefs().lastWs[h] !== w))
      setPrefs({ host: h, lastWs: { ...prefs().lastWs, [h]: w } })
  }, [openAt?.[0], openAt?.[1], settled])

  const connected = state.hosts.filter((h) => h.connected).map((h) => h.name)
  // Leaving settings, the host (re)connecting, the window coming back: a login or install there or elsewhere may have
  // changed what this host can run.
  const statusHost = wsRow?.host.connected ? wsRow.host.name : null
  useEffect(
    () => void (!overlay && statusHost && refreshStatus(call, statusHost)),
    [overlay?.k === 'settings', statusHost],
  )
  useEffect(
    () =>
      void (
        state.hosts.every((h) => !h.projects.length)
        && state.hosts.some((h) => h.name === 'local')
        && refreshStatus(call, 'local')
      ),
    [overlay?.k === 'settings', connected.join()],
  )
  useEffect(() => {
    const back = () => statusHost && refreshStatus(call, statusHost)
    addEventListener('focus', back)
    return () => removeEventListener('focus', back)
  }, [statusHost])
  return { connected }
}
