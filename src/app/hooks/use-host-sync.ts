import { useEffect, useRef } from 'react'

import { state } from '../../client/store.ts'
import type { Client, Overlay } from '../modals.tsx'
import { canSeed, loadStatus, needsSeed, seedLoadout, setLoadout } from '../models.tsx'
import { prefs, setPrefs } from '../prefs.ts'
// App's hosts kept in step: the open workspace's host made the current one, the loadout seeded on the first run,
// and what a host can run read again as settings close, it connects or the window comes back.
import type { WsRow } from './use-workspace.ts'

export function useHostSync({
  overlay,
  wsRow,
  call,
  settled,
}: {
  overlay: Overlay | null
  wsRow: WsRow | undefined
  call: Client['call']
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

  // First run: the loadout is seeded once from the connected hosts' model settings (local's, when it has a row).
  const seeding = useRef(false)
  const connected = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => {
    if (!needsSeed() || seeding.current || !canSeed(state.hosts)) return
    seeding.current = true
    void Promise.all(
      connected.map((h) =>
        call(h, 'settings.get', {}).then(
          (v) => ({ name: h, settings: v.host }),
          () => null,
        ),
      ),
    )
      .then((r) => void (needsSeed() && setLoadout(seedLoadout(r.filter((x) => x !== null)), true)))
      .finally(() => (seeding.current = false))
  }, [connected.join(), needsSeed()])
  // Leaving settings, the host (re)connecting, the window coming back: a login or install there or elsewhere may have
  // changed what this host can run.
  const statusHost = wsRow?.host.connected ? wsRow.host.name : null
  useEffect(
    () => void (!overlay && statusHost && loadStatus(call, statusHost, true)),
    [overlay?.k === 'settings', statusHost],
  )
  useEffect(
    () =>
      void (
        state.hosts.every((h) => !h.projects.length)
        && state.hosts.some((h) => h.name === 'local')
        && loadStatus(call, 'local', true)
      ),
    [overlay?.k === 'settings', connected.join()],
  )
  useEffect(() => {
    const back = () => statusHost && loadStatus(call, statusHost, true)
    addEventListener('focus', back)
    return () => removeEventListener('focus', back)
  }, [statusHost])
  return { connected }
}
