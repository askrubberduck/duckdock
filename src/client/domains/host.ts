// The hosts domain (eddy): each host's rows and fields (HostState), the one copy the store shows (state.hosts), its
// link, and its reads (host.system once, host.procs every 2 s, a hub's host.info, host.ports, host.terms and
// folders.status every 5 s) read once for every reader while one watches and the host is up; a kind's answer goes when
// its last reader leaves or the host drops. Its load history comes from hostd (hist, then each load notification) and
// goes when the host drops. The answers of readHost's reads stay when it drops, marked down (the human, 2026-11-30).
import { defineDomain, reduce, watch } from '@askrubberduck/eddy'
import type { DomainType, Reduce } from '@askrubberduck/eddy'

import { Duration } from '../../lib/time.ts'
import type {
  AgentKind,
  Artifact,
  ArtifactThread,
  BoardChat,
  AgentOption,
  AgentUsage,
  FactoryReady,
  FactoryLineView,
  FactoryReview,
  Talk,
  ModelInfo,
  HostLoad,
  HostProcs,
  HostStatus,
  HostSystem,
  HostInfo,
  Result,
  ScriptState,
  SettingsView,
  WorkspacePort,
  WorkspaceStatus,
  HostTerm,
} from '../../protocol.ts'
import { isKind, LOAD_EVERY_MS, LOAD_HISTORY } from '../../protocol.ts'
import { applyRow } from '../hosts/rows.ts'
import { downText, msg, type Client, type HostState, type RowChange } from '../types.ts'

export type LoadKind = 'system' | 'procs' | 'hub' | 'ports' | 'terms' | 'folders' | 'boxes'
// folders.status. here: local's own openings, which a paired device may not read.
type FoldersLoad = Result<'folders.status'> & { here?: Result<'folders.allowed'> }
export type HostEntry = {
  host: HostState | null // its rows and fields as the client last said; null: none said yet
  up: boolean // host.connected
  downSince: number // when this client saw it drop, while down; 0 while up or never up
  want: Record<LoadKind, number> // readers watching each kind
  system: HostSystem | null // host.system's answer: read as a reader starts, its load goes stale (load has it live)
  systemErr: string
  procs: HostProcs | null
  procsErr: string
  load: HostLoad[] // the last LOAD_HISTORY loads: host.system's or host.procs' hist, then each load notification
  hub: HostInfo | null // a hub's host.info (its members), kept while a later read fails
  hubErr: string
  ports: WorkspacePort[] | null // host.ports' last answer, the ports workspaces listen on
  portsErr: string
  terms: HostTerm[] | null // host.terms' last answer
  termsErr: string
  folders: FoldersLoad | null // readFolders' last answer
  foldersErr: string
  boxes: Result<'box.list'> | null // box.list's last answer
  boxesErr: string
  reads: { [K in ReadKey]?: Answer<Reads[KindOf<K>]> } // its answers to the reads of scope.ts readHost
  updates: Result<'tool.updates'> | null // the last tool.updates answer (its error inside)
  usage: Partial<Record<AgentKind, AgentUsage>> // each agent's reading as shown (keepUsage)
  usageGood: Partial<Record<AgentKind, AgentUsage>> // each agent's last reading with windows, credits or spend
  models: Record<string, Listing> // agent.models by "agent/project"
  fails: Record<string, number> // failed reads in a row, by what: usage/<agent>, models/<agent/project>
  okAt: Record<string, number> // when each last answered
}
// What each read of scope.ts readHost answers: settings.get, kit.status, kit.list (on the kits' source,
// kitSource), group.list (there too), host.status, factory.list, factory.reviews, factory.talk, factory.ready, workspace.artifacts, script.list,
// factory.counts, workspace.files, board.remote, secret.list, workspace.status, automation.list, automation.runs,
// helper.list,
// library.state.
export type Reads = {
  settings: SettingsView
  kits: Result<'kit.status'> // its kits and the host's group
  kitLib: Result<'kit.list'>
  groups: Result<'group.list'> // on the kits' source
  status: HostStatus
  factory: Result<'factory.list'>
  reviews: FactoryReview[]
  talk: Talk[]
  ready: FactoryReady
  line: FactoryLineView
  artifacts: Artifact[]
  threads: ArtifactThread[] // artifact.threads: a workspace's comment threads
  scripts: ScriptState[]
  counts: Result<'factory.counts'>
  files: string[] // workspace.files' list
  remote: BoardChat[] // board.remote
  secrets: Result<'secret.list'>
  wsStatus: WorkspaceStatus
  autos: Result<'automation.list'> // on the kits' source
  autoRuns: Result<'automation.runs'>
  helpers: Result<'helper.list'>
  library: Result<'library.state'> // its machine id
  bots: Result<'bot.list'>
  catalog: Result<'agent.catalog'>
}
export type ReadKind = keyof Reads
// A read's key: its kind, or kind/sub (factory/<project>: a project's list; factory: the host's; settings/<project>:
// a project's settings; reviews/<project>/
// <key>/<run>: a run's review rounds; talk/<project>/<key>: a key's thread; ready/<project>/<key>: a key's readiness card;
// line/<project>: its line and its tickets' ways, line/<project>/<key>: one ticket's; artifacts/<workspace>: its list;
// scripts/<workspace>: its run scripts; files/<workspace>: its files; remote/<project>: the origin's chats on other
// hosts; wsStatus/<workspace>: its git status; autoRuns/<id>: an automation's journal).
type ReadKey = ReadKind | `${ReadKind}/${string}`
type KindOf<K extends ReadKey> = K extends `${infer R extends ReadKind}/${string}` ? R : K & ReadKind
// A read's answer: v, the last one, kept while a later read fails (till FAILS or STALE_MS) and while its host is down;
// err, the last failure (the down text while its host is down);
// n, the read whose v shows (an older read's answer lands nowhere); asking, the reads under way; at, when v landed;
// fails, failed reads in a row; stale, v is from before a drop: no read landed since.
type Answer<T> = {
  v: T | null
  err: string
  n: number
  asking: number
  at: number
  fails: number
  stale: boolean
}
const NONE: Answer<never> = { v: null, err: '', n: 0, asking: 0, at: 0, fails: 0, stale: false }

// An agent's listing: models null till one landed; error: a failure while none did; until: when to ask again;
// asking: a read went out and its answer has not landed.
type Listing = {
  models: ModelInfo[] | null
  options?: AgentOption[]
  error?: string
  login?: string[] // agent.models' own: it waits for a sign-in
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
  load: Reduce<{ host: string; load: HostLoad }>
  hub: Reduce<{ host: string; i?: HostInfo; err?: string }>
  ports: Reduce<{ host: string; ports?: WorkspacePort[]; err?: string }>
  terms: Reduce<{ host: string; terms?: HostTerm[]; err?: string }>
  folders: Reduce<{ host: string; f?: FoldersLoad; err?: string }>
  boxes: Reduce<{ host: string; b?: Result<'box.list'>; err?: string }>
  ask: Reduce<{ host: string; kind: ReadKey }> // a read went out
  answer: Reduce<{ host: string; kind: ReadKey; n: number; v?: Reads[ReadKind]; err?: string; at: number }>
  updates: Reduce<{ host: string; v: Result<'tool.updates'> }>
  usage: Reduce<{ host: string; agent: AgentKind; u: AgentUsage; at: number }>
  models: Reduce<{
    host: string
    key: string
    at: number
    r?: { models: ModelInfo[]; options?: AgentOption[]; error?: string; login?: string[] }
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

// system: till one read lands, its load then comes as hostd's load notification
const EVERY: Record<LoadKind, number> = {
  system: 5000,
  procs: LOAD_EVERY_MS,
  hub: 5000,
  ports: 5000,
  terms: 5000,
  folders: 5000,
  boxes: 5000,
}
const BLANK: HostEntry = {
  host: null,
  up: false,
  downSince: 0,
  want: { system: 0, procs: 0, hub: 0, ports: 0, terms: 0, folders: 0, boxes: 0 },
  system: null,
  systemErr: '',
  procs: null,
  load: [],
  procsErr: '',
  hub: null,
  hubErr: '',
  ports: null,
  portsErr: '',
  terms: null,
  termsErr: '',
  folders: null,
  foldersErr: '',
  boxes: null,
  boxesErr: '',
  reads: {},
  updates: null,
  usage: {},
  usageGood: {},
  models: {},
  fails: {},
  okAt: {},
}
// What a host answered outside readHost's reads, gone when it drops: its agents' readings and listings, its updates.
const NO_ANSWERS: Partial<HostEntry> = {
  updates: null,
  usage: {},
  usageGood: {},
  models: {},
  fails: {},
  okAt: {},
}
// A known answer goes after FAILS failed reads in a row, or at a failed read when it is older than STALE_MS.
export const FAILS = 3
const STALE_MS = 5 * Duration.Minute
// agent.models is asked again LIST_TTL after an answer (hostd caches 10 min too) and LIST_RETRY after a failure.
export const LIST_TTL = 10 * Duration.Minute,
  LIST_RETRY = 30_000
const NO_LOAD: Record<LoadKind, Partial<HostEntry>> = {
  system: { system: null, systemErr: '' },
  procs: { procs: null, procsErr: '' },
  hub: { hub: null, hubErr: '' },
  ports: { ports: null, portsErr: '' },
  terms: { terms: null, termsErr: '' },
  folders: { folders: null, foldersErr: '' },
  boxes: { boxes: null, boxesErr: '' },
}

let call: Client['call'] | undefined // store.connect()'s client
export const bindHosts = (c: Client['call'] | undefined) => void ((call = c), (noAllowed = false))
// local's own openings. A paired device is refused them: it asks once.
let noAllowed = false
export const readAllowed = async (call: Client['call']) =>
  noAllowed ? undefined : call('local', 'folders.allowed', {}).catch((e) => void (noAllowed ||= isKind(e, 'refused')))
// Nor may it settle a folder's conflict.
export const settlesFolders = () => !noAllowed
export const readFolders = async (call: Client['call'], host: string): Promise<FoldersLoad> => {
  const [status, here] = await Promise.all([
    call(host, 'folders.status', {}),
    host === 'local' ? readAllowed(call) : undefined,
  ])
  return { ...status, ...(here && { here }) }
}

// A host that comes up or drops: back, its pages read again; down, its load and NO_ANSWERS go, its reads' answers stay
// with the down text as their err (stale till a read lands), and downSince is set. A host first seen down (BLANK, up
// false already) still gets its pages' disconnected text.
const link = (e: HostEntry, name: string, up: boolean, at: number): Partial<HostEntry> =>
  e.up === up && e !== BLANK
    ? {}
    : up
      ? {
          up,
          downSince: 0,
          // a kept answer keeps the down text and stale till a read lands; one without a value says nothing
          reads: mapReads(e.reads, (_, a) => (a.v ? a : { ...a, err: '' })),
        }
      : {
          ...NO_LOAD.system,
          ...NO_LOAD.procs,
          ...NO_LOAD.hub,
          ...NO_LOAD.ports,
          ...NO_LOAD.terms,
          ...NO_LOAD.folders,
          ...NO_LOAD.boxes,
          load: [],
          ...NO_ANSWERS,
          // the reads under way stay counted, an older read still lands nowhere
          reads: mapReads(e.reads, (k, a) => ({ ...a, err: k === 'kits' ? '' : downText(name), stale: !!a.v })),
          up,
          downSince: e.up ? at : e.downSince,
        }

const READ_KINDS: ReadKey[] = ['settings', 'kits', 'kitLib', 'status', 'factory']
// each kind's answer and each sub key's (a project's factory list), so a drop marks them all
const mapReads = (r: HostEntry['reads'], f: (k: ReadKey, a: Answer<unknown>) => Answer<unknown>) =>
  Object.fromEntries(
    [...new Set([...READ_KINDS, ...(Object.keys(r) as ReadKey[])])].map((k) => [k, f(k, r[k] ?? NONE)]),
  ) as HostEntry['reads']

// Two answers alike in content (answers are plain JSON from hostd). ponytail: a serialisation per answer; a version
// from hostd if a list grows large.
const same = (a: unknown, b: unknown) => a !== null && JSON.stringify(a) === JSON.stringify(b)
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

// The timers of the host/kind pairs polled now, by "host/kind".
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
    // a host gone from the client's list counts as down, its answers gone: it has no pages to show them
    order: reduce((s, { input: { names, at } }) => {
      const by = { ...s.by }
      for (const [name, e] of Object.entries(s.by))
        if (!names.includes(name)) by[name] = { ...e, ...link(e, name, false, at), reads: {} }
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
        !live(e, 'system') ? undefined : x ? { system: x, load: x.hist, systemErr: '' } : { systemErr: err ?? '' },
      ),
    ),
    procs: reduce((s, { input: { host, p, err } }) =>
      put(s, host, (e) =>
        !live(e, 'procs') ? undefined : p ? { procs: p, load: p.hist, procsErr: '' } : { procsErr: err ?? '' },
      ),
    ),
    // hostd's next load, to every connected host's history: a reader that opens shows it whole
    load: reduce((s, { input: { host, load } }) =>
      put(s, host, (e) => (e.up ? { load: [...e.load, load].slice(-LOAD_HISTORY) } : undefined)),
    ),
    hub: reduce((s, { input: { host, i, err } }) =>
      put(s, host, (e) => (!live(e, 'hub') ? undefined : i ? { hub: i, hubErr: '' } : { hubErr: err ?? '' })),
    ),
    // the same ports again change nothing: a poll every 5 s must not render its readers again
    ports: reduce((s, { input: { host, ports, err } }) =>
      put(s, host, (e) =>
        !live(e, 'ports')
          ? undefined
          : ports
            ? !e.portsErr && JSON.stringify(ports) === JSON.stringify(e.ports)
              ? undefined
              : { ports, portsErr: '' }
            : err === e.portsErr
              ? undefined
              : { portsErr: err ?? '' },
      ),
    ),
    terms: reduce((s, { input: { host, terms, err } }) =>
      put(s, host, (e) =>
        !live(e, 'terms')
          ? undefined
          : terms
            ? !e.termsErr && same(terms, e.terms)
              ? undefined
              : { terms, termsErr: '' }
            : err === e.termsErr
              ? undefined
              : { termsErr: err ?? '' },
      ),
    ),
    folders: reduce((s, { input: { host, f, err } }) =>
      put(s, host, (e) =>
        !live(e, 'folders')
          ? undefined
          : f
            ? !e.foldersErr && same(f, e.folders)
              ? undefined
              : { folders: f, foldersErr: '' }
            : err === e.foldersErr
              ? undefined
              : { foldersErr: err ?? '' },
      ),
    ),
    boxes: reduce((s, { input: { host, b, err } }) =>
      put(s, host, (e) =>
        !live(e, 'boxes')
          ? undefined
          : b
            ? !e.boxesErr && same(b, e.boxes)
              ? undefined
              : { boxes: b, boxesErr: '' }
            : { boxesErr: err ?? '' },
      ),
    ),
    ask: reduce((s, { input: { host, kind } }) =>
      put(s, host, (e) => {
        const a = e.reads[kind] ?? NONE
        return { reads: { ...e.reads, [kind]: { ...a, asking: a.asking + 1 } } }
      }),
    ),
    // an answer or a failure after a later read's, or after its host dropped, lands nowhere: an older answer never
    // replaces a newer failure. A failure only counts unless its known answer goes (FAILS, STALE_MS)
    answer: reduce((s, { input: { host, kind, n, v, err, at } }) =>
      put(s, host, (e) => {
        const was = e.reads[kind] ?? NONE,
          a = { ...was, asking: Math.max(0, was.asking - 1) }
        const to = (x: Answer<unknown>) => ({ reads: { ...e.reads, [kind]: x } })
        if (off(e) || n <= was.n) return was.asking ? to(a) : undefined
        // an answer equal to the one shown keeps its reference: a reader of it moves only when it changed
        if (v) return to({ ...a, v: same(was.v, v) ? was.v : v, err: '', n, at, fails: 0, stale: false })
        const fails = a.fails + 1,
          drop = fails >= FAILS || at - a.at > STALE_MS
        return to({ ...a, err: err ?? '', n, fails, ...(drop && { v: null }) })
      }),
    ),
    updates: reduce((s, { input: { host, v } }) =>
      put(s, host, (e) =>
        // a check that did not ask for them keeps the models' needs
        off(e) ? undefined : { updates: { ...(e.updates?.needs && { needs: e.updates.needs }), ...v } },
      ),
    ),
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
    // hostd samples its load at the full pace only for a screen that shows it.
    pace: watch(
      (s) =>
        Object.entries(s.by)
          .filter(([, e]) => live(e, 'system') || live(e, 'procs'))
          .map(([h]) => h)
          .sort(),
      (now, was) => {
        const tell = (host: string, idle: boolean) => void call?.(host, 'host.load', { on: true, idle }).catch(() => {})
        for (const h of now) if (!was?.includes(h)) tell(h, false)
        for (const h of was ?? []) if (!now.includes(h)) tell(h, true)
      },
    ),
    // Starts a pair's timer as it goes live and stops it as it goes off; the pairs that stay keep theirs.
    poll: watch(
      (s) =>
        Object.entries(s.by)
          .flatMap(([h, e]) => (Object.keys(EVERY) as LoadKind[]).filter((k) => live(e, k)).map((k) => `${h}/${k}`))
          .sort(),
      (keys, _prev, ctx) => {
        for (const [k, id] of timers) if (!keys.includes(k)) (clearInterval(id), timers.delete(k))
        for (const k of keys) {
          if (timers.has(k)) continue
          const host = k.slice(0, k.lastIndexOf('/')),
            kind = k.slice(k.lastIndexOf('/') + 1) as LoadKind
          const read = async () => {
            if (!call) return
            let x: {
              s?: HostSystem
              p?: HostProcs
              i?: HostInfo
              ports?: WorkspacePort[]
              terms?: HostTerm[]
              f?: FoldersLoad
              b?: Result<'box.list'>
              err?: string
            }
            try {
              x =
                kind === 'system'
                  ? { s: await call(host, 'host.system', {}) }
                  : kind === 'procs'
                    ? { p: await call(host, 'host.procs', {}) }
                    : kind === 'hub'
                      ? { i: await call(host, 'host.info', {}) }
                      : kind === 'ports'
                        ? { ports: (await call(host, 'host.ports', {})).ports }
                        : kind === 'terms'
                          ? { terms: (await call(host, 'host.terms', {})).terms }
                          : kind === 'folders'
                            ? { f: await readFolders(call, host) }
                            : { b: await call(host, 'box.list', {}) }
            } catch (e) {
              x = { err: msg(e) }
            }
            // a reply to a pair's earlier timer lands nowhere
            if (timers.get(k) !== id) return
            if (kind === 'system' && x.s) clearInterval(id) // its pair stays: no read again till it goes and comes back
            await ctx.emit(`hosts.${kind}`, { host, ...x }).catch(() => {})
          }
          const id = setInterval(read, EVERY[kind])
          timers.set(k, id)
          void read()
        }
      },
    ),
  },
})
