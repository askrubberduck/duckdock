// The factory's reads, one copy for each key in the hosts domain (scope.ts readHost): a host's factory.list (key
// factory) and a project's (factory/<project>), a run's factory.reviews (reviews/<project>/<key>/<run>), a key's
// factory.ready (ready/<project>/<key>), a host's factory.counts (counts). Each key with readers is read while its host is up: at once, then as its kind
// says (EVERY, ON_PUSH). A host's list that lands is set against the one its readers saw last (noteMotion). ponytail:
// a key's answer stays in the domain after its last reader (a run's rounds, a key's card): a session's opened items
// bound it; forget a key on its last leave if that grows.
import { useEffect } from 'react'

import { type FactoryItem, type ProjectId, type Result, placeOf, takesWip } from '../../protocol.ts'
import { off } from '../domains/host.ts'
import { groupList, kitSource } from '../kits/look.ts'
import { useGroups, useHostGroups } from '../kits/reads.ts'
import { noteMotion } from '../motion.ts'
import { readGroups, readHost, readKey, readKits, readSettings, scope, useDomainValue } from '../scope.ts'
import { state } from '../store.ts'
import { FACTORY_FALLBACK_MS } from '../tickets/lane.ts'
import type { Client } from '../types.ts'
import { ownPolicy } from './keys.ts'

// Each host's list that lands, set against the last one its readers saw (none: a key new to its readers, or its host
// dropped since): the motion, and the app's ticket dropped outside.
type Landed = (host: string, was: Result<'factory.list'> | undefined, r: Result<'factory.list'>) => void
const landed = new Set<Landed>([noteMotion])
export const onLanded = (f: Landed) => (landed.add(f), () => void landed.delete(f))
export function readFactory(call: Client['call'], host: string, project?: ProjectId) {
  return readHost(call, host, 'factory', { project }).then((r) => {
    const k = project ? undefined : keys.get(keyOf({ kind: 'factory', host }))
    if (k) {
      // the list shown now: this answer, or the equal one it kept (the domain keeps an unchanged answer's reference)
      const v = scope.read('hosts').by[host]?.reads.factory?.v
      if (v === r) for (const f of landed) f(host, k.last, r)
      if (v) k.last = v
    }
    return r
  })
}
type Run = Pick<FactoryItem, 'project' | 'key' | 'run'>
// A run's review rounds, a key's readiness card: read into the domain, for every reader of their key.
export const readReviews = (call: Client['call'], host: string, i: Run) =>
  readHost(call, host, 'reviews', { project: i.project, key: i.key, run: i.run })
// A key's thread, every run's: read again after a send too, which no push of the line follows at once.
export const readTalk = (call: Client['call'], host: string, i: Pick<Run, 'project' | 'key'>) =>
  readHost(call, host, 'talk', { project: i.project, key: i.key })
export const readReady = (call: Client['call'], host: string, project: ProjectId, key: string) =>
  readHost(call, host, 'ready', { project, key })

// What a key reads: its kind, host, and the project, item key and run its kind takes.
type What =
  | { kind: 'factory'; host: string; project?: ProjectId }
  | ({ kind: 'reviews'; host: string } & Run)
  | { kind: 'talk'; host: string; project: ProjectId; key: string }
  | { kind: 'ready'; host: string; project: ProjectId; key: string }
  | { kind: 'line'; host: string; project: ProjectId; key?: string }
  | { kind: 'counts'; host: string; project?: undefined }
type Kind = What['kind']
type Of<K extends Kind> = Extract<What, { kind: K }>
// The decisions of 2026-11-29 (the human): a list every FACTORY_FALLBACK_MS (a push lost over a reconnect) and on its
// push; reviews every FACTORY_FALLBACK_MS (hostd reads them again at most once a minute, with no push); readiness
// on its project's push alone; a key's thread as a list; a project's line as a list, one ticket's on the push (its read may ask the tracker); counts as a list, on any push of its host.
const EVERY: Record<Kind, number> = {
  factory: FACTORY_FALLBACK_MS,
  reviews: FACTORY_FALLBACK_MS,
  talk: FACTORY_FALLBACK_MS,
  ready: 0,
  line: FACTORY_FALLBACK_MS,
  counts: FACTORY_FALLBACK_MS,
}
const ON_PUSH: Record<Kind, (w: What, project: ProjectId) => boolean> = {
  factory: (w, p) => !w.project || w.project === p,
  reviews: () => false,
  talk: (w, p) => w.project === p,
  ready: (w, p) => w.project === p,
  line: (w, p) => w.project === p,
  counts: () => true,
}
const domainKey = <K extends Kind>(w: Of<K>) => readKey(w.kind, w)

// The keys with readers: their count, the latest reader's call, whether it reads (its host up) and its timer, and
// whether the host was seen up (its first connect reads again: a read sent before it failed), the host's list its
// readers saw last.
type Key = What & {
  n: number
  call: Client['call']
  on: boolean
  iv?: ReturnType<typeof setInterval>
  wasUp: boolean
  last?: Result<'factory.list'>
}
const keys = new Map<string, Key>()
const keyOf = (w: What) => `${w.host}/${domainKey(w)}`
// a host never seen is read too; one that dropped waits for its return
const up = (host: string) => {
  const e = scope.read('hosts').by[host]
  return !e || !off(e)
}
const read = (k: Key) =>
  void (
    k.kind === 'factory'
      ? readFactory(k.call, k.host, k.project)
      : k.kind === 'reviews'
        ? readReviews(k.call, k.host, k)
        : k.kind === 'talk'
          ? readTalk(k.call, k.host, k)
          : k.kind === 'ready'
            ? readReady(k.call, k.host, k.project, k.key)
            : k.kind === 'line'
              ? readHost(k.call, k.host, 'line', { project: k.project, key: k.key })
              : readHost(k.call, k.host, 'counts')
  ).catch(() => {})
// A read under way: a new reader's read at once would read it twice (a page that read its lists, then mounts).
// A landed answer is read again all the same: the line may have moved while nobody read it.
const asking = (k: Key) => (scope.read('hosts').by[k.host]?.reads[domainKey(k)]?.asking ?? 0) > 0
// Starts a key's reads (and reads it unless a read is under way) as its host is up, stops them as the host drops (its
// last goes).
function sync() {
  for (const k of keys.values()) {
    const on = up(k.host),
      isUp = !!scope.read('hosts').by[k.host]?.up,
      back = isUp && !k.wasUp
    k.wasUp = isUp
    // on first: the read's own emit runs this again
    if (on && !k.on) {
      k.on = true
      if (EVERY[k.kind] && !(k.kind === 'line' && k.key)) k.iv = setInterval(() => read(k), EVERY[k.kind])
      if (!asking(k)) read(k)
    } else if (!on && k.on) (clearInterval(k.iv), (k.on = false), (k.iv = undefined), (k.last = undefined))
    else if (back) read(k)
  }
}
scope.subscribe(sync)
// a reset (resetStore) forgets the readers' keys: their timers stop
scope.on('hosts.reset', () => {
  for (const k of keys.values()) clearInterval(k.iv)
  keys.clear()
})
// A reader of w; returns its leave.
function want(call: Client['call'], w: What) {
  const id = keyOf(w),
    k = keys.get(id) ?? { ...w, n: 0, call, on: false, wasUp: !!scope.read('hosts').by[w.host]?.up }
  keys.set(id, k)
  k.call = call
  k.n++
  sync()
  return () => {
    if (--k.n > 0) return
    clearInterval(k.iv)
    if (keys.get(id) === k) keys.delete(id) // after a reset, the id may be a new reader's
  }
}

// On a factory push, the keys with readers that its kind reads again (ON_PUSH).
const following = new WeakSet<object>()
function followFactory(c: Pick<Client, 'on'>) {
  if (following.has(c)) return
  following.add(c)
  c.on((u) => {
    if (u.type !== 'factory') return
    for (const k of keys.values()) if (k.on && k.host === u.host && ON_PUSH[k.kind](k, u.project)) read(k)
  })
}

// The answer of w's key (none unset), read while on and shown.
function useRead<K extends Kind>(client: Pick<Client, 'call' | 'on'>, w: Of<K> | undefined, on: boolean) {
  const id = on && w ? keyOf(w) : ''
  useEffect(() => {
    if (!id) return
    followFactory(client)
    return want(client.call, w!)
  }, [id])
  return useDomainValue('hosts', (s) => (w ? s.by[w.host]?.reads[domainKey(w)] : undefined))
}

// The answer of host's list (of project's, when set), read while on and shown.
export const useFactoryList = (
  client: Pick<Client, 'call' | 'on'>,
  host: string | undefined,
  project?: ProjectId,
  on = true,
) => useRead(client, host ? { kind: 'factory', host, project } : undefined, on)

// The review rounds of i's run on host, read while on and shown.
export const useReviews = (client: Pick<Client, 'call' | 'on'>, host: string, i: Run | undefined, on = true) =>
  useRead(client, host && i ? { kind: 'reviews', host, project: i.project, key: i.key, run: i.run } : undefined, on)

// The thread of i on host, read while on and shown.
export const useTalk = (client: Pick<Client, 'call' | 'on'>, host: string, i: Run | undefined, on = true) =>
  useRead(client, host && i ? { kind: 'talk', host, project: i.project, key: i.key } : undefined, on)

// The readiness card of key in host's project, read while on and shown.
export const useReady = (
  client: Pick<Client, 'call' | 'on'>,
  host: string,
  project: ProjectId | undefined,
  key: string | undefined,
  on = true,
) => useRead(client, host && project && key ? { kind: 'ready', host, project, key } : undefined, on)

// A project's line with its tickets' ways, or with a key that ticket's way, read while on and shown.
export const useLineView = (
  client: Pick<Client, 'call' | 'on'>,
  host: string,
  project: ProjectId | undefined,
  key: string | undefined,
  on: boolean,
) => useRead(client, project ? { kind: 'line', host, project, ...(key && { key }) } : undefined, on)

// Each of hosts' own lists as last read, read while on; a host without one (none landed, or it dropped) is absent.
export function useFactoryLists(client: Pick<Client, 'call' | 'on'>, hosts: string[], on = true) {
  const id = on ? hosts.join('\n') : '' // the effect's dependency: hosts by value
  const hs = id ? id.split('\n') : []
  useEffect(() => {
    if (!id) return
    followFactory(client)
    const leaves = hs.map((host) => want(client.call, { kind: 'factory', host }))
    return () => leaves.forEach((leave) => leave())
  }, [id])
  return useDomainValue('hosts', (s) =>
    Object.fromEntries(
      hs.flatMap((h): [string, Result<'factory.list'>][] => {
        const v = s.by[h]?.reads.factory?.v
        return v ? [[h, v]] : []
      }),
    ),
  )
}

// Each of hosts' factory.counts as last read, read while on; a host without one, or whose read failed, is null.
export function useFactoryCounts(client: Pick<Client, 'call' | 'on'>, hosts: string[], on = true) {
  const id = on ? hosts.join('\n') : ''
  const hs = id ? id.split('\n') : []
  useEffect(() => {
    if (!id) return
    followFactory(client)
    const leaves = hs.map((host) => want(client.call, { kind: 'counts', host }))
    return () => leaves.forEach((leave) => leave())
  }, [id])
  return useDomainValue(
    'hosts',
    (s) => hosts.map((h) => s.by[h]?.reads.counts?.v ?? null), // a read that failed leaves the last one
  )
}

// The most common of xs (a group's value; the hosts off it are its exceptions).
const common = <T>(xs: T[]) =>
  xs.toSorted((a, b) => xs.filter((x) => x === b).length - xs.filter((x) => x === a).length)[0]
// A host's own factory.on: true runs every project's line, false none, unset (auto) only projects with their own
// [factory] (node/settings-layers.ts). Written as FAC_ON's value; null clears it.
export const FAC_ON = { on: true, auto: null, off: false } as const
export type FacOn = keyof typeof FAC_ON
const onOf = (x: boolean | undefined): FacOn => (x === undefined ? 'auto' : x ? 'on' : 'off')
// Settings › Factory's capacity, the app's page and the TUI's popup: by host group, each connected host's own on and
// wip (factory.wip, its slots), read while on. A group's on and wip: its hosts' one value, else undefined (mixed); busy: its hosts' running items over total, their slots (undefined: a host without a cap). out: the hosts
// whose on or wip is not their group's most common. null: the groups not read yet.
export function useCapacity(client: Pick<Client, 'call' | 'on'>, on = true) {
  const up = on ? state.hosts.filter((x) => x.connected).map((x) => x.name) : []
  useEffect(
    () => up.forEach((h) => void Promise.all([readSettings(client.call, h), readKits(client.call, h)]).catch(() => {})),
    [up.join()],
  ) // each host's own values, its group
  const src = on ? (kitSource() ?? '') : ''
  useEffect(() => void (src && readGroups(client.call, src).catch(() => {})), [src])
  const groups = useGroups(src)
  const at = useHostGroups(src)
  // each host's own wip and on; a string: a stable value between renders
  const own: Record<string, { wip?: number; on: FacOn }> = JSON.parse(
    useDomainValue('hosts', (st) =>
      JSON.stringify(
        Object.fromEntries(
          up.map((x) => {
            const f = st.by[x]?.reads.settings?.v?.host.factory
            return [x, { wip: f?.wip, on: onOf(f?.on) }]
          }),
        ),
      ),
    ),
  )
  const lists = useFactoryLists(client, up, on)
  if (!groups) return null
  return groupList(groups).map((g) => {
    const hosts = up.filter((h) => at[h] === g.id)
    const wips = hosts.map((h) => own[h]?.wip),
      ons = hosts.map((h) => own[h]?.on ?? 'auto')
    const wip = common(wips),
      one = common(ons)
    return {
      g,
      hosts,
      wip: new Set(wips).size === 1 ? wips[0] : undefined,
      on: new Set(ons).size === 1 ? ons[0] : undefined,
      busy: hosts.reduce((n, h) => n + (lists[h]?.items.filter((i) => takesWip(placeOf(i))).length ?? 0), 0),
      total: wips.includes(undefined) ? undefined : wips.reduce<number>((n, w) => n + (w ?? 0), 0),
      out: hosts.filter((_, i) => wips[i] !== wip || ons[i] !== one),
    }
  })
}
export type Capacity = NonNullable<ReturnType<typeof useCapacity>>
// A patch to each of hosts' own layer; then their settings read again.
export const putHosts = (call: Client['call'], hosts: string[], patch: object) =>
  Promise.all(hosts.map((h) => call(h, 'settings.setHost', { patch }))).then(() =>
    hosts.forEach((h) => void readSettings(call, h).catch(() => {})),
  )
// A group's on or slots, written to each of its hosts.
export const setOnHosts = (call: Client['call'], hosts: string[], factory: { wip: number } | { on: boolean | null }) =>
  putHosts(call, hosts, { factory })
// The connected hosts with their own policy values (ownPolicy), as each one's settings were last read (useCapacity
// reads them on the same page): the app layer's do not reach them.
export const useOwnPolicy = () =>
  useDomainValue('hosts', (st) =>
    state.hosts
      .filter((x) => x.connected && ownPolicy(st.by[x.name]?.reads.settings?.v?.host))
      .map((x) => x.name)
      .join('\n'),
  )
    .split('\n')
    .filter(Boolean)
