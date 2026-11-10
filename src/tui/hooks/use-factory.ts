import { useState, useEffect } from 'react'

import { lineProjects } from '../../client/lane.ts'
import { loadTickets, state } from '../../client/store.ts'
import { pollLoads, type Loads } from '../../client/system.ts'
import { FACTORY_FALLBACK_MS } from '../../client/ticket-lane.ts'
import { type Client } from '../../client/types.ts'
import { feed, onViewEnd, buildingIn } from '../../client/views.ts'
import { type FactoryMetrics, type Result, type ProjectId } from '../../protocol.ts'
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

  // /factory: every connected host's line (factory.list, again every 3 s while open), by project: its andon, then its
  // items. A waiting item asks the human: queue again or drop; a running one: stop; a proposed or deferred one (the gate;
  // its text an agent's, shown to read): go or kill; a delivered document: accept or reject (the document is read in
  // its chat, or the app); a queued one shows its ticket's text read only, with its link; any with a chat opens it. A
  // document kind shows after the $. Enqueueing goes through the readiness card: f on a ticket's page (toLine), the
  // app's, or `duckdock factory enqueue <project> <KEY>`. A builder's open question shows as
  // "asks <to>", its choice showing it as its chat does; one to the human is answered from its chat's prompt (o), in the
  // app or by `duckdock factory answer`. A builder's dispute of a
  // criterion: keep or drop it, in the running item's choice; a document a role accepted under role+report: seen.
  // Each shown project's tickets too, for its backlog (tickets.ts caches them).
  const [fac, setFac] = useState<Record<string, Result<'factory.list'>>>({})
  const [metrics, setMetrics] = useState<Record<string, FactoryMetrics[]>>({}) // by host, for the status line
  const facOpen = pop?.k === 'menu' && pop.kind === 'factory'
  useEffect(() => {
    if (!facOpen) return
    let live = true
    // An origin's tickets once a minute (tickets.ts's cache), one ask at a time: each landing re-renders the TUI.
    const asking = new Set<string>()
    const ticketsOf = (o: string) => {
      if (asking.has(o) || Date.now() - (state.tickets.get(o)?.fetchedAt ?? 0) < 60_000) return
      asking.add(o)
      void loadTickets((x) => tickets.list(x), o).finally(() => asking.delete(o))
    }
    const one = (h: string) => {
      void call(h, 'factory.list', {}).then(
        (r) => {
          if (!live) return
          feed(h, r.items)
          setFac((m) => ({ ...m, [h]: r }))
          for (const id of lineProjects(r)) {
            const o = findProject(h, id)?.origin
            if (o) ticketsOf(o)
          }
        },
        () => {},
      )
      void call(h, 'factory.metrics', {}).then(
        (r) => live && setMetrics((m) => ({ ...m, [h]: r })),
        () => {},
      )
    }
    const load = () => connectedHosts().forEach(one)
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && one(u.host)))
    return () => void ((live = false), clearInterval(timer), off())
  }, [facOpen])
  // Each connected host's machine while /factory is open, for its hot rows.
  const [loads, setLoads] = useState<Loads>({})
  useEffect(() => (facOpen ? pollLoads(call, connectedHosts, setLoads) : void setLoads({})), [facOpen])
  // The views lab: a build's end said (as the app's toast), from every list read; while one is under way as last seen
  // and /factory is closed, its project's line read again as it changes till it ends.
  useEffect(() => {
    if (!viewsOn()) return
    onViewEnd((_, item, v) => viewSaid(v.name, item.key, v))
    const read = (only?: { host: string; project: ProjectId }) =>
      facOpen
      || buildingIn().forEach(
        ({ host, project }) =>
          (!only || (only.host === host && only.project === project))
          && void call(host, 'factory.list', { project }).then(
            (r) => feed(host, r.items, project),
            () => {},
          ),
      )
    const timer = setInterval(read, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && read(u)))
    return () => void (onViewEnd(null), clearInterval(timer), off())
  }, [facOpen, viewsOn()])

  // /factory's A and R: the whole line halted (resumed), each project of each connected host not so already; then
  // each host's list again.
  const haltLine = (on: boolean) =>
    run(
      Promise.all(
        connectedHosts().flatMap((h) => {
          const r = fac[h]
          return r
            ? [
                Promise.all(
                  lineProjects(r)
                    .filter((id) => !!r.halted[id] !== on)
                    .map((id) => call(h, 'factory.halt', { project: id, on })),
                )
                  .then(() => call(h, 'factory.list', {}))
                  .then((x) => setFac((m) => ({ ...m, [h]: x }))),
              ]
            : []
        }),
      ),
    )

  return { fac, setFac, loads, metrics, haltLine }
}
export type Factory = ReturnType<typeof useFactory>
