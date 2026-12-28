// The automations' reads for both frontends: the library's list on the kits' source, and each connected host's
// journal, group and machine id, kept by the hosts domain (scope.ts readHost). Their acts are here too.
import { useEffect, useRef, useState } from 'react'

import { ttlCache } from '../cache.ts'
import { t } from '../i18n/index.ts'
import {
  type Automation,
  type AutomationId,
  type AutomationRun,
  botOf,
  type ForgeSource,
  isKind,
  type Params,
  type Result,
} from '../protocol.ts'
import { type AutoHost, autoRows, type AutoRow, type HostRun, lookRuns, newFails } from './automations.ts'
import { withBoxOn } from './box.ts'
import { kitSource } from './kit-look.ts'
import { useGroups, useHostGroups } from './kit-reads.ts'
import { notify } from './notices.ts'
import { readGroups, readHost, readKits, useDomainValue } from './scope.ts'
import { state } from './store.ts'
import type { Client } from './types.ts'

type Reader = Pick<Client, 'call' | 'on'>
const src = () => kitSource() ?? '' // '': not known yet
const quiet = (p: Promise<unknown>) => void p.catch(() => {}) // the failure stays with the read (Answer.err)

// Each host's journal as last read. A flat map: a load tick moves a host's entry, not this.
const useJournals = () =>
  useDomainValue('hosts', (st) =>
    Object.fromEntries(state.hosts.map((h) => [h.name, st.by[h.name]?.reads.autoRuns?.v])),
  )

export function useAutomations({ call, on }: Reader, active: boolean) {
  const s = src(),
    live = state.hosts.filter((h) => h.connected).map((h) => h.name),
    up = live.includes(s)
  const list = () => s && (quiet(readHost(call, s, 'autos')), quiet(readGroups(call, s)))
  useEffect(() => void (active && up && list()), [active, s, up])
  useEffect(() => {
    if (!active) return
    for (const h of live) {
      quiet(readHost(call, h, 'autoRuns'))
      quiet(readHost(call, h, 'library'))
      quiet(readKits(call, h))
    }
  }, [active, live.join()])
  useEffect(() => {
    if (!active) return
    return on((u) => {
      if (u.type === 'automations') quiet(readHost(call, u.host, 'autoRuns'))
      else if (u.type === 'kits') u.library ? u.host === src() && list() : quiet(readKits(call, u.host))
    })
  }, [active, s])
  const listed = useDomainValue('hosts', (st) => st.by[s]?.reads.autos)
  const runs = useJournals(),
    ids = useDomainValue('hosts', (st) =>
      Object.fromEntries(state.hosts.map((h) => [h.name, st.by[h.name]?.reads.library?.v?.id])),
    )
  const group = useHostGroups(s)
  const known = state.hosts.map(({ name }): AutoHost => ({
    name,
    up: live.includes(name),
    machine: ids[name],
    group: group[name],
    here: runs[name]?.automations ?? [],
    runs: runs[name]?.runs ?? [],
  }))
  return {
    rows: listed?.v
      ? autoRows(
          listed.v.automations.filter((a) => !botOf(a)),
          known,
          state.hosts,
        )
      : null,
    err: listed?.v ? '' : !s ? t('kits.sourceUnknown') : up ? (listed?.err ?? '') : t('chat.hostOffline', { host: s }),
    // the list of a source that is down is the last one: nothing changes it
    live: up && !listed?.stale,
    machines: known.flatMap((k) => (k.machine ? [{ host: k.name, id: k.machine, group: k.group }] : [])),
    groups: useGroups(s),
  }
}
export type Automations = ReturnType<typeof useAutomations>

// fn: each run that failed since this client first read its host's journal, those while the host was away too.
export function useAutoFails(
  rows: readonly AutoRow[] | null,
  fn: (row: AutoRow, host: string, r: AutomationRun) => void,
) {
  const runs = useJournals()
  const seen = useRef<typeof runs>({})
  useEffect(() => {
    if (!rows) return
    for (const [host, v] of Object.entries(runs)) {
      if (!v) continue
      for (const r of newFails(seen.current[host]?.runs, v.runs)) {
        const row = rows.find((x) => x.a.id === r.automation)
        if (row) fn(row, host, r)
      }
      seen.current[host] = v
    }
  }, [runs, !rows])
}

// One automation's journal on every host that answered.
export function useAutoRuns({ call, on }: Reader, auto: AutomationId | undefined): HostRun[] {
  const live = state.hosts.filter((h) => h.connected).map((h) => h.name)
  useEffect(() => {
    if (!auto) return
    for (const h of live) quiet(readHost(call, h, 'autoRuns', { auto }))
    return on((u) => void (u.type === 'automations' && quiet(readHost(call, u.host, 'autoRuns', { auto }))))
  }, [auto, live.join()])
  const by = useDomainValue('hosts', (st) =>
    Object.fromEntries(state.hosts.map((h) => [h.name, auto && st.by[h.name]?.reads[`autoRuns/${auto}`]?.v?.runs])),
  )
  return Object.entries(by).flatMap(([h, runs]) => lookRuns(h, runs || [], state.hosts))
}

// What a forge source would start for now, on its host; v undefined till it answers. ms: how long the human may still
// type. again: a new value asks once more.
type PickedItem = NonNullable<Params<'automation.run'>['item']>
export const pickedOf = (r: Pick<AutomationRun, 'item' | 'place'> | undefined): PickedItem | undefined =>
  r?.item && r.place.kind === 'repo' ? { origin: r.place.origin, kind: r.item.kind, id: r.item.id } : undefined
export function useForgeItems(
  call: Client['call'],
  host: string | undefined,
  source: ForgeSource | undefined,
  repos: readonly string[],
  { ms = 0, again = 0 } = {},
) {
  const [got, setGot] = useState<{ v?: Result<'automation.items'>['items']; err?: unknown }>({}),
    ask = host && source && repos.length ? JSON.stringify([host, source, repos, again]) : ''
  useEffect(() => {
    setGot({})
    if (!ask || !host || !source) return
    let on = true
    const wait = setTimeout(
      () =>
        void call(host, 'automation.items', { source, repos: [...repos] }).then(
          (r) => on && setGot({ v: r.items }),
          (err: unknown) => on && setGot({ err }),
        ),
      ms,
    )
    return () => ((on = false), clearTimeout(wait))
  }, [ask])
  return got
}

// A double press is one event.
const pressed = ttlCache<string>(1000, 100)
// Each change of the list sends kits, which the hook above reads again.
export const autoActs = (call: Client['call']) => ({
  // box: a new choice of where its commands run, for the hosts of on. The human's save lets each of them in there.
  put(a: Automation, box?: { pick: Parameters<typeof withBoxOn>[2]; on: string[] }): Promise<unknown> {
    const { action: x } = a,
      send = ({ memory, ...rest }: Automation) =>
        call(src(), 'automation.put', { automation: { ...rest, ...(memory && { memory }) } }).catch(async (e) => {
          if (!memory || isKind(e, 'disconnected') || isKind(e, 'unknown')) throw e // it may have been taken
          // before 0.16.0 the library knows no memory: it takes the rest, and the human learns why
          await call(src(), 'automation.put', { automation: rest }).catch(() => Promise.reject(e))
          notify(t('auto.memoryOld', { host: src() }))
        })
    if (!box || (x.kind !== 'chat' && x.kind !== 'run')) return send(a)
    const { host: _, sandbox: __, pool: ___, ...rest } = x
    return withBoxOn(call, box.on, box.pick, (more) => send({ ...a, action: { ...rest, ...more } }))
  },
  // On or off; a draft on: the human accepts it.
  turn({ draft, ...a }: Automation): Promise<unknown> {
    return draft
      ? call(src(), 'automation.put', { automation: { ...a, on: true } })
      : call(src(), 'automation.toggle', { id: a.id, on: !a.on })
  },
  remove: (id: AutomationId) => call(src(), 'automation.delete', { id }),
  times: (cron: string, tz: string) => call(src(), 'automation.next', { cron, tz }).then((r) => r.times),
  // On each of its hosts, as one event. A host that has not got it yet has nothing to run.
  async run({ a, hosts }: Pick<AutoRow, 'a' | 'hosts'>, item?: PickedItem) {
    const what = `${a.id}/${item ? JSON.stringify(item) : ''}`,
      rid = pressed.get(what) ?? crypto.randomUUID(),
      up = hosts.filter((h) => state.hosts.some((x) => x.name === h && x.connected))
    pressed.set(what, rid)
    const all = await Promise.allSettled(
      up.map((h) => call(h, 'automation.run', { id: a.id, rid, ...(item && { item }) })),
    )
    const bad = all.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []))
    const real = bad.find((e) => !isKind(e, 'absent')) ?? (bad.length === all.length ? bad[0] : undefined)
    if (real)
      throw isKind(real, 'absent') ? new Error(t(a.sources[0]?.kind === 'forge' ? 'auto.noItem' : 'auto.notYet')) : real
    if (!all.length) throw new Error(t('auto.noHost'))
  },
})
