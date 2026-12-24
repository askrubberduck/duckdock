import { ttlCache } from './cache.ts'
// Linear and Jira Cloud tickets, GitHub and GitLab issues, for the client (serve, TUI), and for hostd serving agents with trackers a client synced
// to it (agents "sync"; otherwise hosts never see a tracker token). Config is the client's trackers.json
// (client/prefs.ts, tickets-config.ts). No UI imports: hostd uses it too.
import { originKey, type TicketDraft } from './protocol.ts'
import { configured } from './tickets-config.ts'
import { githubTracker } from './tickets-github.ts'
import { gitlabTracker } from './tickets-gitlab.ts'
import { repoOn } from './tickets-issues.ts'
import { jiraTracker } from './tickets-jira.ts'
import { linearTracker } from './tickets-linear.ts'
import {
  refusal,
  trackerRequests,
  type Fetch,
  type Kind,
  type Login,
  type Rel,
  type Req,
  type TrackerPort,
} from './tickets-port.ts'
import {
  isIssueTracker,
  issueTracker,
  outerParent,
  prefixOfMap,
  type Created,
  type RepoMap,
  type Status,
  type TicketList,
  type Tracker,
  type Trackers,
  type TicketView,
} from './tickets-shared.ts'
export * from './tickets-shared.ts'
export { adfOf, adfToMd, jiraTicket } from './tickets-jira.ts'
export { linearTicket } from './tickets-linear.ts'

export const COMMENT_MAX = 30_000 // a tracker comment's characters (runOp)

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

// origin: the repo the op is on (Project.origin), which an issue tracker's keys need.
const PORTS: Record<Tracker, (c: Trackers, r: Req, origin: string | undefined) => TrackerPort> = {
  linear: (_, r) => linearTracker(r),
  jira: jiraTracker,
  github: githubTracker,
  gitlab: gitlabTracker,
}

// read: the saved config, read on every call (Settings edits it; hostd's trackers.ts keeps one client while it holds).
// Listings and views are cached 60 s (refresh skips that), one request per key at a time. f: the global fetch as it is
// at each call, not at creation (a test stubs it for its file while one hostd serves several).
export function createTickets(read: () => Trackers, f: Fetch = (url, init) => fetch(url, init), login?: Login) {
  // Listings by origin apart from views: ownerOf reads the listings, so no view ever evicts one.
  const lists = ttlCache<Promise<TicketList>>(60_000, 1000),
    views = ttlCache<Promise<TicketView>>(60_000, 500)
  const clear = () => (lists.clear(), views.clear())
  const req = trackerRequests(f, login)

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
    const ext = outerParent(items)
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

  async function ownerOf(c: Trackers, key: string, origin: string | undefined): Promise<Tracker | undefined> {
    const listed: (TicketList | null)[] = await Promise.all(
      [...lists.keys()].map((k) => lists.peek(k)!.catch(() => null)),
    )
    const at = origin && originKey(origin)
    return (
      repo(c, origin)?.tracker
      ?? listed.flatMap((l) => l?.tickets ?? []).find((x) => x.key === key && (!x.repo || x.repo === at))?.tracker
      ?? configured(c).find((x) => x === issueTracker(key))
    )
  }
  async function each<T>(c: Trackers, owner: Tracker | undefined, run: (x: Tracker) => Promise<T>): Promise<T> {
    if (owner && !c[owner]) throw new Error(`${owner} is not set up`)
    const order = owner ? [owner] : configured(c).filter((x) => !isIssueTracker(x)) // an issue tracker's key names it (ownerOf)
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
  // run on key's port: its tracker's (named, else ownerOf's), else each's in turn.
  const on = async <T>(
    key: string,
    origin: string | undefined,
    tracker: Tracker | undefined,
    run: (p: TrackerPort) => Promise<T>,
  ) => {
    const c = read()
    return each(c, tracker ?? (await ownerOf(c, key, origin)), (x) => run(port(c, x, origin)))
  }
  // The factory line's ops (mapped) on a key the tracker has no issue for: null, nothing to do (a mapping without team
  // or project can't tell a hand-made key).
  const absentNull = (mapped?: boolean) => (e: Error & { absent?: boolean }) =>
    mapped && e.absent ? null : Promise.reject(e)

  return {
    // origin: Project.origin; its repos entry picks the tracker and filter, else every configured tracker's open
    // tickets assigned to me (an issue tracker's: the repo's, mine and unassigned). q filters the listing by key or title.
    async list(origin?: string, q = '', refresh?: boolean): Promise<TicketList> {
      const c = read(),
        m = repo(c, origin)
      // an issue tracker lists the repo of a project on its site
      const here = configured(c).filter((x) => !isIssueTracker(x) || repoOn(c[x]!.site, origin)),
        which = m ? configured(c).filter((x) => x === m.tracker) : here
      if (m && !which.length)
        return { tickets: [], error: `${m.tracker} is mapped for this repo but not set up`, fetchedAt: Date.now() }
      if (!which.length) return { tickets: [], ...(!configured(c).length && { unset: true }), fetchedAt: Date.now() }
      const r: TicketList = await lists.once(
        m || which.some(isIssueTracker) ? `${originKey(origin!)}` : '*',
        refresh,
        async () => {
          const got = await Promise.allSettled(
            which.map((x) =>
              port(c, x, origin).list(m ?? (isIssueTracker(x) ? { tracker: x, scope: 'free' } : undefined)),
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
      if (mapped && !mappedFor(read(), key, origin)) return null
      const r = await on(key, origin, tracker, (p) => comment(p, key, text, id)).catch(absentNull(mapped))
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
      await on(key, origin, tracker, (p) => link(p, key, a))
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
      if (mapped && !mappedFor(read(), key, origin)) return null
      const r = await on(key, origin, tracker, (p) => move(p, key, to)).catch(absentNull(mapped))
      clear() // its listings changed too
      return r
    },
    // The app's and the TUI's: where key can move, and moving it there.
    async statuses(key: string, origin?: string, tracker?: Tracker): Promise<Status[]> {
      const { list } = await on(key, origin, tracker, (p) => p.statuses(key))
      return list.map(({ id, name, category }) => ({ id, name, category }))
    },
    async moveTo(key: string, status: string, origin?: string, tracker?: Tracker): Promise<{ state: string }> {
      const r = await on(key, origin, tracker, (p) => move(p, key, { id: status }))
      clear()
      return r
    },
    // The factory line's only (mapped, as move's).
    async release(key: string, version: string, origin?: string): Promise<{ version: string } | null> {
      if (!mappedFor(read(), key, origin)) return null
      const r = await on(key, origin, undefined, async (p) => (await p.release(key, version), { version })).catch(
        absentNull(true),
      )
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
        ext = outerParent(items)
      const absent = (e: Error & { absent?: boolean }) => (e.absent ? false : Promise.reject(e))
      const found = (x: Tracker, k: string) => port(c, x, origin).found(k).catch(absent)
      const has = async (k: string) => {
        for (const x of configured(c)) if (await found(x, k)) return x
      }
      if (mapped && !m) return { created: [] }
      const tracker =
        m?.tracker
        ?? (configured(c).length === 1
          ? configured(c)[0]
          : ext
            ? ((await ownerOf(c, ext, origin)) ?? (await has(ext)))
            : undefined)
      if (!tracker)
        throw new Error(
          configured(c).length ? 'which tracker? map this repo to one in Settings › Trackers' : 'no tracker is set up',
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
