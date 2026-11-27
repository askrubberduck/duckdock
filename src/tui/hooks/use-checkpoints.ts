import { useEffect, useState } from 'react'

import { type Client } from '../../client/types.ts'
import type { HostSettings } from '../../protocol.ts'

// /archive's checkpoints to origin: each connected host's own (its host settings), read when the view opens or a host
// connects, and after a change; set writes that host's checkpoints.on (null drops it: off, the default), setEvery its
// interval in minutes (null: the default).
export function useCheckpoints({ call, hosts, open }: { call: Client['call']; hosts: string[]; open: boolean }) {
  const [checkpoints, setCp] = useState<Record<string, HostSettings['checkpoints']>>({})
  const load = (h: string) =>
    call(h, 'settings.get', {}).then(
      (v) => setCp((m) => ({ ...m, [h]: v.host.checkpoints ?? {} })), // {}: read, off; absent: not read
      () => {},
    )
  useEffect(() => void (open && hosts.forEach((h) => void load(h))), [open, hosts.join()])
  const setCheckpoints = (h: string, on: boolean) =>
    call(h, 'settings.setHost', { patch: { checkpoints: { on: on || null } } }).then(() => load(h))
  const setEvery = (h: string, every: number | null) =>
    call(h, 'settings.setHost', { patch: { checkpoints: { every } } }).then(() => load(h))
  return { checkpoints, setCheckpoints, setEvery }
}
