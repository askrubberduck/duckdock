import { ttlCache } from '../cache.ts'
import { LIST_RETRY, readSettings } from '../client/scope.ts'
import { changed } from '../client/store.ts'
import type { Client } from '../client/types.ts'
import { AGENTS, agentOn, type AgentKind } from '../protocol.ts'

// The agents turned off on a host, as its settings say (agentOn), asked again LIST_RETRY after: the models menu hides
// them. A setting, not host.status: that one probes every agent's login.
const offs = ttlCache<Promise<AgentKind[]>>(LIST_RETRY, 100)
const offNow = new Map<string, AgentKind[]>()
export function offOn(call: Client['call'], host: string): AgentKind[] {
  void offs
    .once(host, false, () => readSettings(call, host).then((v) => AGENTS.filter((a) => !agentOn(v.host, a))))
    .then((l) => {
      if (offNow.get(host)?.join() === l.join()) return
      offNow.set(host, l)
      changed()
    })
    .catch(() => {}) // asked again after LIST_RETRY
  return offNow.get(host) ?? []
}
