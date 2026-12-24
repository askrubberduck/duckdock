import type { z } from 'zod'

import { ttlCache } from './cache.ts'
import { trackerError, type TrackerError } from './external-tracker-schema.ts'
// Linear and Jira Cloud tickets, GitHub and GitLab issues, for the client (serve, TUI), and for hostd serving agents with trackers a client synced
// to it (agents "sync"; otherwise hosts never see a tracker token). Config is the client's trackers.json
// (client/prefs.ts). No UI imports: hostd uses it too.
import { redact } from './hostd/redact.ts'
import { KEY, OP_ARGS, ticketDrafts, type TicketAct } from './params-schema.ts'
import {
  ISSUE_METHODS,
  originKey,
  type Params,
  type Result,
  type TicketDraft,
  type TrackerArgs,
  type TrackerOp,
  type TrackerReply,
} from './protocol.ts'
import { parse, trackersPatch } from './settings-schema.ts'
import { githubTracker } from './tickets-github.ts'
import { gitlabTracker } from './tickets-gitlab.ts'
import { apiPath, repoOn } from './tickets-issues.ts'
import { jiraTracker } from './tickets-jira.ts'
import { linearTracker } from './tickets-linear.ts'
import {
  ISSUE_PREFIX,
  ISSUE_SITE,
  ISSUE_TRACKERS,
  type IssueTracker,
  issueTracker,
  loginHost,
  prefixOfMap,
  TRACKER_NAME,
  TRACKERS,
  type Created,
  type RepoMap,
  type Status,
  type Ticket,
  type TicketList,
  type Tracker,
  type Trackers,
  type TicketView,
} from './tickets-shared.ts'
export * from './tickets-shared.ts'
export { adfOf, adfToMd, jiraTicket } from './tickets-jira.ts'
export { linearTicket } from './tickets-linear.ts'

export const COMMENT_MAX = 30_000 // a tracker comment's characters (runOp)

// An issue's blocks and related relations. out: it blocks the other (related: either way); id: the relation's, to delete.
export type Kind = 'blocks' | 'related'
export type Rel = { id: string; kind: Kind; out: boolean; ticket: Ticket }
const grouped = (rs: Rel[]) => {
  const of = (f: (r: Rel) => boolean) => rs.filter(f).map((r) => r.ticket)
  const blockedBy = of((r) => r.kind === 'blocks' && !r.out),
    blocks = of((r) => r.kind === 'blocks' && r.out),
    related = of((r) => r.kind === 'related')
  return {
    ...(blockedBy.length && { blockedBy }),
    ...(blocks.length && { blocks }),
    ...(related.length && { related }),
  }
}

// One tracker's request: req's, its tracker and config bound. read: it changes nothing, whatever its method (a GET does not).
export type Req = <S extends z.ZodType>(
  url: string,
  schema: S,
  init?: RequestInit,
  read?: boolean,
) => Promise<z.output<S>>
// One tracker's side of each op, on one config (tickets-linear.ts, tickets-jira.ts); createTickets does the rest.
// tenant: comment ids' prefix, "linear" or the Jira site. statuses: where key can go, issue the id setStatus takes.
// want: the status type move('started' | 'done') picks; lacks: the refusal when there is none. relations: key's, id
// the one relate takes for it; issueId: another key's. create: the items in order onto ids and created, before the
// relations. found: the tracker has key. user: who the credentials are. auth: the Authorization header (s: c's secrets,
// as req redacts them). limited: a rate limit the port says in its own way than a 429, the seconds to wait. absent: a refusal (its status, e: its error fields) is the tracker's own not-found.
export interface TrackerPort {
  readonly name: Tracker
  readonly tenant: string
  auth(c: Trackers, s: ReturnType<typeof trackerSecrets>): string
  absent(status: number, e: TrackerError): boolean
  limited?(status: number, h: Headers): string | undefined
  list(m?: RepoMap): Promise<Ticket[]>
  view(key: string): Promise<Omit<TicketView, 'blockedBy' | 'blocks' | 'related' | 'fetchedAt'> & { rels: Rel[] }>
  editComment(key: string, raw: string, text: string): Promise<unknown>
  addComment(key: string, text: string): Promise<unknown>
  statuses(key: string): Promise<{ issue: string; list: (Status & { type?: string })[] }>
  want: Record<'started' | 'done', string>
  lacks(key: string, to: 'started' | 'done'): string
  setStatus(key: string, issue: string, id: string): Promise<void>
  release(key: string, version: string): Promise<void>
  edit(key: string, e: { title?: string; body?: string }): Promise<void>
  relations(key: string): Promise<{ id: string; rels: Rel[] }>
  issueId(key: string): Promise<string>
  relate(kind: Kind, from: string, to: string): Promise<void>
  unrelate(id: string): Promise<void>
  create(
    items: TicketDraft[],
    m: RepoMap | undefined,
    ext: string | undefined,
    ids: Map<string, string>,
    created: Created[],
  ): Promise<void>
  found(key: string): Promise<boolean>
  user(): Promise<string>
}

// origin: the repo the op is on (Project.origin), which an issue tracker's keys need.
const PORTS: Record<Tracker, (c: Trackers, r: Req, origin: string | undefined) => TrackerPort> = {
  linear: (_, r) => linearTracker(r),
  jira: jiraTracker,
  github: githubTracker,
  gitlab: gitlabTracker,
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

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
  for (const [x, site] of [
    ['github', ISSUE_SITE.github],
    ['gitlab', ISSUE_SITE.gitlab],
  ] as const) {
    const v = p[x]
    if (v === null) delete out[x]
    else if (v) {
      const { host = v.token === undefined ? c[x]?.host : undefined, ...own } = v
      if (host !== undefined && v.token !== undefined)
        throw new Error(`${TRACKER_NAME[x]}: a token or a host, not both`)
      out[x] =
        host === undefined
          ? siteOf(TRACKER_NAME[x], c[x], own, site)
          : {
              site: httpsSite(TRACKER_NAME[x], own.site ?? c[x]?.site ?? site),
              host: str(host, `${TRACKER_NAME[x]} host`),
            }
    }
  }
  if (p.repos) {
    const repos = { ...c.repos }
    // Keys are originKeys as the caller computed them, used as is: originKey is not idempotent (foo.git.git keys to
    // foo.git, whose own key is foo), so keying a key again can name another repository.
    for (const [k, v] of Object.entries(p.repos)) {
      if (v === null) delete repos[k]
      else
        repos[k] = {
          tracker: v.tracker,
          ...(v.scope && { scope: v.scope }),
          ...Object.fromEntries(
            (['team', 'project', 'jql'] as const).flatMap((x) => (v[x] === undefined ? [] : [[x, v[x].trim()]])),
          ),
        }
    }
    out.repos = repos
  }
  if (p.agents !== undefined) out.agents = p.agents
  return out
}

// Requests to a tracker at once, and what a request may wait in all before it goes: its turn and the pauses of a 429.
// Jira refuses a burst (25 reads a second on its free plan), and the factory's poll reads each ticket that waits. Past
// readMs or writeMs it fails unsent: whoever asked gives up at 30 s (trackerLimits.askMs), and a write must not run then.
// mutable for tests
export const trackerPace = { atOnce: 4, readMs: 20_000, writeMs: 8000, retries: 2, unsaidMs: 2000 }
// The tracker's no to this one request (refused: its port's, unsent): the next may pass. Not a bad login, a rate limit or an outage.
const refusal = (e: unknown) => {
  const x = e as { absent?: boolean; refused?: boolean; limited?: boolean; status?: number }
  return !!x.absent || !!x.refused || (!x.limited && !!x.status && x.status < 500 && x.status !== 401)
}
const limited = (ms: number) => new Error(`429 rate-limited: again in ${Math.ceil(ms / 1000)} s`)
function pace() {
  let busy = 0,
    until = 0 // no request before it: the tracker's own word (Retry-After)
  const line: { go: () => void; read: boolean }[] = []
  // A place for a request till by; a write goes before the reads.
  const enter = (read: boolean, by: number) =>
    new Promise<void>((go, no) => {
      const x = { go: () => (clearTimeout(late), go()), read },
        late = setTimeout(
          () => {
            line.splice(line.indexOf(x), 1)
            no(new Error('too many requests wait: try again'))
          },
          Math.max(0, by - Date.now()),
        ),
        at = read ? -1 : line.findIndex((y) => y.read)
      line.splice(at < 0 ? line.length : at, 0, x)
    })
  return {
    async run<V>(read: boolean, by: number, f: () => Promise<V>): Promise<V> {
      if (busy >= trackerPace.atOnce) await enter(read, by)
      else busy++
      try {
        return await f()
      } finally {
        const next = line.shift()
        if (next) next.go()
        else busy--
      }
    },
    // Waits the pause out; one that ends past by: said at once.
    async clear(by: number) {
      for (let now = Date.now(); now < until; now = Date.now()) {
        if (until > by) throw limited(until - now)
        await Bun.sleep(until - now)
      }
    },
    refused(after: string | null) {
      const s = after === null || !after.trim() ? NaN : Number(after)
      until = Math.max(until, Date.now() + (s >= 0 ? s * 1000 : trackerPace.unsaidMs))
    },
  }
}

// read: the saved config, read on every call (Settings edits it; hostd's trackers.ts keeps one client while it holds).
// Listings and views are cached 60 s (refresh skips that), one request per key at a time. f: the global fetch as it is
// at each call, not at creation (a test stubs it for its file while one hostd serves several).
// login: a request through a host's gh or glab login (issues.api), for a tracker that signs in there.
export function createTickets(
  read: () => Trackers,
  f: Fetch = (url, init) => fetch(url, init),
  login?: (host: string, p: Params<'issues.api'>) => Promise<Result<'issues.api'>>,
) {
  // Listings by origin apart from views: ownerOf reads the listings, so no view ever evicts one.
  const lists = ttlCache<Promise<TicketList>>(60_000, 1000),
    views = ttlCache<Promise<TicketView>>(60_000, 500)
  const clear = () => (lists.clear(), views.clear())
  const paces = Object.fromEntries(TRACKERS.map((x) => [x, pace()])) as Record<Tracker, ReturnType<typeof pace>>

  const through = async (host: string, tracker: IssueTracker, site: string, url: string, init: RequestInit) => {
    if (!login) throw new Error(`no way to its login on ${host || 'this host'} from here`)
    const r = await login(host, {
      tracker,
      site,
      method: issueMethod(init.method),
      path: apiPath(url),
      ...(typeof init.body === 'string' && { body: init.body }),
    })
    return new Response(r.status === 204 ? null : r.body, { status: r.status, headers: r.headers })
  }

  // Every failure goes through here: the token never reaches a message. absent: the port's own not-found.
  // A response not of schema's shape fails as one: "<tracker>: response.<path> must be <what>".
  async function req<S extends z.ZodType>(
    c: Trackers,
    p: TrackerPort,
    url: string,
    schema: S,
    init: RequestInit = {},
    read = (init.method ?? 'GET') === 'GET',
  ): Promise<z.output<S>> {
    const secrets = trackerSecrets(c),
      own = paces[p.name],
      by = Date.now() + (read ? trackerPace.readMs : trackerPace.writeMs)
    let held = false // the last answer was a rate limit
    // A read that a 429 refused goes again after the pause; a write's refusal is its caller's.
    const send = async (left: number): Promise<Response> => {
      await own.clear(by)
      const x = ISSUE_TRACKERS.find((y) => y === p.name),
        at = x && c[x]
      const r = await (x && at?.host !== undefined
        ? through(at.host, x, at.site, url, init)
        : f(url, {
            ...init,
            headers: {
              Authorization: p.auth(c, secrets),
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            signal: AbortSignal.timeout(20_000),
          }))
      const after = p.limited?.(r.status, r.headers) ?? (r.status === 429 ? r.headers.get('retry-after') : undefined)
      held = after !== undefined
      if (after === undefined) return r
      own.refused(after)
      return left && read ? send(left - 1) : r
    }
    try {
      const r = await own.run(read, by, () => send(trackerPace.retries))
      const j: unknown = await r.json().catch(() => ({}))
      const e = trackerError.safeParse(j).data ?? {} // an answer not of this shape carries no error text
      const why =
        (Array.isArray(e.errors) ? e.errors[0]?.message : undefined)
        ?? e.errorMessages?.[0]
        ?? (Array.isArray(e.errors) ? undefined : Object.values(e.errors ?? {})[0])
        ?? (r.ok || e.message === undefined || !ISSUE_PREFIX[p.name]
          ? undefined
          : typeof e.message === 'string'
            ? e.message
            : JSON.stringify(e.message))
      if (!r.ok || why)
        throw Object.assign(new Error(`${r.status}${why ? ` ${why}` : ` ${r.statusText}`}`), {
          absent: p.absent(r.status, e),
          status: r.status,
        })
      return parse(schema, j, 'response')
    } catch (e) {
      throw Object.assign(new Error(redact(`${p.name}: ${(e as Error)?.message ?? e}`, secrets)), {
        absent: !!(e as { absent?: boolean } | null)?.absent,
        status: (e as { status?: number } | null)?.status,
        limited: held,
      })
    }
  }

  const port = (c: Trackers, x: Tracker, origin: string | undefined): TrackerPort => {
    const p = PORTS[x](c, (url, schema, init, read) => req(c, p, url, schema, init, read), origin)
    return p
  }

  // Writes. Ids are "<tenant> <raw id>", so an id from another Jira site is never edited there; it, or one someone
  // deleted, is created anew. id: edit that comment instead.
  async function comment(p: TrackerPort, key: string, text: string, id?: string): Promise<{ id: string }> {
    const tenant = p.tenant,
      own = (raw: unknown) => ({ id: `${tenant} ${raw}` })
    const raw = id?.startsWith(`${tenant} `) ? id.slice(tenant.length + 1) : undefined
    if (raw) {
      try {
        return own(await p.editComment(key, raw, text))
      } catch (e) {
        if (!(e as { absent?: boolean }).absent) throw e
      }
    }
    return own(await p.addComment(key, text))
  }
  // to: the first started or done status (the factory line's), or one of statuses' by its id.
  async function move(
    p: TrackerPort,
    key: string,
    to: 'started' | 'done' | { id: string },
  ): Promise<{ state: string }> {
    const { issue, list } = await p.statuses(key)
    const st = typeof to === 'object' ? list.find((x) => x.id === to.id) : list.find((x) => x.type === p.want[to])
    if (!st) throw new Error(typeof to === 'object' ? `${p.name}: ${key} can't move to that status` : p.lacks(key, to))
    await p.setStatus(key, issue, st.id)
    return { state: st.name }
  }

  // key's relations as they are first: one already there is skipped, so running it again is harmless.
  async function link(p: TrackerPort, key: string, a: { blockedBy: string[]; relates: string[]; unlink: string[] }) {
    const { id, rels } = await p.relations(key)
    const has = (kind: Kind, k: string) =>
      rels.some((r) => r.kind === kind && r.ticket.key === k && (kind === 'related' || !r.out))
    for (const k of a.blockedBy) if (!has('blocks', k)) await p.relate('blocks', await p.issueId(k), id)
    for (const k of a.relates) if (!has('related', k)) await p.relate('related', id, await p.issueId(k))
    for (const r of rels) if (a.unlink.includes(r.ticket.key)) await p.unrelate(r.id)
  }

  // Creates items in order (parents first), each parent an earlier item's ref or an existing key. Then the relations,
  // a pair once (relates named from both sides too). A relation the tracker refuses is named in error and the rest go on;
  // any other failure stops there. What was created is returned: no rollback, deleting in a tracker is worse than leaving.
  async function create(
    p: TrackerPort,
    items: TicketDraft[],
    m?: RepoMap,
  ): Promise<{ created: Created[]; error?: string }> {
    const created: Created[] = [],
      ids = new Map<string, string>(), // ref -> Linear id or Jira key
      unmade = new Map<string, string[]>() // a refusal's text -> the relations it refused
    const error = (last?: string) =>
      [...[...unmade].map(([text, xs]) => `${text} (not linked: ${xs.join(', ')})`), ...(last ? [last] : [])].join('; ')
    const ext = items.map((x) => x.parent).find((x) => x && !items.some((y) => y.ref === x))
    try {
      await p.create(items, m, ext, ids, created)
      const done = new Set<string>(),
        idOf = async (n: string) => ids.get(n) ?? p.issueId(n),
        keyOf = (n: string) => created.find((x) => x.ref === n)?.key ?? n
      for (const x of items)
        for (const [kind, ns] of [
          ['blocks', x.blockedBy],
          ['related', x.relates],
        ] as const)
          for (const n of ns ?? []) {
            const [from, to] = kind === 'blocks' ? [n, x.ref] : [x.ref, n],
              pair = `${kind} ${kind === 'blocks' ? [from, to] : [from, to].sort()}`
            if (done.has(pair)) continue
            done.add(pair)
            try {
              await p.relate(kind, await idOf(from), await idOf(to))
            } catch (e) {
              if (!refusal(e)) throw e
              const text = (e as Error).message
              unmade.set(text, [
                ...(unmade.get(text) ?? []),
                `${keyOf(from)} ${kind === 'blocks' ? 'blocks' : 'relates to'} ${keyOf(to)}`,
              ])
            }
          }
    } catch (e) {
      if (!created.length) throw e
      return { created, error: error(String((e as Error)?.message ?? e)) }
    }
    return { created, ...(unmade.size && { error: error() }) }
  }

  async function view(p: TrackerPort, key: string): Promise<TicketView> {
    const { rels, ...v } = await p.view(key)
    return { ...v, ...grouped(rels), fetchedAt: Date.now() }
  }

  const set = (c: Trackers) => TRACKERS.filter((x) => c[x])
  const on = (c: Trackers, x: Tracker, origin?: string) => {
    const t = c[x]
    return !!t && 'site' in t && !!repoOn(t.site, origin)
  }
  const repo = (c: Trackers, origin?: string) => (origin && c.repos?.[originKey(origin) ?? '']) || undefined
  // The factory line's ops (mapped): the repo's mapped tracker only, and a key of its team or project (a mapping without
  // either can't tell a hand-made key). false: unmapped or a hand-made key, nothing to send.
  const mappedFor = (c: Trackers, key: string, origin?: string) => {
    const m = repo(c, origin),
      own = m && prefixOfMap(m) // the mapped repo's key prefix; a key of another is hand-made
    if (!m || (own && !key.startsWith(`${own}-`))) return false
    if (!c[m.tracker]) throw new Error(`${m.tracker} is mapped for this repo but not set up`)
    return true
  }

  // The factory line's ops (mapped) on a key the tracker has no issue for: null, nothing to do (a mapping without team
  // or project can't tell a hand-made key).
  const absentNull = (mapped?: boolean) => (e: Error & { absent?: boolean }) =>
    mapped && e.absent ? null : Promise.reject(e)
  async function ownerOf(c: Trackers, key: string, origin: string | undefined): Promise<Tracker | undefined> {
    const listed: (TicketList | null)[] = await Promise.all(
      [...lists.keys()].map((k) => lists.peek(k)!.catch(() => null)),
    )
    const at = origin && originKey(origin)
    return (
      repo(c, origin)?.tracker
      ?? listed.flatMap((l) => l?.tickets ?? []).find((x) => x.key === key && (!x.repo || x.repo === at))?.tracker
      ?? set(c).find((x) => x === issueTracker(key))
    )
  }
  async function each<T>(c: Trackers, owner: Tracker | undefined, run: (x: Tracker) => Promise<T>): Promise<T> {
    if (owner && !c[owner]) throw new Error(`${owner} is not set up`)
    const order = owner ? [owner] : set(c).filter((x) => !ISSUE_PREFIX[x]) // an issue tracker's key names it (ownerOf)
    if (!order.length) throw new Error('no tracker is set up')
    let err: unknown
    for (const x of order) {
      try {
        return await run(x)
      } catch (e) {
        err = e
      }
    }
    throw err
  }

  return {
    // origin: Project.origin; its repos entry picks the tracker and filter, else every configured tracker's open
    // tickets assigned to me (an issue tracker's: the repo's, mine and unassigned). q filters the listing by key or title.
    async list(origin?: string, q = '', refresh?: boolean): Promise<TicketList> {
      const c = read(),
        m = repo(c, origin)
      // an issue tracker lists the repo of a project on its site
      const here = set(c).filter((x) => !ISSUE_PREFIX[x] || on(c, x, origin)),
        which = m ? set(c).filter((x) => x === m.tracker) : here
      if (m && !which.length)
        return { tickets: [], error: `${m.tracker} is mapped for this repo but not set up`, fetchedAt: Date.now() }
      if (!which.length) return { tickets: [], ...(!set(c).length && { unset: true }), fetchedAt: Date.now() }
      const r: TicketList = await lists.once(
        m || which.some((x) => ISSUE_PREFIX[x]) ? `${originKey(origin!)}` : '*',
        refresh,
        async () => {
          const got = await Promise.allSettled(
            which.map((x) =>
              port(c, x, origin).list(m ?? (ISSUE_PREFIX[x] ? { tracker: x, scope: 'free' } : undefined)),
            ),
          )
          const errs = got.flatMap((g) => (g.status === 'rejected' ? [String(g.reason?.message ?? g.reason)] : []))
          const tickets = got
            .flatMap((g) => (g.status === 'fulfilled' ? g.value : []))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          return { tickets, ...(errs.length && { error: errs.join('; ') }), fetchedAt: Date.now() }
        },
      )
      const ql = q.trim().toLowerCase()
      return ql ? { ...r, tickets: r.tickets.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(ql)) } : r
    },
    // A key both trackers could own goes to the repo's tracker, else the one that listed it, else Linear then Jira.
    // Cached by the tracker it resolves to and the origin: the same key can be another ticket in the other tracker.
    async view(key: string, origin?: string, refresh?: boolean, tracker?: Tracker): Promise<TicketView> {
      const c = read(),
        owner = tracker ?? (await ownerOf(c, key, origin))
      return views.once(`${owner ?? '*'}:${(origin && originKey(origin)) ?? ''}:${key}`, refresh, () =>
        each(c, owner, (x) => view(port(c, x, origin), key)),
      )
    },
    // mapped (the factory line's): as move's; else null, nothing sent. id: the comment to edit.
    async comment(
      key: string,
      text: string,
      origin?: string,
      mapped?: boolean,
      id?: string,
      tracker?: Tracker,
    ): Promise<{ id: string } | null> {
      const c = read()
      if (mapped && !mappedFor(c, key, origin)) return null
      const r = await each(c, tracker ?? (await ownerOf(c, key, origin)), (x) =>
        comment(port(c, x, origin), key, text, id),
      ).catch(absentNull(mapped))
      views.clear((k) => k.endsWith(`:${key}`))
      return r
    },
    // was: the ticket as the edit's question showed it, read again first: its title or description changed since, the
    // edit refuses and writes nothing. ponytail: a write landing between that read and the edit's is not caught
    // (neither tracker takes a condition on an update); the window is one request long.
    async edit(
      key: string,
      e: { title?: string; body?: string },
      origin?: string,
      was?: { title: string; body: string },
      tracker?: Tracker,
    ): Promise<{}> {
      const c = read(),
        owner = tracker ?? (await ownerOf(c, key, origin))
      const now = was && (await each(c, owner, async (x) => ({ x, v: await view(port(c, x, origin), key) })))
      if (now && (now.v.ticket.title !== was!.title || now.v.body !== was!.body))
        throw new Error(
          `${key} changed in the tracker since the question was asked: nothing was written; read it again`,
        )
      try {
        await each(c, now ? now.x : owner, (x) => port(c, x, origin).edit(key, e))
      } finally {
        clear() // listings show titles too
      }
      return {}
    },
    // Every view goes: the other side of a relation changed too.
    async link(
      key: string,
      a: { blockedBy: string[]; relates: string[]; unlink: string[] },
      origin?: string,
      tracker?: Tracker,
    ): Promise<{}> {
      const c = read()
      await each(c, tracker ?? (await ownerOf(c, key, origin)), (x) => link(port(c, x, origin), key, a))
      views.clear()
      return {}
    },
    // mapped (the factory line's move): only the repo's tracker, and a key of its team or project; else null, nothing
    // sent. A mapping without either can't tell a hand-made key: the tracker's "not found" is null too (absentNull).
    async move(
      key: string,
      to: 'started' | 'done',
      origin?: string,
      mapped?: boolean,
      tracker?: Tracker,
    ): Promise<{ state: string } | null> {
      const c = read()
      if (mapped && !mappedFor(c, key, origin)) return null
      const r = await each(c, tracker ?? (await ownerOf(c, key, origin)), (x) =>
        move(port(c, x, origin), key, to),
      ).catch(absentNull(mapped))
      clear() // its listings changed too
      return r
    },
    // The app's and the TUI's: where key can move, and moving it there.
    async statuses(key: string, origin?: string, tracker?: Tracker): Promise<Status[]> {
      const c = read()
      return (
        await each(c, tracker ?? (await ownerOf(c, key, origin)), (x) => port(c, x, origin).statuses(key))
      ).list.map(({ id, name, category }) => ({ id, name, category }))
    },
    async moveTo(key: string, status: string, origin?: string, tracker?: Tracker): Promise<{ state: string }> {
      const c = read()
      const r = await each(c, tracker ?? (await ownerOf(c, key, origin)), (x) =>
        move(port(c, x, origin), key, { id: status }),
      )
      clear()
      return r
    },
    // The factory line's only (mapped, as move's).
    async release(key: string, version: string, origin?: string): Promise<{ version: string } | null> {
      const c = read()
      if (!mappedFor(c, key, origin)) return null
      const r = await each(
        c,
        await ownerOf(c, key, origin),
        async (x) => (await port(c, x, origin).release(key, version), { version }),
      ).catch(absentNull(true))
      views.clear((k) => k.endsWith(`:${key}`))
      return r
    },
    // To the repo's tracker, else the only one set up, else the one that owns the existing parent: listed, else the
    // first that has it, Linear then Jira (hostd keeps one client while its synced trackers hold: listings cached there too).
    // Only "not there" moves on to the next tracker: any other failure stops, so an outage never picks the other one.
    // mapped (the factory line's): only the repo's mapped tracker; unmapped, nothing is created.
    async create(
      items: TicketDraft[],
      origin?: string,
      mapped?: boolean,
    ): Promise<{ created: Created[]; error?: string }> {
      const c = read(),
        m = repo(c, origin),
        ext = items.map((x) => x.parent).find((x) => x && !items.some((y) => y.ref === x))
      const absent = (e: Error & { absent?: boolean }) => (e.absent ? false : Promise.reject(e))
      const found = (x: Tracker, k: string) => port(c, x, origin).found(k).catch(absent)
      const has = async (k: string) => {
        for (const x of set(c)) if (await found(x, k)) return x
      }
      if (mapped && !m) return { created: [] }
      const tracker =
        m?.tracker
        ?? (set(c).length === 1 ? set(c)[0] : ext ? ((await ownerOf(c, ext, origin)) ?? (await has(ext))) : undefined)
      if (!tracker)
        throw new Error(
          set(c).length ? 'which tracker? map this repo to one in Settings › Trackers' : 'no tracker is set up',
        )
      if (!c[tracker]) throw new Error(`${tracker} is mapped for this repo but not set up`)
      try {
        return await create(port(c, tracker, origin), items, m)
      } finally {
        clear()
      }
    },
    // Settings' Test: who the saved credentials are.
    async test(tracker: Tracker): Promise<{ user: string }> {
      const c = read()
      if (!c[tracker]) throw new Error(`${tracker} is not set up`)
      return { user: await port(c, tracker, undefined).user() }
    },
    clear, // the config changed
    mapped: (key: string, origin?: string) => mappedFor(read(), key, origin), // the factory line's ops: key is the repo's mapped tracker's
    mappedRepo: (origin?: string) => !!repo(read(), origin), // the repo has a tracker mapped
  }
}
export type Tickets = ReturnType<typeof createTickets>
const issueMethod = (m = 'GET') => {
  const x = ISSUE_METHODS.find((y) => y === m)
  if (!x) throw new Error(`no ${m} request on an issue`)
  return x
}

// The hosts whose login an op's trackers go through ('': this one): the ticket's own tracker, the repo's mapped one or
// the key's; a listing without a mapping reads each that has the repo. A create has no key of its own: its outer
// parent's, and with neither it needs a login only where no other tracker could take it.
export function loginsFor(c: Trackers, a: TrackerArgs): string[] {
  const outer = a.items?.map((x) => x.parent).find((x) => x && !a.items!.some((y) => y.ref === x)),
    key = (a.key ?? outer)?.toUpperCase(),
    byKey = key && issueTracker(key),
    one =
      a.tracker
      ?? (a.origin && c.repos?.[originKey(a.origin) ?? '']?.tracker)
      ?? (byKey && c[byKey] ? byKey : undefined)
  if (!one && !key && a.items && TRACKERS.filter((x) => c[x]).length > 1) return []
  const xs = one ? [one] : key ? [] : ISSUE_TRACKERS.filter((x) => c[x] && repoOn(c[x].site, a.origin))
  return xs.flatMap((x) => loginHost(c, x) ?? [])
}

// edit's and link's args past their parse, as runOp and hostd's factory writes (factory-writes.ts) both take them.
export function editOf(a: z.output<typeof OP_ARGS.edit>) {
  if (a.title === undefined && a.body === undefined) throw new Error('give title, body or both')
  return { ...(a.title !== undefined && { title: a.title.trim() }), ...(a.body !== undefined && { body: a.body }) }
}
export function linkOf(a: z.output<typeof OP_ARGS.link>) {
  const k = a.key.toUpperCase(),
    up = (v?: string[]) => (v ?? []).map((x) => x.toUpperCase()),
    l = { blockedBy: up(a.blockedBy), relates: up(a.relates), unlink: up(a.unlink) }
  if (!l.blockedBy.length && !l.relates.length && !l.unlink.length) throw new Error('give blockedBy, relates or unlink')
  if ([...l.blockedBy, ...l.relates].includes(k)) throw new Error(`${k} can't relate to itself`)
  return l
}

// One tracker op for an agent (hostd's synced trackers, or a client answering tracker.ask). args come from hostd,
// which filled key and origin; parsed again here, by the op's own schema (OP_ARGS).
export async function runOp(t: Tickets, op: TrackerOp, raw: TrackerArgs): Promise<TrackerReply> {
  switch (op) {
    case 'get': {
      const a = parse(OP_ARGS.get, raw, ''),
        key = a.key.toUpperCase()
      return a.mapped && !t.mapped(key, a.origin) ? null : t.view(key, a.origin, true, a.tracker) // mapped: as move's
    }
    case 'search': {
      // mapped (the factory line's intake): the repo's mapped tracker's tickets only, none unmapped
      const a = parse(OP_ARGS.search, raw, '')
      if (a.mapped && !t.mappedRepo(a.origin)) return null
      const l = await t.list(a.origin, a.query ?? '', true)
      return a.mapped ? { ...l, tickets: l.tickets.filter((x) => t.mapped(x.key, a.origin)) } : l
    }
    case 'comment': {
      const a = parse(OP_ARGS.comment, raw, '')
      return t.comment(a.key.toUpperCase(), a.text, a.origin, a.mapped === true, a.comment, a.tracker)
    }
    case 'move': {
      const a = parse(OP_ARGS.move, raw, '')
      return t.move(a.key.toUpperCase(), a.state, a.origin, a.mapped === true, a.tracker)
    }
    case 'create': {
      const a = parse(OP_ARGS.create, raw, '')
      return t.create(drafts(raw.items), a.origin, a.mapped === true)
    }
    case 'release': {
      const a = parse(OP_ARGS.release, raw, '')
      if (!a.mapped) throw new Error("release is the factory line's own")
      return t.release(a.key.toUpperCase(), a.version, a.origin)
    }
    case 'edit': {
      const a = parse(OP_ARGS.edit, raw, '')
      return t.edit(
        a.key.toUpperCase(),
        editOf(a),
        a.origin,
        a.was && { title: a.was.title, body: a.was.body },
        a.tracker,
      )
    }
    case 'link': {
      const a = parse(OP_ARGS.link, raw, '')
      return t.link(a.key.toUpperCase(), linkOf(a), a.origin, a.tracker)
    }
  }
  throw new Error(`unknown tracker op ${op}`)
}

// The app's ticket acts (serve; serve --remote, a paired device's too), parsed where serve reads them (ticketActs in
// serve-schema.ts's toServe): where a ticket can move, a comment on it, a move to one of those, a new ticket (title,
// body, an existing parent), the owner's edit of its title and description and of its links (client/ticket-edit.ts, as
// an agent's ticket_edit and ticket_link without the question). No other tracker write.
export type { TicketAct }
export async function ticketAct(t: Tickets, a: TicketAct): Promise<unknown> {
  switch (a.op) {
    case 'ticket.statuses':
      return t.statuses(a.key.toUpperCase(), a.origin, a.tracker)
    case 'ticket.comment':
      return t.comment(a.key.toUpperCase(), a.text, a.origin, false, undefined, a.tracker)
    case 'ticket.move':
      return t.moveTo(a.key.toUpperCase(), a.status, a.origin, a.tracker)
    case 'ticket.create': {
      const [item] = drafts([
        { ref: 'new', title: a.title, body: a.body ?? '', ...(a.parent !== undefined && { parent: a.parent }) },
      ])
      const r = await t.create([item!], a.origin)
      if (!r.created[0]) throw new Error(r.error ?? 'the ticket was not created')
      return r.created[0]
    }
    case 'ticket.edit':
      return runOp(t, 'edit', {
        tracker: a.tracker,
        key: a.key,
        origin: a.origin,
        title: a.title,
        body: a.body,
        was: a.was,
      })
    case 'ticket.link':
      return runOp(t, 'link', {
        tracker: a.tracker,
        key: a.key,
        origin: a.origin,
        blockedBy: a.blockedBy,
        relates: a.relates,
        unlink: a.unlink,
      })
  }
}

// create's items, parsed (ticketDrafts), refs and keys in any case: refs unique, a parent an earlier ref or a ticket
// key no item names as its ref; blockedBy and relates any other item's ref or such a key.
export function drafts(v: unknown): TicketDraft[] {
  const items = parse(ticketDrafts, v, 'items')
  const refs = new Map<string, string>(),
    all = new Map(items.map((x) => [x.ref.toUpperCase(), x.ref])) // upper case -> the ref
  return items.map((x, i) => {
    const at = `items[${i}]`
    if (refs.has(x.ref.toUpperCase())) throw new Error(`${at}.ref must be a unique non-empty string`)
    const up = x.parent?.toUpperCase(),
      own = up && refs.get(up)
    if (up !== undefined && !own && (all.has(up) || !KEY.test(up)))
      throw new Error(`${at}.parent must be an earlier item's ref or a ticket key`)
    const rel = (f: 'blockedBy' | 'relates') => {
      const ns = x[f]
      if (ns === undefined) return {}
      return {
        [f]: ns.map((n) => {
          const up = n.toUpperCase(),
            to = all.get(up) ?? (KEY.test(up) ? up : undefined)
          if (!to || up === x.ref.toUpperCase())
            throw new Error(`${at}.${f} must name other items' refs or ticket keys`)
          return to
        }),
      }
    }
    refs.set(x.ref.toUpperCase(), x.ref)
    return {
      ref: x.ref,
      title: x.title.trim(),
      body: x.body,
      ...(x.epic === true && { epic: true }),
      ...(up !== undefined && { parent: own || up }),
      ...rel('blockedBy'),
      ...rel('relates'),
    }
  })
}
