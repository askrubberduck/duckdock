import { useState } from 'react'

import { msg } from '../../client/store.ts'
import { type Device } from '../../serve/devices.ts'
import { type panel } from '../../serve/panel.ts'
import { type RemoteStatus } from '../../serve/remote-cli.ts'

type DevicesModel = { remotePanel: ReturnType<typeof panel> }

export function useDevices(m: DevicesModel) {
  const { remotePanel } = m
  const [access, setAccess] = useState<RemoteStatus | string | null>(null) // /devices' remote access, asked on open; a string: its error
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

  return { access, setAccess, devList, moving, setMoving, refreshDevices }
}
export type Devices = ReturnType<typeof useDevices>
