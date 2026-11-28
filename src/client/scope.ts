// The client's eddy scope, one a process, and its hooks for the app and the TUI. New client state goes here as a
// domain (AGENTS.md).
import { createScope } from '@askrubberduck/eddy'
import { createScopeHooks } from '@askrubberduck/eddy/react'
import { useEffect } from 'react'

import { hosts, type HostEntry, type LoadKind } from './host-domain.ts'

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
