import { useCallback, useEffect, useEffectEvent } from 'react'

import type { Reading } from '../../client/agents/accounts.ts'
import { loadUsage, useDomainValue, type scope } from '../../client/scope.ts'
import type { Client } from '../../client/types.ts'
import { AGENTS } from '../../protocol.ts'

export function useHostUsage(call: Client['call'], host?: string) {
  const select = useCallback(
    (s: ReturnType<typeof scope.read<'hosts'>>) =>
      s.order.filter((h) => (host === undefined || h === host) && s.by[h]?.up),
    [host],
  )
  const hosts = useDomainValue('hosts', select)
  const offline = useDomainValue('hosts', (s) => s.order.filter((h) => !s.by[h]?.up))
  const usage = useDomainValue('hosts', (s) => Object.fromEntries(hosts.map((h) => [h, s.by[h]?.usage])))
  const readings = hosts.flatMap((h) =>
    AGENTS.map((agent): Reading => ({ host: h, agent, u: usage[h]?.[agent] ?? null })),
  )
  const read = (refresh = false) => {
    for (const h of hosts) for (const agent of AGENTS) void loadUsage(call, h, agent, refresh)
  }
  const readOnHostChange = useEffectEvent(() => read())
  useEffect(() => readOnHostChange(), [hosts])
  return { hosts, offline, readings, read }
}
