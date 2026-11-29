import { useState, useEffect, useRef } from 'react'

import { readFactory, useBuildingViews, useFactoryLists } from '../../client/factory-reads.ts'
import { lineProjects } from '../../client/lane.ts'
import { loadsOf, NO_METRICS, readMetrics, type MetricsData } from '../../client/metrics.ts'
import { peekTickets, useHostsLoad } from '../../client/scope.ts'
import { loadTickets } from '../../client/store.ts'
import { type Client } from '../../client/types.ts'
import { onViewEnd } from '../../client/views.ts'
import { type Result } from '../../protocol.ts'
import { type Tickets } from '../../tickets.ts'
import { connectedHosts, findProject, run } from '../nav.ts'
import { type ViewsLab } from '../views-lab.ts'
import { type Nav } from './use-nav.ts'

type FactoryModel = Pick<Nav, 'pop'>
  & Pick<ViewsLab, 'viewSaid' | 'viewsOn'> & {
    call: Client['call']
    client: Client
    tickets: Tickets
  }

export function useFactory(m: FactoryModel) {
  const { call, client, pop, tickets, viewSaid, viewsOn } = m

  // /factory: every connected host's line (factory.list, read while open: factory-reads.ts), by project: its andon, then its
  // items. A waiting item asks the human: queue again or drop; a running one: stop; a proposed or deferred one (the gate;
  // its text an agent's, shown to read): go or kill; a delivered document: accept or reject (the document is read in
  // its chat, or the app); a queued one shows its ticket's text read only, with its link; any with a chat opens it. A
  // document kind shows after the $. Enqueueing goes through the readiness card: f on a ticket's page (toLine), the
  // app's, or `duckdock factory enqueue <project> <KEY>`. A builder's open question shows as
  // "asks <to>", its choice showing it as its chat does; one to the human is answered from its chat's prompt (o), in the
  // app or by `duckdock factory answer`. A builder's dispute of a
  // criterion: keep or drop it, in the running item's choice; a document a role accepted under role+report: seen.
  // Each shown project's tickets too, for its backlog (tickets.ts caches them).
  // a dropped host's list goes with its drop (host-domain.ts), so its reconnect is a first read (nothing moves)
  const facOpen = pop?.k === 'menu' && pop.kind === 'factory'
  const fac = useFactoryLists(client, connectedHosts(), facOpen)
  // An origin's tickets once a minute (tickets.ts's cache), one ask at a time: each landing re-renders the TUI.
  const asking = useRef(new Set<string>())
  useEffect(() => {
    if (!facOpen) return
    for (const [h, r] of Object.entries(fac))
      for (const id of lineProjects(r)) {
        const o = findProject(h, id)?.approvedOrigin
        if (!o || asking.current.has(o) || Date.now() - (peekTickets(o)?.fetchedAt ?? 0) < 60_000) continue
        asking.current.add(o)
        void loadTickets((x) => tickets.list(x), o).finally(() => asking.current.delete(o))
      }
  }, [fac, facOpen])
  // m: the numbers (client/metrics.ts), each connected host's factory.metrics and factory.route read while they show,
  // again every METRICS_MS, and its host.system answers as its spark (client/host-domain.ts); closed: gone.
  const [met, setMet] = useState<MetricsData>(NO_METRICS)
  const metOpen = facOpen && !!pop.metrics
  useEffect(() => {
    if (!metOpen) return
    const stop = readMetrics(call, connectedHosts, setMet)
    return () => void (stop(), setMet(NO_METRICS))
  }, [metOpen])
  const loads = useHostsLoad(connectedHosts(), 'system', metOpen)
  // The views lab: a build's end said (as the app's toast), from every list read; while one is under way as last seen,
  // its project's line read again as it changes till it ends (useBuildingViews).
  useBuildingViews(client, viewsOn())
  useEffect(() => {
    if (!viewsOn()) return
    onViewEnd((_, item, v) => viewSaid(v.name, item.key, v))
    return () => onViewEnd(null)
  }, [viewsOn()])

  // each connected host's calls (calls: its list's), then its list again
  const eachHost = (calls: (h: string, r: Result<'factory.list'>) => Promise<unknown>[]) =>
    run(
      Promise.all(
        connectedHosts().flatMap((h) => {
          const r = fac[h]
          return r ? [Promise.all(calls(h, r)).then(() => readFactory(call, h))] : []
        }),
      ),
    )
  // /factory's A: the whole line halted, each project of each connected host not so already; stopped (the caller's
  // andon), resumed.
  const toggleLine = (stopped: boolean) => {
    const on = !stopped
    return eachHost((h, r) =>
      lineProjects(r)
        .filter((id) => !!r.halted[id] !== on)
        .map((id) => call(h, 'factory.halt', { project: id, on })),
    )
  }
  // /factory's R: each out provider of each connected host back (factory.providerResume).
  const resumeProviders = () =>
    eachHost((h, r) => r.providers.map((x) => call(h, 'factory.providerResume', { key: x.key })))

  return { fac, met: { ...met, loads: loadsOf(loads) }, toggleLine, resumeProviders }
}
export type Factory = ReturnType<typeof useFactory>
