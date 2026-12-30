// The scriptPorts domain (eddy): a script this client started, waited on for a minute until it listens. Its host's
// ports load (domains/host.ts 'ports') is watched while a wait lasts; the first port of that script lands in heard,
// and the frontend says so (ports/scripts.ts useScriptPorts), with Open.
import { defineDomain, reduce, watch } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import { Duration } from '../../lib/time.ts'
import type { WorkspaceId, WorkspacePort } from '../../protocol.ts'

const WAIT_MS = Duration.Minute
type Wait = { host: string; ws: WorkspaceId; name: string; until: number; skip: number[] } // skip: the old run's pids
type Heard = { host: string; name: string; port: WorkspacePort }
type ScriptPortsState = { waits: Record<string, Wait>; heard: Heard[] } // waits by "host/ws/name"
type ScriptPortsActions = {
  started: Reduce<{ host: string; ws: WorkspaceId; name: string; at: number; skip: number[] }>
  said: Reduce<{ n: number }> // the first n heard were said
  expire: Reduce<{ at: number }>
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    scriptPorts: DomainType<ScriptPortsState, ScriptPortsActions, {}, 'hosts'>
  }
}

const report = () => {}

export const scriptPorts = defineDomain('scriptPorts', ['hosts'], {
  state: { waits: {}, heard: [] },
  actions: {
    started: reduce((s, { input: { host, ws, name, at, skip } }) => ({
      waits: { ...s.waits, [`${host}/${ws}/${name}`]: { host, ws, name, until: at + WAIT_MS, skip } },
    })),
    said: reduce((s, { input: { n } }) => ({ heard: s.heard.slice(n) })),
    expire: reduce((s, { input: { at } }) => {
      const left = Object.entries(s.waits).filter(([, w]) => w.until > at)
      return left.length === Object.keys(s.waits).length ? undefined : { waits: Object.fromEntries(left) }
    }),
  },
  on: {
    // a ports answer: each wait of its host whose script listens now is heard, once
    'hosts.ports': reduce((s, { input: { host, ports } }) => {
      if (!ports) return undefined
      const heard: Heard[] = [],
        waits = { ...s.waits }
      for (const [k, w] of Object.entries(s.waits)) {
        const port =
          w.host === host
            ? ports.find((p) => p.workspace === w.ws && p.script === w.name && !w.skip.includes(p.pid))
            : undefined
        if (port) (heard.push({ host, name: w.name, port }), delete waits[k])
      }
      return heard.length ? { waits, heard: [...s.heard, ...heard] } : undefined
    }),
  },
  watch: {
    // while a host has a wait: its ports load watched, and the waits past their minute dropped
    follow: watch(
      (s) => [...new Set(Object.values(s.waits).map((w) => w.host))].sort().join('\n'),
      (next, _prev, ctx) => {
        const hs = next ? next.split('\n') : []
        if (!hs.length) return
        for (const host of hs) ctx.emit('hosts.watch', { host, kind: 'ports' }).catch(report)
        const timer = setInterval(() => ctx.emit('scriptPorts.expire', { at: Date.now() }).catch(report), 5000)
        return () => {
          clearInterval(timer)
          for (const host of hs) ctx.emit('hosts.unwatch', { host, kind: 'ports' }).catch(report)
        }
      },
    ),
  },
})
