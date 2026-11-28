import { ttlCache } from '../cache.ts'
import { readSettings } from '../client/scope.ts'
import { changed } from '../client/store.ts'
// agent.models per host, agent and project, fetched on first need and again LIST_TTL after (hostd caches 10 min
// too). A failure lists what it had (nothing at first) and asks again only after LIST_RETRY: a render that asks
// must never become a call loop when the host refuses.
import type { Client } from '../client/types.ts'
import { AGENTS, agentOn, type AgentKind, type AgentOption, type ModelInfo, type ProjectId } from '../protocol.ts'

export const LIST_TTL = 10 * 60_000,
  LIST_RETRY = 30_000
// models null: never loaded; until: when to ask again (Infinity while in flight).
export const listings = new Map<string, { models: ModelInfo[] | null; options?: AgentOption[]; until: number }>()
export function listing(
  call: Client['call'],
  host: string,
  agent: AgentKind,
  project?: ProjectId,
  now = Date.now(),
): ModelInfo[] {
  const k = `${host}/${agent}/${project ?? ''}`
  const x = listings.get(k)
  if (!x || now >= x.until) {
    const models = x?.models ?? null,
      options = x?.options
    listings.set(k, { models, options, until: Infinity })
    void call(host, 'agent.models', { agent, ...(project && { project }) })
      .then(
        (r) => listings.set(k, { models: r.models, options: r.options, until: Date.now() + LIST_TTL }),
        () => listings.set(k, { models, options, until: Date.now() + LIST_RETRY }),
      )
      .then(changed)
  }
  return x?.models ?? []
}
// The agent's advertised options, from the same listing.
export function listingOptions(
  call: Client['call'],
  host: string,
  agent: AgentKind,
  project?: ProjectId,
): AgentOption[] {
  listing(call, host, agent, project)
  return listings.get(`${host}/${agent}/${project ?? ''}`)?.options ?? []
}
// The agents turned off on a host, as its settings say (agentOn), asked again LIST_RETRY after: the models menu hides
// them. A setting, not host.status: that one probes every agent's login.
const offs = ttlCache<Promise<AgentKind[]>>(LIST_RETRY, 100)
const offNow = new Map<string, AgentKind[]>()
export function offOn(call: Client['call'], host: string): AgentKind[] {
  void offs
    .once(host, false, () =>
      Promise.resolve(readSettings(call, host)).then((v) => AGENTS.filter((a) => !agentOn(v.host, a))),
    )
    .then((l) => {
      if (offNow.get(host)?.join() === l.join()) return
      offNow.set(host, l)
      changed()
    })
    .catch(() => {}) // asked again after LIST_RETRY
  return offNow.get(host) ?? []
}
