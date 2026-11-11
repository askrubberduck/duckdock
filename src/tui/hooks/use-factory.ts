import { useState, useEffect, useRef } from 'react'

import { inspectData, inspectDone, inspectOf, type InspectData } from '../../client/inspect.ts'
import { lineProjects } from '../../client/lane.ts'
import { noteMotion } from '../../client/motion.ts'
import { loadTickets, state } from '../../client/store.ts'
import { notePulses, pollLoads, type Loads } from '../../client/system.ts'
import { FACTORY_FALLBACK_MS } from '../../client/ticket-lane.ts'
import { type Client } from '../../client/types.ts'
import { feed, onViewEnd, buildingIn } from '../../client/views.ts'
import { type FactoryItem, type FactoryMetrics, type Result, type ProjectId } from '../../protocol.ts'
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

const INSPECT_MS = 150 // the inspector's selection at rest: read then, not on each ↑↓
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
  const [fac, setList] = useState<Record<string, Result<'factory.list'>>>({})
  // every list read, a poll's or an act's reload, set against the host's last: its pulses and motion (DD-130)
  const setFac = (f: (m: Record<string, Result<'factory.list'>>) => Record<string, Result<'factory.list'>>) =>
    setList((m) => {
      const n = f(m)
      for (const [h, r] of Object.entries(n))
        if (r !== m[h]) (notePulses(h, m[h]?.items, r.items), noteMotion(h, m[h], r))
      return n
    })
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
    // a host gone: its list too, so its reconnect is a first read (nothing moves, motion.ts)
    const load = () => {
      const on = connectedHosts()
      setList((m) =>
        Object.keys(m).every((h) => on.includes(h))
          ? m
          : Object.fromEntries(Object.entries(m).filter(([h]) => on.includes(h))),
      )
      on.forEach(one)
    }
    load()
    const timer = setInterval(load, FACTORY_FALLBACK_MS),
      off = client.on((u) => void (u.type === 'factory' && one(u.host)))
    // closed: the lists go, its reopen a first read
    return () => void ((live = false), clearInterval(timer), off(), setList({}))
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

  // each connected host's calls (calls: its list's), then its list again
  const eachHost = (calls: (h: string, r: Result<'factory.list'>) => Promise<unknown>[]) =>
    run(
      Promise.all(
        connectedHosts().flatMap((h) => {
          const r = fac[h]
          return r
            ? [
                Promise.all(calls(h, r))
                  .then(() => call(h, 'factory.list', {}))
                  .then((x) => setFac((m) => ({ ...m, [h]: x }))),
              ]
            : []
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

  // /factory's inspector (i): the selected row's item (i keeps sel on it, ↑↓ move it, a filter typed closes it), its
  // facts and reviews read once the selection rests (INSPECT_MS) and again with its host's list (inspectData keeps
  // them a few seconds, dropped as the inspector closes or moves on).
  const sel = pop?.k === 'menu' && pop.kind === 'factory' && pop.insp ? pop.sel : undefined
  const on = sel
    ? Object.entries(fac)
        .flatMap(([host, r]) =>
          r.items.filter((i) => `${host}/${i.project}/${i.key}` === sel).map((item) => ({ host, r, item })),
        )
        .at(0)
    : undefined
  const ik = on ? `${on.host}/${on.item.project}/${on.item.key}/${on.item.run}` : ''
  const [got, setGot] = useState<{ k: string; v: Pick<InspectData, 'facts' | 'reviews'> } | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    const timer = setTimeout(
      () => void inspectData(call, on.host, on.item).then((v) => live && setGot({ k: ik, v })),
      INSPECT_MS,
    )
    return () => void ((live = false), clearTimeout(timer))
  }, [ik, on?.r])
  const seen = useRef(new Map<string, { host: string; item: FactoryItem }>()) // the items it read since it opened
  if (on) seen.current.set(ik, on)
  useEffect(() => {
    if (sel) return
    for (const x of seen.current.values()) inspectDone(x.host, x.item)
    seen.current.clear()
  }, [!!sel])
  // its host, its project's goal, when it came in (its journal's first row of its key)
  const insp = on && {
    item: on.item,
    host: on.host,
    goal: on.r.configured[on.item.project]?.product?.goal,
    came: on.r.log
      .filter((l) => l.key === on.item.key && l.project === on.item.project && !l.from)
      .reduce<number | undefined>((a, l) => (a === undefined || l.ts < a ? l.ts : a), undefined),
    sections: inspectOf(on.item, {
      items: on.r.items,
      log: on.r.log,
      decisions: on.r.decisions ?? [],
      config: on.r.configured[on.item.project],
      ...(got?.k === ik && got.v),
      now: Date.now(),
    }),
  }

  return { fac, setFac, loads, metrics, toggleLine, resumeProviders, insp }
}
export type Factory = ReturnType<typeof useFactory>
