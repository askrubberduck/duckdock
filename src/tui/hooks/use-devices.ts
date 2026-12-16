import { useState } from 'react'

import { useRemoteAccess } from '../../client/remote-access.ts'
import { msg } from '../../client/store.ts'
import { type Device } from '../../serve/devices.ts'
import { type panel } from '../../serve/panel.ts'

type DevicesModel = { remotePanel: ReturnType<typeof panel>; open: boolean }

export function useDevices(m: DevicesModel) {
  const { remotePanel, open } = m
  const [access, setAccess, stale] = useRemoteAccess(() => remotePanel.status(), open) // /devices' remote access, asked on open
  const [devList, setDevList] = useState<Device[] | string | null>(null) // /devices' paired devices, asked with it
  const [moving, setMoving] = useState<{ to: string; line?: string; missing?: string[] } | null>(null) // /devices' move
  // /devices (the "remote" lab): remote access on or off (remote-cli.ts, as `duckdock remote enable|disable`), and why it
  // serves no phone while on; serve --remote's paired devices (devices.ts, as `duckdock remote`, wherever the panel runs:
  // panel.ts): pair one (a name, then its code and the address as text), and each device with its last seen; enter on
  // one asks to revoke it. Last, where the panel runs: this Mac or a connected host; enter on another asks, then moves it
  // there (what that one lacks listed, nothing moved).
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
