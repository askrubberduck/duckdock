// The Factory's numbers (⚙, factory-metrics.tsx) while they show (client/metrics.ts readMetrics); closed: gone, a
// reopen a first read.
import { useEffect, useState } from 'react'

import { loadsOf, NO_METRICS, readMetrics, type MetricsData } from '../../client/metrics.ts'
import { useHostsLoad } from '../../client/scope.ts'
import type { Client } from '../modals.tsx'

export function useMetrics(client: Client, hosts: string[], open: boolean) {
  const [m, setM] = useState<MetricsData>(NO_METRICS)
  useEffect(() => {
    if (!open) return
    const stop = readMetrics(client.call, () => hosts, setM)
    return () => void (stop(), setM(NO_METRICS))
  }, [open, hosts.join()])
  const loads = useHostsLoad(hosts, 'system', open)
  return { ...m, loads: loadsOf(loads) }
}
