import { useState } from 'react'

import { useRemoteAccess } from '../../client/remote-access.ts'
import { msg } from '../../client/store.ts'
import { type Device } from '../../serve/remote/devices.ts'
import { type panel } from '../../serve/remote/panel.ts'

type DevicesModel = { remotePanel: ReturnType<typeof panel>; open: boolean }

export function useDevices(m: DevicesModel) {
  const { remotePanel, open } = m
  const [access, setAccess, stale] = useRemoteAccess(() => remotePanel.status(), open) // /devices' remote access, asked on open
  const [devList, setDevList] = useState<Device[] | string | null>(null) // /devices' paired devices, asked with it
  const [moving, setMoving] = useState<{ to: string; line?: string; missing?: string[] } | null>(null) // /devices' move
  // The status, then the paired devices (devices.ts), wherever the panel runs (panel.ts); items/devices.ts has the rows.
  const refreshDevices = () =>
    remotePanel
      .status()
      .then(
        (s) => (setAccess(s), remotePanel.list()),
        (e) => (setAccess(msg(e)), null),
      )
      .then(
        (l) => l && setDevList(l),
        (e) => setDevList(msg(e)),
      )

  return { access, setAccess, stale, devList, moving, setMoving, refreshDevices }
}
export type Devices = ReturnType<typeof useDevices>
