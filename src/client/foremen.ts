// The foreman of each host, one for all its projects, as the lists of bots show it: what waits for the human there.
import type { ProjectId } from '../protocol.ts'
import { useFactoryCounts } from './factory-reads.ts'
import { needsYou } from './lane.ts'
import { scope } from './scope.ts'
import { state } from './store.ts'
import type { Client } from './types.ts'

// projects: those with a line; needs: what its page asks, chats that wait for an approval too; own: those of the factory
// alone, as serve's push counts them.
export type ForemanRow = { host: string; projects: ProjectId[]; needs: number; own: number }

const countsAt = (host: string) => scope.read('hosts').by[host]?.reads.counts?.v
// Whether the human may call it in a chat of the project.
export const foremanIn = (host: string, project: ProjectId) => !!countsAt(host)?.projects[project]?.foreman

// rows: the connected hosts with a foreman to talk to, or with something of the factory that waits (a broken setting, on
// no line yet). read: each host has answered. The factory's wire gets no compatibility, and the page may be of another
// build than its machine's hostd: an answer that does not read shows no foreman, and never takes the app down.
export type Foremen = { rows: ForemanRow[]; read: boolean }
export function useForemen(client: Pick<Client, 'call' | 'on'>, on: boolean): Foremen {
  const up = on ? state.hosts.filter((h) => h.connected) : [],
    counts = useFactoryCounts(
      client,
      up.map((h) => h.name),
      on,
    )
  const rows = up.flatMap((h, n): ForemanRow[] => {
    const r = counts[n]
    if (!r) return []
    try {
      const projects = h.projects.map((p) => p.id).filter((id) => r.projects[id]?.foreman !== undefined),
        own = needsYou(r)
      return projects.length + own > 0 ? [{ host: h.name, projects, needs: needsYou(r, h.sessions), own }] : []
    } catch {
      return []
    }
  })
  return { rows, read: up.length > 0 && counts.every((x) => x !== null) }
}
export const foremenNeeds = (rows: readonly ForemanRow[]) => rows.reduce((n, r) => n + r.needs, 0)
