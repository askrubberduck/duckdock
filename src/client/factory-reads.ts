// factory.list, one copy for each host and project in the hosts domain (scope.ts readHost, key factory/<project>; the
// host's own list: factory). Each key with readers is read while its host is up: at once, on its host's factory push,
// and every FACTORY_FALLBACK_MS for a push lost over a reconnect. Each answer goes through feed (views.ts).
import { useEffect } from 'react'

import type { ProjectId } from '../protocol.ts'
import { off } from './host-domain.ts'
import { readHost, scope, useDomainValue } from './scope.ts'
import { FACTORY_FALLBACK_MS } from './ticket-lane.ts'
import type { Client } from './types.ts'
import { buildingIn, feed } from './views.ts'

export const readFactory = (call: Client['call'], host: string, project?: ProjectId) =>
  readHost(call, host, 'factory', { project }).then((r) => (feed(host, r.items, project), r))

// The keys with readers: their count, the latest reader's call, the timer while the host is up, and whether the host was
// seen up (its first connect reads again: a read sent before it failed).
type Key = {
  host: string
  project?: ProjectId
  n: number
  call: Client['call']
  iv?: ReturnType<typeof setInterval>
  wasUp: boolean
}
const keys = new Map<string, Key>()
const keyOf = (host: string, project?: ProjectId) => `${host}/${project ?? ''}`
// a host never seen is read too; one that dropped waits for its return
const up = (host: string) => {
  const e = scope.read('hosts').by[host]
  return !e || !off(e)
}
const read = (k: Key) => void readFactory(k.call, k.host, k.project).catch(() => {})
// Starts a key's timer (and reads it) as its host is up, stops it as the host drops.
function sync() {
  for (const k of keys.values()) {
    const on = up(k.host),
      isUp = !!scope.read('hosts').by[k.host]?.up,
      back = isUp && !k.wasUp
    k.wasUp = isUp
    // the timer first: the read's own emit runs this again
    if (on && !k.iv) ((k.iv = setInterval(() => read(k), FACTORY_FALLBACK_MS)), read(k))
    else if (!on && k.iv) (clearInterval(k.iv), (k.iv = undefined))
    else if (back) read(k)
  }
}
scope.subscribe(sync)
// a reset (resetStore) forgets the readers' keys: their timers stop
scope.on('hosts.reset', () => {
  for (const k of keys.values()) clearInterval(k.iv)
  keys.clear()
})
// A reader of host's list (of project's, when set); returns its leave.
function want(call: Client['call'], host: string, project?: ProjectId) {
  const id = keyOf(host, project),
    k = keys.get(id) ?? { host, project, n: 0, call, wasUp: !!scope.read('hosts').by[host]?.up }
  keys.set(id, k)
  k.call = call
  k.n++
  sync()
  return () => {
    if (--k.n > 0) return
    clearInterval(k.iv)
    keys.delete(id)
  }
}

// On a factory push, its host's list and its project's list, the ones with readers.
const following = new WeakSet<object>()
export function followFactory(c: Pick<Client, 'on'>) {
  if (following.has(c)) return
  following.add(c)
  c.on((u) => {
    if (u.type !== 'factory') return
    for (const id of [keyOf(u.host, u.project), keyOf(u.host)]) {
      const k = keys.get(id)
      if (k?.iv) read(k)
    }
  })
}

// The answer of host's list (of project's, when set), read while on and shown.
export function useFactoryList(
  client: Pick<Client, 'call' | 'on'>,
  host: string | undefined,
  project?: ProjectId,
  on = true,
) {
  const id = on && host ? keyOf(host, project) : ''
  useEffect(() => {
    if (!id) return
    followFactory(client)
    return want(client.call, host!, project)
  }, [id])
  return useDomainValue('hosts', (s) =>
    host ? s.by[host]?.reads[project ? (`factory/${project}` as const) : 'factory'] : undefined,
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
      const now = new Map(buildingIn().map((x) => [keyOf(x.host, x.project), x]))
      for (const [id, leave] of held) if (!now.has(id)) (leave(), held.delete(id))
      for (const [id, x] of now) if (!held.has(id)) held.set(id, want(client.call, x.host, x.project))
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
