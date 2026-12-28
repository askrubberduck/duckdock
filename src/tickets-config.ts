// The trackers' config (trackers.json, client/prefs.ts): the human's patch over it, what leaves serve, what a host keeps
// of it, and which login an op goes through.
import { originKey, type SyncedTrackers, type TrackerArgs, type TrackerOp } from './protocol.ts'
import { parse, trackersPatch } from './settings-schema.ts'
import { repoOn } from './tickets-issues.ts'
import {
  ISSUE_SITE,
  ISSUE_TRACKERS,
  issueTracker,
  mapsForKey,
  mapsOf,
  outerParent,
  TRACKER_NAME,
  TRACKERS,
  type RepoMap,
  type Tracker,
  type Trackers,
  type TrackersView,
} from './tickets-shared.ts'

const siteView = (x: { site: string; host?: string }) => ({
  site: x.site,
  ...(x.host !== undefined && { host: x.host }),
})
export const trackersView = (c: Trackers): TrackersView => ({
  ...(c.linear && { linear: { set: true } }),
  ...(c.jira && { jira: { site: c.jira.site, email: c.jira.email, set: true } }),
  ...(c.github && { github: { ...siteView(c.github), set: true } }),
  ...(c.gitlab && { gitlab: { ...siteView(c.gitlab), set: true } }),
  repos: c.repos ?? {},
  agents: c.agents ?? 'relay',
})

export const configured = (c: Trackers | SyncedTrackers) => TRACKERS.filter((x) => c[x])
export const hasTracker = (c: Trackers | SyncedTrackers) => configured(c).length > 0
const loginAt = (x: { site: string; host?: string }, name: string) => {
  const v = siteView(x)
  if (v.host === name) return { ...v, host: '' }
  return v.host === '' ? { ...v, host: 'the hub' } : v // a hub's own login, as its member is told: not the member's
}
// The host whose login a tracker goes through ('': this one); undefined: its own key or token.
export const loginHost = (c: Trackers | SyncedTrackers, x: Tracker): string | undefined => {
  const t = c[x]
  return t && 'host' in t ? t.host : undefined
}
export const signsIn = (c: Trackers | SyncedTrackers, x: Tracker) => loginHost(c, x) !== undefined
// What a host keeps of the client's trackers (tracker.sync): no token. tokenOf's go apart, as secrets (TRACKER_SECRETS).
// name: the host's; one that signs in there has host '' (its own login), one that signs in elsewhere that host's name.
export const syncedOf = (c: Trackers, name: string): SyncedTrackers => ({
  ...(c.linear && { linear: {} }),
  ...(c.jira && { jira: { site: c.jira.site, email: c.jira.email } }),
  ...(c.github && { github: loginAt(c.github, name) }),
  ...(c.gitlab && { gitlab: loginAt(c.gitlab, name) }),
  ...(c.repos && Object.keys(c.repos).length && { repos: c.repos }),
})
export const tokenOf = (c: Trackers): Record<Tracker, string | undefined> => ({
  linear: c.linear?.apiKey,
  jira: c.jira?.token,
  github: c.github?.token,
  gitlab: c.gitlab?.token,
})
// The two back in one, on the host: a tracker without its token is left out.
export const withTokens = (t: SyncedTrackers, token: (x: Tracker) => string | undefined): Trackers => {
  const of = (x: Tracker) => (t[x] ? token(x) : undefined),
    [linear, jira, github, gitlab] = [of('linear'), of('jira'), of('github'), of('gitlab')]
  return {
    ...(linear && { linear: { apiKey: linear } }),
    ...(t.jira && jira && { jira: { ...t.jira, token: jira } }),
    ...(t.github
      && (t.github.host !== undefined ? { github: t.github } : github && { github: { ...t.github, token: github } })),
    ...(t.gitlab
      && (t.gitlab.host !== undefined ? { gitlab: t.gitlab } : gitlab && { gitlab: { ...t.gitlab, token: gitlab } })),
    ...(t.repos && { repos: t.repos }),
  }
}

// The trackers' credentials as redact() takes them: a tracker's refusal or a sync's warning never prints one.
export const trackerSecrets = (c: Trackers) => ({
  LINEAR: c.linear?.apiKey ?? '',
  JIRA: c.jira?.token ?? '',
  JIRA_BASIC: c.jira ? btoa(`${c.jira.email}:${c.jira.token}`) : '',
  GITHUB: c.github?.token ?? '',
  GITLAB: c.gitlab?.token ?? '',
})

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
function siteOf(
  name: string,
  was: { site: string; token?: string } | undefined,
  p: { site?: string; token?: string },
  site?: string,
) {
  const at = httpsSite(name, p.site ?? was?.site ?? site)
  // Who changes the site may not know the saved token: it never goes to another one.
  if (was && at !== was.site && !p.token) throw new Error(`a new ${name} site needs its API token: enter it again`)
  return { site: at, token: str(p.token ?? was?.token, `${name} API token`) }
}
// trackers.set's patch, as serve got it: parsed here, its door.
export function patchTrackers(c: Trackers, raw: unknown): Trackers {
  const p = parse(trackersPatch, raw, '')
  const out: Trackers = { ...c }
  if (p.linear === null) delete out.linear
  else if (p.linear) out.linear = { apiKey: p.linear.apiKey.trim() }
  if (p.jira === null) delete out.jira
  else if (p.jira) {
    const at = siteOf('Jira', c.jira, p.jira)
    out.jira = { ...at, email: str(p.jira.email ?? c.jira?.email, 'Jira email') }
  }
  for (const x of ISSUE_TRACKERS) {
    const v = p[x],
      name = TRACKER_NAME[x],
      site = ISSUE_SITE[x]
    if (v === null) delete out[x]
    else if (v) {
      const { host = v.token === undefined ? c[x]?.host : undefined, ...own } = v
      if (host !== undefined && v.token !== undefined) throw new Error(`${name}: a token or a host, not both`)
      out[x] =
        host === undefined
          ? siteOf(name, c[x], own, site)
          : {
              site: httpsSite(name, own.site ?? c[x]?.site ?? site),
              host: str(host, `${name} host`),
            }
    }
  }
  if (p.repos) {
    const repos = { ...c.repos }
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

// The hosts whose login an op's trackers go through ('': this one): the ticket's own tracker, the repo's mapped one or
// the key's; a listing without a mapping reads each that has the repo. A create has no key of its own: its outer
// parent's, and with neither it needs a login only where no other tracker could take it.
export function loginsFor(c: Trackers, a: TrackerArgs, op: TrackerOp): string[] {
  // An older hostd still puts the workspace ticket on search, and query may be absent.
  const key = op === 'search' ? undefined : (a.key ?? (a.items && outerParent(a.items)))?.toUpperCase(),
    byKey = key && issueTracker(key),
    maps = mapsOf(a.origin ? c.repos?.[originKey(a.origin) ?? ''] : undefined),
    hits = key ? mapsForKey(maps, key) : [],
    hosts = (xs: Tracker[]) => xs.flatMap((x) => loginHost(c, x) ?? []),
    first = () => (maps.find((m) => c[m.tracker]) ?? maps[0])!.tracker
  if (a.tracker) return hosts([a.tracker])
  // mapped: a repo with no map, or a key no map owns, needs no login. A create still names its maps.
  if (a.mapped && !maps.length) return []
  if (hits.length === 1) return hosts([hits[0]!.tracker])
  // Several hits: the op may ask any of them. A key no map owns does not take every map's login.
  if (hits.length > 1) return hosts(hits.map((m) => m.tracker))
  if (!key && a.items) {
    if (maps.length) return hosts([first()])
    if (configured(c).length > 1) return []
  }
  // A listing of a mapped repo reads those maps, not every tracker on the origin's site.
  if (!key && maps.length) return hosts(maps.map((m) => m.tracker))
  if (key && maps.length > 1) {
    if (a.mapped) return []
    if (a.items) return hosts([byKey && maps.some((m) => m.tracker === byKey) ? byKey : first()])
    return byKey && c[byKey] ? hosts([byKey]) : []
  }
  if (a.mapped && key && !a.items && !hits.length) return []
  if (maps.length === 1) return hosts([maps[0]!.tracker])
  if (key) return byKey && c[byKey] ? hosts([byKey]) : []
  return hosts(ISSUE_TRACKERS.filter((x) => c[x] && repoOn(c[x].site, a.origin)))
}
