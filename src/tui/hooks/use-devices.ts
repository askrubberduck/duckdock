import { useEffect, useRef, useState } from 'react'

import { notServing } from '../../client/look.ts'
import { msg } from '../../client/store.ts'
import { type Device } from '../../serve/devices.ts'
import { type panel } from '../../serve/panel.ts'
import { type RemoteStatus } from '../../serve/remote-cli.ts'

type DevicesModel = { remotePanel: ReturnType<typeof panel>; open: boolean }

export function useDevices(m: DevicesModel) {
  const { remotePanel, open } = m
  const [access, putAccess] = useState<RemoteStatus | string | null>(null) // /devices' remote access, asked on open; a string: its error
  // Each write counts: a poll's answer that comes after a newer write (a toggle, a move) is dropped.
  const writes = useRef(0)
  const setAccess = (s: RemoteStatus | string) => (writes.current++, putAccess(s))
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

  // Open, on and not serving: the status again 3 s after the last answer (the app's period), one at a time, so the Add
  // row comes once the node is up. Stopped when the popup closes or access is off or serving; an answer after that, or
  // after a newer write, is dropped.
  const down = open && typeof access === 'object' && !!access && !!notServing(access)
  useEffect(() => {
    if (!down) return
    let stop = false,
      timer: ReturnType<typeof setTimeout>
    const next = () =>
      (timer = setTimeout(() => {
        const at = writes.current
        void remotePanel
          .status()
          .then(
            (s) => void (!stop && writes.current === at && setAccess(s)),
            () => {},
          )
          .finally(() => void (stop || next()))
      }, 3000))
    next()
    return () => ((stop = true), clearTimeout(timer))
  }, [down])

  return { access, setAccess, devList, moving, setMoving, refreshDevices }
}
export type Devices = ReturnType<typeof useDevices>
