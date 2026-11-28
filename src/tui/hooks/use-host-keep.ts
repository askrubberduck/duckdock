import { useEffect, useState } from 'react'

import { readSettings } from '../../client/scope.ts'
import { type Client } from '../../client/types.ts'
import type { HostSettings } from '../../protocol.ts'

// /archive's host layers: each connected host's own settings (chat history, checkpoints), read when the view opens or
// a host connects, and after a change; setHost patches that host's (null: as on all hosts).
export function useHostKeep({ call, hosts, open }: { call: Client['call']; hosts: string[]; open: boolean }) {
  const [own, setOwn] = useState<Record<string, HostSettings>>({}) // absent: not read
  const load = (h: string) =>
    readSettings(call, h).then(
      (v) => setOwn((m) => ({ ...m, [h]: v.host })),
      () => {},
    )
  useEffect(() => void (open && hosts.forEach((h) => void load(h))), [open, hosts.join()])
  const setHost = (h: string, patch: Partial<Record<keyof HostSettings, unknown>>) =>
    call(h, 'settings.setHost', { patch }).then(() => load(h))
  return { own, setHost }
}
