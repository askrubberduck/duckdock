// The client's eddy scope, one a process, and its hooks for the app and the TUI. New client state goes here as a
// domain (AGENTS.md).
import { createScope } from '@askrubberduck/eddy'
import { createScopeHooks } from '@askrubberduck/eddy/react'
import { useEffect } from 'react'

import type { AgentKind, AgentUsage, HostStatus, SettingsView } from '../protocol.ts'
import { hosts, type LoadKind } from './host-domain.ts'
import { msg, type Client } from './types.ts'

export const scope = createScope({ name: 'client', domains: [hosts] })
export const { useDomainValue } = createScopeHooks(scope)

const report = (e: unknown) => console.error(e)

// Each of names' entries while on, watching their kind's load for as long as it renders; off: none.
export function useHostsLoad(names: string[], kind: LoadKind, on = true) {
  const key = on ? names.join('\n') : '' // the effect's dependency: names by value
  const hs = key ? key.split('\n') : []
  useEffect(() => {
    for (const host of hs) scope.emit('hosts.watch', { host, kind }).catch(report)
    return () => {
      for (const host of hs) scope.emit('hosts.unwatch', { host, kind }).catch(report)
    }
  }, [key, kind])
  return useDomainValue('hosts', (s) => Object.fromEntries(hs.map((h) => [h, s.by[h]])))
}

// One host's entry, watching its kind's load while on.
export const useHostLoad = (host: string, kind: LoadKind, on = true) => useHostsLoad([host], kind, on)[host]

// A host's call at once, as the call it stands for; conn's throws for a host it does not know.
const now = <T>(f: () => Promise<T>): Promise<T> => {
  try {
    return f()
  } catch (e) {
    return Promise.reject(e)
  }
}
let readN = 0 // a read's number: a read's answer lands unless a later read's answer already did

// settings.get of a host, its answer kept in the hosts domain for every reader; a failure shows only while no later
// answer landed.
export function readSettings(call: Client['call'], host: string): Promise<SettingsView> {
  const n = ++readN
  return now(() => call(host, 'settings.get', {})).then(
    (v) => (scope.emit('hosts.settings', { host, n, v }).catch(report), v),
    (e: unknown) => {
      scope.emit('hosts.settings', { host, n, err: msg(e) }).catch(report)
      throw e
    },
  )
}

// host.status of a host, kept as readSettings keeps settings; refresh: hostd looks again (its login PATH).
const asking = new Map<string, number>() // host -> its reads under way
const ask = (host: string, d: number) => asking.set(host, (asking.get(host) ?? 0) + d)
scope.on('hosts.reset', () => asking.clear())
export function loadStatus(call: Client['call'], host: string, refresh = false): Promise<HostStatus> {
  const n = ++readN
  ask(host, 1)
  return now(() => call(host, 'host.status', refresh ? { refresh: true } : {})).then(
    (v) => (ask(host, -1), scope.emit('hosts.status', { host, n, v, at: Date.now() }).catch(report), v),
    (e: unknown) => {
      ask(host, -1)
      scope.emit('hosts.status', { host, n, err: msg(e), at: 0 }).catch(report)
      throw e
    },
  )
}
export const peekStatus = (host: string) => scope.read('hosts').by[host]?.status ?? undefined
// host.status again, hostd looking again: after a login, an install, on leaving settings, on focus.
export const refreshStatus = (call: Client['call'], host: string) => void loadStatus(call, host, true).catch(() => {})
// host.status once: unless it is known or under way.
export const needStatus = (call: Client['call'], host: string) =>
  void (peekStatus(host) || asking.get(host) || loadStatus(call, host).catch(() => {}))
// agent.usage of a host's agent (hostd caches it 60 s; refresh: past the cache), kept by the domain's keepUsage; a
// failure is a reading with its error. usage notifications land there too (store.connect).
export function loadUsage(call: Client['call'], host: string, agent: AgentKind, refresh = false) {
  return now(() => call(host, 'agent.usage', { agent, ...(refresh && { refresh }) }))
    .catch((e: unknown): AgentUsage => ({ windows: [], error: msg(e), fetchedAt: Date.now() }))
    .then((u) => (scope.emit('hosts.usage', { host, agent, u }).catch(report), u))
}
export const peekUpdates = (host: string) => scope.read('hosts').by[host]?.updates ?? undefined

// A host's settings as last read, read again as host or connected changes; err: the last read's failure while none is
// known.
export function useSettings(call: Client['call'], host: string, connected: boolean) {
  useEffect(() => void readSettings(call, host).catch(() => {}), [host, connected])
  // a load tick moves the entry, not these two
  const { v, err } = useDomainValue('hosts', (s) => ({
    v: s.by[host]?.settings ?? null,
    err: s.by[host]?.settingsErr ?? '',
  }))
  return { v, err: v ? '' : err }
}
