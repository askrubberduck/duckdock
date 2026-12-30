// The portForwards domain (eddy): a forward this client opened to a workspace's port (ports/loopback.ts localUrl: a port's
// Open or Copy, a link to it), held while its host's ports load (domains/host.ts 'ports') lists the port. Once the
// port is gone from two answers in a row, the forward is given back by the frontend's release (bindForwards): hostd
// answers a failed or slow read with no ports, and one such answer must not close a server that still listens.
import { defineDomain, reduce, watch } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

type Held = { host: string; port: number; id: number; miss?: number } // id: the forward's ref, one an open
type PortForwardsState = { held: Held[]; drop: Held[] }
type PortForwardsActions = {
  held: Reduce<Held>
  released: Reduce<{ n: number }> // the first n dropped were given back
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    portForwards: DomainType<PortForwardsState, PortForwardsActions, {}, 'hosts'>
  }
}

const report = () => {}
let release: ((id: number) => unknown) | undefined
// The frontend's release of a forward's ref: the app's url.unforward, the TUI's hostUnforward.
export const bindForwards = (r: typeof release) => void (release = r)

export const portForwards = defineDomain('portForwards', ['hosts'], {
  state: { held: [], drop: [] },
  actions: {
    held: reduce((s, { input }) => ({ held: [...s.held, input] })),
    released: reduce((s, { input: { n } }) => ({ drop: s.drop.slice(n) })),
  },
  on: {
    // a ports answer: each held forward of its host whose port is missing from it, the second time, is dropped
    'hosts.ports': reduce((s, { input: { host, ports } }) => {
      if (!ports) return undefined
      const held: Held[] = [],
        drop: Held[] = []
      for (const h of s.held)
        if (h.host !== host || ports.some((p) => p.port === h.port)) held.push(h.miss ? { ...h, miss: 0 } : h)
        else if (h.miss) drop.push(h)
        else held.push({ ...h, miss: 1 })
      return held.some((h, i) => h !== s.held[i]) || drop.length ? { held, drop: [...s.drop, ...drop] } : undefined
    }),
  },
  watch: {
    // while a host has a held forward: its ports load watched
    follow: watch(
      (s) => [...new Set(s.held.map((h) => h.host))].sort().join('\n'),
      (next, _prev, ctx) => {
        const hs = next ? next.split('\n') : []
        for (const host of hs) ctx.emit('hosts.watch', { host, kind: 'ports' }).catch(report)
        return () => {
          for (const host of hs) ctx.emit('hosts.unwatch', { host, kind: 'ports' }).catch(report)
        }
      },
    ),
    give: watch(
      (s) => s.drop,
      (drop, _prev, ctx) => {
        if (!drop.length) return
        for (const h of drop) void Promise.resolve(h.id).then(release).catch(report)
        ctx.emit('portForwards.released', { n: drop.length }).catch(report)
      },
    ),
  },
})
