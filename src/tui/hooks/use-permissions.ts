import { useEffect, useState } from 'react'

import {
  readHostRules,
  setAgentRounds,
  setCodexServer,
  setHostRule,
  setReviewer,
  type HostRules,
} from '../../client/rules-edit.ts'
import type { Client, HostState } from '../../client/types.ts'
import type { GateConfig } from '../../protocol.ts'
import type { PermissionRule } from '../../settings-schema.ts'

// /permissions: each connected host's rules (readHostRules), read when the view opens or a host connects, and after
// a save; save writes one rule of a host's own, by name, review the host's reviewer.
export function usePermissions({ call, hosts, open }: { call: Client['call']; hosts: HostState[]; open: boolean }) {
  const [rules, setRules] = useState<Record<string, HostRules>>({})
  const load = (h: HostState) =>
    readHostRules(call, h.name, h.projects).then(
      (r) => setRules((m) => ({ ...m, [h.name]: r })),
      () => {},
    )
  const up = hosts.filter((h) => h.connected)
  useEffect(() => void (open && up.forEach((h) => void load(h))), [open, up.map((h) => h.name).join()])
  const reread = (host: string) => () => {
    const h = hosts.find((x) => x.name === host)
    return h && load(h)
  }
  const save = (host: string, k: string, r: PermissionRule | null) => setHostRule(call, host, k, r).then(reread(host))
  const review = (host: string, c: GateConfig | null) => setReviewer(call, host, c).then(reread(host))
  const codexServer = (host: string, on: boolean) => setCodexServer(call, host, on).then(reread(host))
  const agentRounds = (host: string, n: number | null) => setAgentRounds(call, host, n).then(reread(host))
  return { rules, save, review, codexServer, agentRounds }
}
