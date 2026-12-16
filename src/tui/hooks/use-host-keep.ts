import { useEffect } from 'react'

import { useViewReads } from '../../client/scope.ts'
import { type Client } from '../../client/types.ts'
import type { HostSettings } from '../../protocol.ts'

// /archive's host layers: each connected host's own settings (chat history, checkpoints) as the hosts domain last read
// them, read again when the view opens or a host connects, and after a change; setHost patches that host's (null: as
// on all hosts).
export function useHostKeep({ call, hosts, open }: { call: Client['call']; hosts: string[]; open: boolean }) {
  const r = useViewReads(call, 'settings', hosts, true)
  const own = Object.fromEntries(Object.entries(r.known).map(([h, v]) => [h, v.host])) // absent: not read
  const load = (h: string) => r.read(h).catch(() => {})
  useEffect(() => void (open && hosts.forEach((h) => void load(h))), [open, hosts.join()])
  const setHost = (h: string, patch: Partial<Record<keyof HostSettings, unknown>>) =>
    call(h, 'settings.setHost', { patch }).then(() => load(h))
  return { own, setHost }
}
