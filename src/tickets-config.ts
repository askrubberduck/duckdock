// The trackers' config (trackers.json, client/prefs.ts): the human's patch over it, what leaves serve, what a host keeps
// of it, and which login an op goes through.
import { originKey, TRACKER_SECRETS, type SyncedTrackers, type TrackerArgs, type TrackerOp } from './protocol.ts'
import { parse, trackersPatch } from './settings-schema.ts'
import {
  configured,
  entryOf,
  ISSUE_SITE,
  isTracker,
  kindOf,
  mappedAnywhere,
  mapsForKey,
  mapsOf,
  mapsToAsk,
  outerParent,
  TRACKER_NAME,
  trackerName,
  type RepoMap,
  type Tracker,
  type Trackers,
  type TrackersView,
} from './tickets-shared.ts'

// A tracker's access as its kind has it: a Linear key, a Jira's site, email and token, an issue tracker's site with a
// token or a host's login.
type Access = { name?: string; apiKey?: string; site?: string; email?: string; token?: string; host?: string }
export const accessOf = (c: Trackers | SyncedTrackers, x: Tracker) => c[x] as Access | undefined
const byId = <T>(c: Trackers | SyncedTrackers, f: (x: Tracker, a: Access) => T | undefined) =>
  Object.fromEntries(
    configured(c).flatMap((x) => {
      const v = f(x, accessOf(c, x)!)
      return v === undefined ? [] : [[x, v]]
    }),
  )

export const trackersView = (c: Trackers): TrackersView => ({
  ...byId(c, (_, { apiKey: _k, token: _t, ...a }) => ({ ...a, set: true })),
  repos: c.repos ?? {},
  agents: c.agents ?? 'relay',
})

export const hasTracker = (c: Trackers | SyncedTrackers) => configured(c).length > 0
const loginAt = ({ host, ...v }: Access, name: string) => {
  if (host === name) return { ...v, host: '' }
  return { ...v, ...(host !== undefined && { host: host || 'the hub' }) } // a hub's own login, as its member is told: not the member's
}
// The host whose login a tracker goes through ('': this one); undefined: its own key or token.
export const loginHost = (c: Trackers | SyncedTrackers, x: Tracker) => accessOf(c, x)?.host
export const signsIn = (c: Trackers | SyncedTrackers, x: Tracker) => loginHost(c, x) !== undefined
// What a host keeps of the client's trackers (tracker.sync): no token and no name. tokensOf's go apart, as secrets
// (trackerSecret). name: the host's; one that signs in there has host '' (its own login), one that signs in elsewhere
// that host's name.
export const syncedOf = (c: Trackers, name: string): SyncedTrackers => ({
  ...byId(c, (_, { name: _n, apiKey: _k, token: _t, ...a }) => loginAt(a, name)),
  ...(c.repos && Object.keys(c.repos).length && { repos: c.repos }),
})
// before 0.17.0 a host knows one tracker a kind, by its bare kind: what it can take of t. undefined: all of it.
export const plainOf = (t: SyncedTrackers): SyncedTrackers | undefined => {
  const plain = (x: Tracker) => x === kindOf(x),
    on = configured(t)
  if (on.every(plain)) return undefined
  const repos = Object.entries(t.repos ?? {}).flatMap(([k, e]) => {
    const left = entryOf(mapsOf(e).filter((m) => plain(m.tracker)))
    return left ? [[k, left] as const] : []
  })
  return {
    ...Object.fromEntries(on.filter(plain).map((x) => [x, t[x]])),
    ...(repos.length && { repos: Object.fromEntries(repos) }),
  }
}
const ADDED = 'DUCKDOCK_TRACKER_'
export const trackerSecret = (x: Tracker): string =>
  x === kindOf(x) ? TRACKER_SECRETS[kindOf(x)] : `${ADDED}${x.replace('-', '_').toUpperCase()}`
export const isTrackerSecret = (name: string) =>
  name.startsWith(ADDED) || Object.values(TRACKER_SECRETS).some((x) => x === name)
// Each secret that c's trackers need on a host, by its name.
export const tokensOf = (c: Trackers) =>
  new Map(
    configured(c).flatMap((x) => {
      const a = accessOf(c, x)!,
        v = a.apiKey ?? a.token
      return v ? [[trackerSecret(x), v] as const] : []
    }),
  )
// The two back in one, on the host: a tracker without its token is left out.
export const withTokens = (t: SyncedTrackers, token: (x: Tracker) => string | undefined): Trackers => ({
  ...byId(t, (x, a) => {
    if (a.host !== undefined) return a
    const v = token(x)
    return v ? { ...a, [kindOf(x) === 'linear' ? 'apiKey' : 'token']: v } : undefined
  }),
  ...(t.repos && { repos: t.repos }),
})

const jiraBasic = (a: Access) => btoa(`${a.email}:${a.token}`)
// A tracker's Authorization header, as its port asks for it.
export const authOf = (c: Trackers, x: Tracker): string => {
  const a = accessOf(c, x)!
  return kindOf(x) === 'linear' ? a.apiKey! : kindOf(x) === 'jira' ? `Basic ${jiraBasic(a)}` : `Bearer ${a.token}`
}
// The trackers' credentials as redact() takes them: a tracker's refusal or a sync's warning never prints one.
export const trackerSecrets = (c: Trackers): Record<string, string> =>
  Object.fromEntries(
    configured(c).flatMap((x) => {
      const a = accessOf(c, x)!,
        k = x.replace('-', '_').toUpperCase()
      return [[k, a.apiKey ?? a.token ?? ''], ...(kindOf(x) === 'jira' ? [[`${k}_BASIC`, jiraBasic(a)]] : [])]
    }),
  )

const str = (v: string | undefined, what: string) => {
  if (!v?.trim() || v.length > 2000) throw new Error(`${what} must be a non-empty string`)
  return v.trim()
}
const httpsSite = (name: string, v: string | undefined) => {
  const at = new URL(str(v, `${name} site`).replace(/^(?!https?:\/\/)/i, 'https://'))
  if (at.protocol !== 'https:') throw new Error(`${name} site must be https`)
  return at.origin
}
// A tracker's site and token, the patch over the saved ones; site: the one to take when neither names it.
function siteOf(name: string, was: Access | undefined, p: { site?: string; token?: string }, site?: string) {
  const at = httpsSite(name, p.site ?? was?.site ?? site)
  // Who changes the site may not know the saved token: it never goes to another one.
  if (was && at !== was.site && !p.token) throw new Error(`a new ${name} site needs its API token: enter it again`)
  return { site: at, token: str(p.token ?? was?.token, `${name} API token`) }
}
const patched = (x: Tracker, was: Access | undefined, p: Access): Access => {
  const kind = kindOf(x)
  if (kind === 'linear') return { apiKey: str(p.apiKey ?? was?.apiKey, 'Linear API key') }
  const name = TRACKER_NAME[kind]
  if (kind === 'jira') return { ...siteOf(name, was, p), email: str(p.email ?? was?.email, `${name} email`) }
  const host = p.host ?? (p.token === undefined ? was?.host : undefined)
  if (host !== undefined && p.token !== undefined) throw new Error(`${name}: a token or a host, not both`)
  return host === undefined
    ? siteOf(name, was, p, ISSUE_SITE[kind])
    : { site: httpsSite(name, p.site ?? was?.site ?? ISSUE_SITE[kind]), host: str(host, `${name} host`) }
}
// A tracker's name after a patch: the human's, one no other has; '' or none: its own, numbered while another has it.
function named(c: Trackers, x: Tracker, name: string | undefined): string | undefined {
  const taken = new Set(configured(c).flatMap((y) => (y === x ? [] : [trackerName(c, y)])))
  if (name) {
    if (taken.has(name)) throw new Error(`another tracker is named ${name}`)
    return name
  }
  const own = trackerName({ ...c, [x]: { ...accessOf(c, x), name: undefined } }, x)
  if (!taken.has(own)) return undefined
  let n = 2
  while (taken.has(`${own} ${n}`)) n++
  return `${own} ${n}`
}
// trackers.set's patch, as serve got it: parsed here, its door.
export function patchTrackers(c: Trackers, raw: unknown): Trackers {
  const p = parse(trackersPatch, raw, ''),
    out: Trackers = { ...c }
  for (const x of Object.keys(p).filter(isTracker)) {
    const v = p[x] as Access | null | undefined,
      was = accessOf(c, x)
    if (v === null) {
      delete out[x]
      const left = Object.entries(out.repos ?? {}).map(
        ([k, e]) => [k, entryOf(mapsOf(e).filter((m) => m.tracker !== x))] as const,
      )
      if (out.repos) out.repos = Object.fromEntries(left.flatMap(([k, e]) => (e ? [[k, e]] : [])))
    } else if (v) {
      Object.assign(out, { [x]: patched(x, was, v) })
      const name = named(out, x, (v.name ?? was?.name)?.trim())
      if (name) accessOf(out, x)!.name = name
    }
  }
  if (p.repos) {
    const repos = { ...out.repos }
    // Keys are originKeys as the caller computed them, used as is: originKey is not idempotent (foo.git.git keys to
    // foo.git, whose own key is foo), so keying a key again can name another repository.
    const one = (v: RepoMap): RepoMap => ({
      tracker: v.tracker,
      ...(v.scope && { scope: v.scope }),
      ...Object.fromEntries(
        (['team', 'project', 'jql'] as const).flatMap((x) => (v[x] === undefined ? [] : [[x, v[x].trim()]])),
      ),
    })
    for (const [k, v] of Object.entries(p.repos)) {
      if (v === null) delete repos[k]
      else {
        const ms = (Array.isArray(v) ? v : [v]).map(one)
        repos[k] = ms.length === 1 ? ms[0]! : ms
      }
    }
    out.repos = repos
  }
  if (p.agents !== undefined) out.agents = p.agents
  return out
}

// The hosts whose login an op's trackers go through ('': this one): the ticket's own tracker, the repo's mapped ones,
// else the one that maps the key's team or project (tickets.ts ownerOf). A create goes to its outer parent's.
export function loginsFor(c: Trackers, a: TrackerArgs, op: TrackerOp): string[] {
  // An older hostd still puts the workspace ticket on search, and query may be absent.
  const key = op === 'search' ? undefined : (a.key ?? (a.items && outerParent(a.items)))?.toUpperCase(),
    maps = mapsOf(a.origin ? c.repos?.[originKey(a.origin) ?? ''] : undefined),
    hits = key ? mapsForKey(maps, key) : [],
    hosts = (xs: Tracker[]) => xs.flatMap((x) => loginHost(c, x) ?? []),
    on = (ms: RepoMap[]) => hosts(ms.map((m) => m.tracker))
  if (a.tracker) return hosts([a.tracker])
  // Several hits: the op may ask any of them.
  if (hits.length) return on(hits)
  if (a.items && (!key || maps.length === 1)) return on(maps.filter((m) => c[m.tracker]).slice(0, 1))
  if (!key) return on(maps)
  // mapped: a key no map owns needs no login
  if (a.mapped) return []
  const other = mappedAnywhere(c.repos, key)
  return other ? hosts([other]) : on(mapsToAsk(maps, key))
}
