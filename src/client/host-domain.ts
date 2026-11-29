// The hosts domain (eddy): each host's rows and fields (HostState), the one copy the store shows (state.hosts), its
// link, and its load (host.system every 5 s, host.procs every 2 s) read once for every reader while one watches and the
// host is up. A kind's samples go when its last reader leaves or the host drops: a reader that comes back starts a fresh
// history.
import { defineDomain, reduce, watch } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import type {
  AgentKind,
  AgentOption,
  AgentUsage,
  ModelInfo,
  HostKit,
  HostLoad,
  HostProcs,
  HostStatus,
  HostSystem,
  Result,
  SettingsView,
} from '../protocol.ts'
import { applyRow } from './host-rows.ts'
import { downText, msg, type Client, type HostState, type RowChange } from './types.ts'

export type LoadKind = 'system' | 'procs'
export type HostEntry = {
  host: HostState | null // its rows and fields as the client last said; null: none said yet
  up: boolean // host.connected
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
  kits: HostKit[] | null // its kit.status
  kitsN: number
  kitLib: Result<'kit.list'> | null // the kit library, when it is the kits' source (kitSource)
  kitLibErr: string
  kitLibN: number
  status: HostStatus | null // the last host.status answer; kept while a later read fails
  statusErr: string
  statusN: number
  statusAt: number // when status landed
  updates: Result<'tool.updates'> | null // the last tool.updates answer (its error inside)
  usage: Partial<Record<AgentKind, AgentUsage>> // each agent's reading as shown (keepUsage)
  usageGood: Partial<Record<AgentKind, AgentUsage>> // each agent's last reading with windows, credits or spend
  models: Record<string, Listing> // agent.models by "agent/project"
  fails: Record<string, number> // failed reads in a row, by what: settings, status, usage/<agent>, models/<agent/project>
  okAt: Record<string, number> // when each last answered
}
// An agent's listing: models null till one landed; error: a failure while none did; until: when to ask again;
// asking: a read went out and its answer has not landed.
export type Listing = {
  models: ModelInfo[] | null
  options?: AgentOption[]
  error?: string
  until: number
  asking?: true
}
type HostsState = { by: Record<string, HostEntry>; order: string[] } // order: the client's hosts, in its order
type One = { host: string; kind: LoadKind }
type HostsActions = {
  snapshot: Reduce<{ host: HostState; at: number }> // a host whole: its connect, a field, its drop
  row: Reduce<{ host: string; change: RowChange }> // one row of a host
  order: Reduce<{ names: string[]; at: number }> // a host added or removed
  watch: Reduce<One>
  unwatch: Reduce<One>
  system: Reduce<{ host: string; s?: HostSystem; err?: string }>
  procs: Reduce<{ host: string; p?: HostProcs; err?: string }>
  settings: Reduce<{ host: string; n: number; v?: SettingsView; err?: string; at: number }>
  kits: Reduce<{ host: string; n: number; v?: HostKit[]; at: number }>
  kitLib: Reduce<{ host: string; n: number; v?: Result<'kit.list'>; err?: string; at: number }>
  status: Reduce<{ host: string; n: number; v?: HostStatus; err?: string; at: number }>
  updates: Reduce<{ host: string; v: Result<'tool.updates'> }>
  usage: Reduce<{ host: string; agent: AgentKind; u: AgentUsage; at: number }>
  models: Reduce<{
    host: string
    key: string
    at: number
    r?: { models: ModelInfo[]; options?: AgentOption[]; error?: string }
    err?: string
  }>
  asked: Reduce<{ host: string; key: string }> // a listing's read went out: its readers show it under way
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
  host: null,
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
  kits: null,
  kitsN: 0,
  kitLib: null,
  kitLibErr: '',
  kitLibN: 0,
  status: null,
  statusErr: '',
  statusN: 0,
  statusAt: 0,
  updates: null,
  usage: {},
  usageGood: {},
  models: {},
  fails: {},
  okAt: {},
}
// What a host answered, gone when it drops: a disconnected host shows as one (its settings and status say so, as a
// read of them would), never with its last answers.
const NO_ANSWERS: Partial<HostEntry> = {
  settings: null,
  settingsErr: '',
  kits: null,
  kitLib: null,
  kitLibErr: '',
  status: null,
  statusErr: '',
  statusAt: 0,
  updates: null,
  usage: {},
  usageGood: {},
  models: {},
  fails: {},
  okAt: {},
}
// A known answer goes after FAILS failed reads in a row, or at a failed read when it is older than STALE_MS.
export const FAILS = 3,
  STALE_MS = 5 * 60_000
// agent.models is asked again LIST_TTL after an answer (hostd caches 10 min too) and LIST_RETRY after a failure.
export const LIST_TTL = 10 * 60_000,
  LIST_RETRY = 30_000
const NO_LOAD: Record<LoadKind, Partial<HostEntry>> = {
  system: { system: [], systemErr: '' },
  procs: { procs: null, procsLoad: [], procsErr: '' },
}

let call: Client['call'] | undefined // store.connect()'s client
export const bindHosts = (c: Client['call'] | undefined) => void (call = c)

// A host that comes up or drops: back, its pages read again; down, its answers and load go and downSince is set. A host
// first seen down (BLANK, up false already) still gets its pages' disconnected text.
const link = (e: HostEntry, name: string, up: boolean, at: number): Partial<HostEntry> =>
  e.up === up && e !== BLANK
    ? {}
    : up
      ? { up, downSince: 0, settingsErr: '', statusErr: '' }
      : {
          ...NO_LOAD.system,
          ...NO_LOAD.procs,
          ...NO_ANSWERS,
          settingsErr: downText(name),
          statusErr: downText(name),
          kitLibErr: downText(name), // the kits page says the source is off, not a blank library
          up,
          downSince: e.up ? at : e.downSince,
        }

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
// a host that dropped: an answer that comes after lands nowhere
export const off = (e: HostEntry) => !e.up && e.downSince > 0
const answered = (e: HostEntry, k: string, at: number) => ({
  fails: { ...e.fails, [k]: 0 },
  okAt: { ...e.okAt, [k]: at },
})
// A failed read of k: its count, and whether the known answer goes.
const failed = (e: HostEntry, k: string, at: number) => {
  const n = (e.fails[k] ?? 0) + 1
  return { fails: { ...e.fails, [k]: n }, drop: n >= FAILS || at - (e.okAt[k] ?? 0) > STALE_MS }
}

// The timers of the host/kind pairs polled now, by "host/kind". ponytail: one poll per pair on a timer; a host.load
// push from hostd if polling grows costly.
const timers = new Map<string, ReturnType<typeof setInterval>>()

export const hosts = defineDomain('hosts', [], {
  state: { by: {}, order: [] },
  actions: {
    // downSince is this domain's (the store's projection adds it): one a snapshot carries goes
    snapshot: reduce((s, { input, input: { at } }) => {
      const { downSince: _, ...rest } = input.host,
        host = 'downSince' in input.host ? rest : input.host
      return put(s, host.name, (e) =>
        e.host === host && e.up === host.connected ? undefined : { host, ...link(e, host.name, host.connected, at) },
      )
    }),
    // a row of a host no snapshot named yet lands nowhere: its connect's snapshot carries it
    row: reduce((s, { input: { host, change } }) =>
      put(s, host, (e) => (e.host ? { host: applyRow(e.host, change) } : undefined)),
    ),
    // a host gone from the client's list counts as down
    order: reduce((s, { input: { names, at } }) => {
      const by = { ...s.by }
      for (const [name, e] of Object.entries(s.by))
        if (!names.includes(name)) by[name] = { ...e, ...link(e, name, false, at) }
      return { by, order: names }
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
    settings: reduce((s, { input: { host, n, v, err, at } }) =>
      put(s, host, (e) => {
        if (off(e) || n <= e.settingsN) return undefined
        if (v) return { settings: v, settingsErr: '', settingsN: n, ...answered(e, 'settings', at) }
        const { fails, drop } = failed(e, 'settings', at)
        return { settingsErr: err ?? '', fails, ...(drop && { settings: null }) }
      }),
    ),
    // kit.status of a host, kept as its settings are; a failure only counts (the kits page shows none for it)
    kits: reduce((s, { input: { host, n, v, at } }) =>
      put(s, host, (e) => {
        if (off(e) || n <= e.kitsN) return undefined
        if (v) return { kits: v, kitsN: n, ...answered(e, 'kits', at) }
        const { fails, drop } = failed(e, 'kits', at)
        return { fails, ...(drop && { kits: null }) }
      }),
    ),
    kitLib: reduce((s, { input: { host, n, v, err, at } }) =>
      put(s, host, (e) => {
        if (off(e) || n <= e.kitLibN) return undefined
        if (v) return { kitLib: v, kitLibErr: '', kitLibN: n, ...answered(e, 'kitLib', at) }
        const { fails, drop } = failed(e, 'kitLib', at)
        return { kitLibErr: err ?? '', fails, ...(drop && { kitLib: null }) }
      }),
    ),
    status: reduce((s, { input: { host, n, v, err, at } }) =>
      put(s, host, (e) => {
        if (off(e) || n <= e.statusN) return undefined
        if (v) return { status: v, statusErr: '', statusN: n, statusAt: at, ...answered(e, 'status', at) }
        const { fails, drop } = failed(e, 'status', at)
        return { statusErr: err ?? '', fails, ...(drop && { status: null, statusAt: 0 }) }
      }),
    ),
    updates: reduce((s, { input: { host, v } }) => put(s, host, (e) => (off(e) ? undefined : { updates: v }))),
    // at: this client's clock, for FAILS and STALE_MS; fetchedAt is hostd's (an error reading's is this client's)
    usage: reduce((s, { input: { host, agent, u, at } }) =>
      put(s, host, (e) => {
        // a read answered from hostd's cache after a newer push lands nowhere
        if (off(e) || (!u.error && u.fetchedAt < (e.usage[agent]?.fetchedAt ?? 0))) return undefined
        const k = `usage/${agent}`
        if (u.error) {
          const { fails, drop } = failed(e, k, at)
          if (drop) {
            const { [agent]: _, ...usageGood } = e.usageGood
            return { usage: { ...e.usage, [agent]: u }, usageGood, fails }
          }
          return { usage: { ...e.usage, [agent]: keepUsage(u, e.usageGood[agent]) }, fails }
        }
        const good = goodUsage(u) ? u : e.usageGood[agent]
        return {
          usage: { ...e.usage, [agent]: keepUsage(u, good) },
          usageGood: good ? { ...e.usageGood, [agent]: good } : e.usageGood,
          ...answered(e, k, at),
        }
      }),
    ),
    // A listing's answer; a failure keeps what was listed (its error shows while nothing is) until it goes (FAILS).
    models: reduce((s, { input: { host, key, at, r, err } }) =>
      put(s, host, (e) => {
        if (off(e)) return undefined
        const k = `models/${key}`
        if (r) return { models: { ...e.models, [key]: { ...r, until: at + LIST_TTL } }, ...answered(e, k, at) }
        const { fails, drop } = failed(e, k, at),
          was = e.models[key]
        const l: Listing =
          was?.models && !drop
            ? { models: was.models, ...(was.options && { options: was.options }), until: at + LIST_RETRY }
            : { models: null, ...(err && { error: err }), until: at + LIST_RETRY }
        return { models: { ...e.models, [key]: l }, fails }
      }),
    ),
    asked: reduce((s, { input: { host, key } }) =>
      put(s, host, (e) => {
        const was = e.models[key]
        return off(e) || was?.asking
          ? undefined
          : {
              models: { ...e.models, [key]: was ? { ...was, asking: true } : { models: null, until: 0, asking: true } },
            }
      }),
    ),
    reset: reduce({ by: {}, order: [] }),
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
