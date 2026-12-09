// Keep warm (Session.keepWarm): while the chat waits for the human, a request shortly before its prompt cache lapses
// (Live.warm's ttl after its at) renews it, WARM_PINGS at most. No agent needs to run: the request
// is its own. A miss (it wrote more of the cache than it read: the cache had lapsed) or a failure stops them till
// the next turn.
import { addTokens, zeroTokens } from '../adapters/turn-usage.ts'
import { AGENT_TRAITS } from '../agents.ts'
import { settled, type Account, type Session, type SessionId, type TurnUsage } from '../protocol.ts'
import type { createAgent } from './sessions-agent.ts'
import { bgCount, type Live } from './sessions-live.ts'
import type { Deps } from './sessions.ts'

const WARM_PINGS = 12 // a chat's keep-warm requests at most, from its last turn

// limits: sessions-turns.ts idleLimits, read at each call (tests change it).
export function createKeepWarm(
  d: Pick<Deps, 'db' | 'redact'> & {
    warmChat: ReturnType<typeof createAgent>['warmChat']
    record: (
      s: Session,
      agentSession: string,
      turn: number,
      started: number | undefined,
      account: Account,
      usage: TurnUsage[],
    ) => void
    limits: { warmLeadMs: number }
  },
) {
  return function keepWarm(id: SessionId, l: Live, now: number, signal: AbortSignal) {
    const w = l.warm
    if (!w || w.busy || w.pings >= WARM_PINGS || now < w.at + w.ttl - d.limits.warmLeadMs) return
    if (l.ending || l.asks.size || l.shells?.size || bgCount(l)) return
    const s = d.db.get(id)
    if (!s?.keepWarm || !AGENT_TRAITS[s.agent].keepWarm || !settled(s.status)) return
    if (s.archivedAt || s.workspace.archivedAt) return
    w.busy = true
    void (async () => {
      const at = Date.now()
      try {
        const { session, usage } = await d.warmChat(s, signal)
        const unknown: Account = { id: 'unknown', agent: s.agent, kind: 'other' }
        d.record(s, session, 1, at, (await l.account?.catch(() => unknown)) ?? unknown, usage)
        if (l.warm !== w) return // a turn since: its own
        w.busy = undefined
        const t = usage.reduce((a, u) => addTokens(a, u.tokens), zeroTokens())
        if (t.cacheWrite > t.cacheRead) l.warm = undefined
        else (w.pings++, (w.at = at))
      } catch (e) {
        if (l.warm === w) l.warm = undefined
        console.warn(`duckdock hostd: keep warm of ${id}: ${d.redact(String((e as Error)?.message ?? e), l.secrets)}`)
      }
    })()
  }
}
