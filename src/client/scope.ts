// The client's eddy scope, one a process, and its hooks for the app and the TUI. New client state goes here as a
// domain (AGENTS.md).
import { createScope } from '@askrubberduck/eddy'
import { createScopeHooks } from '@askrubberduck/eddy/react'
import { useEffect } from 'react'

import type { SettingsView } from '../protocol.ts'
import { hosts, type HostEntry, type LoadKind } from './host-domain.ts'
import { msg, type Client } from './types.ts'

export const scope = createScope({ name: 'client', domains: [hosts] })
export const { useDomainValue } = createScopeHooks(scope)

const report = (e: unknown) => console.error(e)
const NONE: Record<string, HostEntry | undefined> = {}

// Each of names' entries while on, watching their kind's load for as long as it renders; off: none.
export function useHostsLoad(names: string[], kind: LoadKind, on = true) {
  const key = on ? names.join('\n') : ''
  useEffect(() => {
    if (!key) return
    const hs = key.split('\n')
    for (const host of hs) scope.emit('hosts.watch', { host, kind }).catch(report)
    return () => {
      for (const host of hs) scope.emit('hosts.unwatch', { host, kind }).catch(report)
    }
  }, [key, kind])
  return useDomainValue('hosts', (s) => (key ? Object.fromEntries(key.split('\n').map((h) => [h, s.by[h]])) : NONE))
}

// One host's entry, watching its kind's load while on.
export const useHostLoad = (host: string, kind: LoadKind, on = true) => useHostsLoad([host], kind, on)[host]

// settings.get of a host, its answer kept in the hosts domain for every reader. A read's answer lands unless a later
// read's answer already did; a failure shows only while no later answer landed.
let readN = 0
export function readSettings(call: Client['call'], host: string): Promise<SettingsView> {
  const n = ++readN
  let p: Promise<SettingsView>
  try {
    p = Promise.resolve(call(host, 'settings.get', {})) // at once, as the call it stands for
  } catch (e) {
    p = Promise.reject(e)
  }
  return p.then(
    (v) => (scope.emit('hosts.settings', { host, n, v }).catch(report), v),
    (e: unknown) => {
      scope.emit('hosts.settings', { host, n, err: msg(e) }).catch(report)
      throw e
    },
  )
}

// A host's settings as last read, read again as host or connected changes; err: the last read's failure while none is
// known.
export function useSettings(call: Client['call'], host: string, connected: boolean) {
  useEffect(() => void readSettings(call, host).catch(() => {}), [host, connected])
  const v = useDomainValue('hosts', (s) => s.by[host]?.settings ?? null)
  const err = useDomainValue('hosts', (s) => s.by[host]?.settingsErr ?? '')
  return { v, err: v ? '' : err }
}
