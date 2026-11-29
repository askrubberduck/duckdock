// The factory's reads, one copy for each key in the hosts domain (scope.ts readHost): a host's factory.list (key
// factory) and a project's (factory/<project>), a run's factory.reviews (reviews/<project>/<key>/<run>), a key's
// factory.ready (ready/<project>/<key>). Each key with readers is read while its host is up: at once, then as its kind
// says (EVERY, ON_PUSH). Each list's answer goes through feed (views.ts); a host's list that lands is set against the
// one its readers saw last (noteMotion). ponytail: a key's answer stays in the domain after its last reader (a run's
// rounds, a key's card): a session's opened items bound it; forget a key on its last leave if that grows.
import { useEffect } from 'react'

import type { FactoryItem, ProjectId, Result } from '../protocol.ts'
import { off } from './host-domain.ts'
import { noteMotion } from './motion.ts'
import { readHost, readKey, scope, useDomainValue } from './scope.ts'
import { FACTORY_FALLBACK_MS } from './ticket-lane.ts'
import type { Client } from './types.ts'
import { buildingIn, feed } from './views.ts'

// Each host's list that lands, set against the last one its readers saw (none: a key new to its readers, or its host
// dropped since): the motion, and the app's ticket dropped outside.
type Landed = (host: string, was: Result<'factory.list'> | undefined, r: Result<'factory.list'>) => void
const landed = new Set<Landed>([noteMotion])
export const onLanded = (f: Landed) => (landed.add(f), () => void landed.delete(f))
export function readFactory(call: Client['call'], host: string, project?: ProjectId) {
  return readHost(call, host, 'factory', { project }).then((r) => {
    feed(host, r.items, project)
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
export const readReady = (call: Client['call'], host: string, project: ProjectId, key: string) =>
  readHost(call, host, 'ready', { project, key })

// What a key reads: its kind, host, and the project, item key and run its kind takes.
type What =
  | { kind: 'factory'; host: string; project?: ProjectId }
  | ({ kind: 'reviews'; host: string } & Run)
  | { kind: 'ready'; host: string; project: ProjectId; key: string }
type Kind = What['kind']
type Of<K extends Kind> = Extract<What, { kind: K }>
// The decisions of 2026-11-29 (the human): a list every FACTORY_FALLBACK_MS (a push lost over a reconnect) and on its
// push; reviews every FACTORY_FALLBACK_MS (hostd reads them again at most once a minute, with no push); readiness on
// its project's push alone.
const EVERY: Record<Kind, number> = { factory: FACTORY_FALLBACK_MS, reviews: FACTORY_FALLBACK_MS, ready: 0 }
const ON_PUSH: Record<Kind, (w: What, project: ProjectId) => boolean> = {
  factory: (w, p) => !w.project || w.project === p,
  reviews: () => false,
  ready: (w, p) => w.project === p,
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
        : readReady(k.call, k.host, k.project, k.key)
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
      if (EVERY[k.kind]) k.iv = setInterval(() => read(k), EVERY[k.kind])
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
export function followFactory(c: Pick<Client, 'on'>) {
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

// The readiness card of key in host's project, read while on and shown.
export const useReady = (
  client: Pick<Client, 'call' | 'on'>,
  host: string,
  project: ProjectId | undefined,
  key: string | undefined,
  on = true,
) => useRead(client, host && project && key ? { kind: 'ready', host, project, key } : undefined, on)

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

// While on, the lists of the projects with a build under way as last seen (buildingIn), till it ends: the views'
// toasts hear the ends in feed.
export function useBuildingViews(client: Pick<Client, 'call' | 'on'>, on = true) {
  useEffect(() => {
    if (!on) return
    followFactory(client)
    const held = new Map<string, () => void>()
    const look = () => {
      const now = new Map(
        buildingIn().map((x) => {
          const w: What = { kind: 'factory', host: x.host, project: x.project }
          return [keyOf(w), w]
        }),
      )
      for (const [id, leave] of held) if (!now.has(id)) (leave(), held.delete(id))
      for (const [id, w] of now) if (!held.has(id)) held.set(id, want(client.call, w))
    }
    look()
    const iv = setInterval(look, FACTORY_FALLBACK_MS),
      stop = client.on((u) => void (u.type === 'factory' && look()))
    return () => {
      clearInterval(iv)
      stop()
      for (const leave of held.values()) leave()
    }
  }, [on])
}
