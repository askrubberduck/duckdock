// The hosts domain (eddy): each host's link as the store last synced it, and its load (host.system every 5 s, host.procs
// every 2 s) read once for every reader while one watches and the host is up. A kind's samples go when its last
// reader leaves or the host drops: a reader that comes back starts a fresh history.
import { defineDomain, reduce, watch } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type {
  AgentKind,
  AgentOption,
  AgentUsage,
  ModelInfo,
  HostLoad,
  HostProcs,
  HostStatus,
  HostSystem,
  Result,
  SettingsView,
} from '../protocol.ts'
import { msg, type Client } from './types.ts'

export type LoadKind = 'system' | 'procs'
export type HostEntry = {
  up: boolean
  downSince: number // when this client saw it drop, while down; 0 while up or never up
  want: Record<LoadKind, number> // readers watching each kind
  system: HostSystem[] // the last LOAD_HISTORY answers, oldest first
  systemErr: string
  procs: HostProcs | null
  procsLoad: HostLoad[] // host.procs' loads, the last LOAD_HISTORY
  procsErr: string
  settings: SettingsView | null // the last settings.get answer; kept while the host is down
  settingsErr: string
  settingsN: number // the read whose answer shows: an older read's answer lands nowhere
  status: HostStatus | null // the last host.status answer; kept while a later read fails
  statusErr: string
  statusN: number
  statusAt: number // when status landed
  updates: Result<'tool.updates'> | null // the last tool.updates answer (its error inside)
  usage: Partial<Record<AgentKind, AgentUsage>> // each agent's reading as shown (keepUsage)
  usageGood: Partial<Record<AgentKind, AgentUsage>> // each agent's last reading with windows, credits or spend
  models: Record<string, Listing> // agent.models by "agent/project"
}
// An agent's listing: models null till one landed; error: a failure while none did; until: when to ask again.
export type Listing = { models: ModelInfo[] | null; options?: AgentOption[]; error?: string; until: number }
type HostsState = { by: Record<string, HostEntry> }
type One = { host: string; kind: LoadKind }
type HostsActions = {
  seen: Reduce<{ hosts: { name: string; up: boolean }[]; at: number }>
  watch: Reduce<One>
  unwatch: Reduce<One>
  system: Reduce<{ host: string; s?: HostSystem; err?: string }>
  procs: Reduce<{ host: string; p?: HostProcs; err?: string }>
  settings: Reduce<{ host: string; n: number; v?: SettingsView; err?: string }>
  status: Reduce<{ host: string; n: number; v?: HostStatus; err?: string; at: number }>
  updates: Reduce<{ host: string; v: Result<'tool.updates'> }>
  usage: Reduce<{ host: string; agent: AgentKind; u: AgentUsage }>
  models: Reduce<{ host: string; key: string; l: Listing }>
  asked: Reduce // a read went out: its readers show it under way (scope.on); nothing folds
  reset: Reduce
}

declare module '@askrubberduck/eddy' {
  interface Domains {
    hosts: DomainType<HostsState, HostsActions>
  }
}

export const LOAD_HISTORY = 30 // load samples a host keeps, its spark
const EVERY: Record<LoadKind, number> = { system: 5000, procs: 2000 }
const BLANK: HostEntry = {
  up: false,
  downSince: 0,
  want: { system: 0, procs: 0 },
  system: [],
  systemErr: '',
  procs: null,
  procsLoad: [],
  procsErr: '',
  settings: null,
  settingsErr: '',
  settingsN: 0,
  status: null,
  statusErr: '',
  statusN: 0,
  statusAt: 0,
  updates: null,
  usage: {},
  usageGood: {},
  models: {},
}
const NO_LOAD: Record<LoadKind, Partial<HostEntry>> = {
  system: { system: [], systemErr: '' },
  procs: { procs: null, procsLoad: [], procsErr: '' },
}

let call: Client['call'] | undefined // store.connect()'s client
export const bindHosts = (c: Client['call'] | undefined) => void (call = c)

const put = (s: HostsState, host: string, f: (e: HostEntry) => Partial<HostEntry> | undefined) => {
  const e = s.by[host] ?? BLANK,
    p = f(e)
  return p && { by: { ...s.by, [host]: { ...e, ...p } } }
}
// A usage reading with something to show: its windows, credits or spend.
export const goodUsage = (u: AgentUsage) => u.windows.length > 0 || !!u.credits || !!u.spent
// The reading shown: the last good one of the same account (or of none: an error) while the new one is empty or
// failed, so the limits do not blink out; else the new one.
const keepUsage = (u: AgentUsage, good: AgentUsage | undefined) =>
  goodUsage(u) || !good || (u.account?.id && good.account?.id !== u.account.id) ? u : good
const live = (e: HostEntry, kind: LoadKind) => e.up && e.want[kind] > 0

// The timers of the host/kind pairs polled now, by "host/kind". ponytail: one poll per pair on a timer; a host.load
// push from hostd if polling grows costly.
const timers = new Map<string, ReturnType<typeof setInterval>>()

export const hosts = defineDomain('hosts', [], {
  state: { by: {} },
  actions: {
    seen: reduce((s, { input }) => {
      let by: Record<string, HostEntry> | undefined
      // a host gone from the client's list counts as down
      const named = new Set(input.hosts.map((h) => h.name))
      const all = [
        ...input.hosts,
        ...Object.keys(s.by)
          .filter((h) => !named.has(h))
          .map((name) => ({ name, up: false })),
      ]
      for (const { name, up } of all) {
        const e = s.by[name] ?? BLANK
        if (e.up === up && s.by[name]) continue
        by ??= { ...s.by }
        by[name] = up
          ? { ...e, up, downSince: 0 }
          : { ...e, ...NO_LOAD.system, ...NO_LOAD.procs, up, downSince: e.up ? input.at : e.downSince }
      }
      return by && { by }
    }),
    watch: reduce((s, { input: { host, kind } }) =>
      put(s, host, (e) => ({ want: { ...e.want, [kind]: e.want[kind] + 1 } })),
    ),
    unwatch: reduce((s, { input: { host, kind } }) =>
      put(s, host, (e) => {
        const n = Math.max(0, e.want[kind] - 1)
        return { want: { ...e.want, [kind]: n }, ...(!n && NO_LOAD[kind]) }
      }),
    ),
    // a reply after its readers left or its host dropped lands nowhere
    system: reduce((s, { input: { host, s: x, err } }) =>
      put(s, host, (e) =>
        !live(e, 'system')
          ? undefined
          : x
            ? { system: [...e.system, x].slice(-LOAD_HISTORY), systemErr: '' }
            : { systemErr: err ?? '' },
      ),
    ),
    procs: reduce((s, { input: { host, p, err } }) =>
      put(s, host, (e) =>
        !live(e, 'procs')
          ? undefined
          : p
            ? { procs: p, procsLoad: [...e.procsLoad, p.load].slice(-LOAD_HISTORY), procsErr: '' }
            : { procsErr: err ?? '' },
      ),
    ),
    settings: reduce((s, { input: { host, n, v, err } }) =>
      put(s, host, (e) =>
        n <= e.settingsN ? undefined : v ? { settings: v, settingsErr: '', settingsN: n } : { settingsErr: err ?? '' },
      ),
    ),
    status: reduce((s, { input: { host, n, v, err, at } }) =>
      put(s, host, (e) =>
        n <= e.statusN
          ? undefined
          : v
            ? { status: v, statusErr: '', statusN: n, statusAt: at }
            : { statusErr: err ?? '' },
      ),
    ),
    updates: reduce((s, { input: { host, v } }) => put(s, host, () => ({ updates: v }))),
    usage: reduce((s, { input: { host, agent, u } }) =>
      put(s, host, (e) => {
        // a read answered from hostd's cache after a newer push lands nowhere
        if (u.fetchedAt < (e.usage[agent]?.fetchedAt ?? 0)) return undefined
        const good = goodUsage(u) ? u : e.usageGood[agent]
        return {
          usage: { ...e.usage, [agent]: keepUsage(u, good) },
          usageGood: good ? { ...e.usageGood, [agent]: good } : e.usageGood,
        }
      }),
    ),
    models: reduce((s, { input: { host, key, l } }) => put(s, host, (e) => ({ models: { ...e.models, [key]: l } }))),
    asked: reduce({}),
    reset: reduce({ by: {} }),
  },
  watch: {
    // Starts a pair's timer as it goes live and stops it as it goes off; the pairs that stay keep theirs.
    poll: watch(
      (s) =>
        Object.entries(s.by)
          .flatMap(([h, e]) => (['system', 'procs'] as const).filter((k) => live(e, k)).map((k) => `${h}/${k}`))
          .sort(),
      (keys, _prev, ctx) => {
        for (const [k, id] of timers) if (!keys.includes(k)) (clearInterval(id), timers.delete(k))
        for (const k of keys) {
          if (timers.has(k)) continue
          const host = k.slice(0, k.lastIndexOf('/')),
            kind = k.slice(k.lastIndexOf('/') + 1) as LoadKind
          const read = async () => {
            if (!call) return
            let x: { s?: HostSystem; p?: HostProcs; err?: string }
            try {
              // awaited: conn's call throws at once for a host it does not know
              x =
                kind === 'system'
                  ? { s: await call(host, 'host.system', {}) }
                  : { p: await call(host, 'host.procs', {}) }
            } catch (e) {
              x = { err: msg(e) }
            }
            // a reply to a pair's earlier timer lands nowhere
            if (timers.get(k) === id) await ctx.emit(`hosts.${kind}`, { host, ...x }).catch(() => {})
          }
          const id = setInterval(read, EVERY[kind])
          timers.set(k, id)
          void read()
        }
      },
    ),
  },
})
