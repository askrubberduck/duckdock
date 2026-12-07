import { useEffect, useRef, useState } from 'react'

import { loadStatus, loadUpdates, useDomainValue } from '../../client/scope.ts'
import { msg, state } from '../../client/store.ts'
import type { Client } from '../../client/types.ts'
import type { HostStatus } from '../../protocol.ts'

export type Known = { st: HostStatus | null; err: string; at?: number }

// Every host's host.status for a HostsTable, read as a host connects; ask reads one again.
export function useHostStatuses(client: Client) {
  // each host's host.status as the hosts domain keeps it (references and times only: a load tick renders nothing),
  // beside this page's own failed reads (another page's failure is not this page's)
  const got = useDomainValue('hosts', (s) =>
    state.hosts.flatMap((o) => {
      const e = s.by[o.name],
        a = e?.reads.status,
        v = e?.up && a?.stale ? null : a?.v // kept from before a drop: not live till a read after the return lands
      return [v ?? null, v && a ? a.at : 0]
    }),
  )
  const [errs, setErrs] = useState<Record<string, string>>({})
  const sts: Record<string, Known> = Object.fromEntries(
    state.hosts.flatMap((o, i): [string, Known][] => {
      const st = got[2 * i] as HostStatus | null,
        err = errs[o.name] ?? ''
      return st || err ? [[o.name, { st, err, at: (got[2 * i + 1] as number) || undefined }]] : []
    }),
  )
  const asked = useRef(new Map<string, boolean>()),
    updated = useRef(new Set<string>())
  const ask = (n: string, refresh = false) =>
    loadStatus(client.call, n, refresh).then(
      () => setErrs(({ [n]: _, ...o }) => o),
      (e: unknown) => setErrs((o) => ({ ...o, [n]: msg(e) })),
    )
  const links = state.hosts.map((o) => `${o.name}:${o.connected}`).join()
  useEffect(() => {
    for (const o of state.hosts) {
      if (asked.current.get(o.name) !== o.connected) {
        asked.current.set(o.name, o.connected)
        if (o.connected) void ask(o.name)
      }
      if (o.connected && !updated.current.has(o.name)) (updated.current.add(o.name), void loadUpdates(client, o.name))
    }
  }, [links])
  return { sts, ask }
}
