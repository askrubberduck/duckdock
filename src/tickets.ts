import { ttlCache } from './cache.ts'
// Linear and Jira Cloud tickets, GitHub and GitLab issues, for the client (serve, TUI), and for hostd serving agents with trackers a client synced
// to it (agents "sync"; otherwise hosts never see a tracker token). Config is the client's trackers.json
// (client/prefs.ts, tickets-config.ts). No UI imports: hostd uses it too.
import { originKey, type CreateReply, type TicketDraft } from './protocol.ts'
import { hasTracker } from './tickets-config.ts'
import { githubTracker } from './tickets-github.ts'
import { gitlabTracker } from './tickets-gitlab.ts'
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
  kindOf,
  mappedAnywhere,
  mapsForKey,
  mapsOf,
  mapsToAsk,
  outerParent,
  type Created,
  type RepoMap,
  type Status,
  type Ticket,
  type TicketParts,
  type TicketList,
  type Tracker,
  type TrackerKind,
  type Trackers,
  type TicketView,
} from './tickets-shared.ts'
export * from './tickets-shared.ts'
export { adfOf, adfToMd } from './tickets-jira.ts'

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
const PORTS: Record<TrackerKind, (at: { site: string }, r: Req, origin: string | undefined) => TrackerPort> = {
  linear: (_, r) => linearTracker(r),
  jira: jiraTracker,
  github: githubTracker,
  gitlab: gitlabTracker,
}
const NOT_SET = 'no tracker is set up'
const NOT_MAPPED = 'no tracker is chosen for this repo: choose one in Settings › Trackers'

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
    const at = c[x] as { site: string } // Linear's has none, and its port reads none
    const p = PORTS[kindOf(x)](at, (url, schema, init, read) => req(c, x, p, url, schema, init, read), origin)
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
  async function create(p: TrackerPort, items: TicketDraft[], m?: RepoMap): Promise<CreateReply> {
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
    return { created, ...(unmade.size && { error: error(), unlinked: true as const }) }
  }

  // A port names its tickets by its kind: they are x's.
  const of =
    (x: Tracker) =>
    (t: Ticket): Ticket => ({ ...t, tracker: x })
  async function view(p: TrackerPort, key: string, x: Tracker): Promise<TicketView> {
    const { rels, ...v } = await p.view(key)
    return {
      ...v,
      ticket: of(x)(v.ticket),
      ...(v.children && { children: v.children.map(of(x)) }),
      ...grouped(rels.map((r) => ({ ...r, ticket: of(x)(r.ticket) }))),
      fetchedAt: Date.now(),
    }
  }

  const repo = (c: Trackers, origin?: string) => (origin ? c.repos?.[originKey(origin) ?? ''] : undefined)
  const mapsAt = (c: Trackers, origin?: string) => mapsOf(repo(c, origin))
  const unset = (m: RepoMap) => `${kindOf(m.tracker)} is mapped for this repo but not set up`
  const hitsAt = (c: Trackers, key: string, origin?: string) => mapsForKey(mapsAt(c, origin), key)
  // The factory line's ops (mapped): a mapped tracker of the repo, and a key of its team or project (a mapping without
  // either can't tell a hand-made key). false: unmapped or a hand-made key, nothing to send.
  const mappedFor = (c: Trackers, key: string, origin?: string) => {
    const hits = hitsAt(c, key, origin)
    if (!hits.length) return false
    const miss = hits.find((m) => !c[m.tracker])
    if (miss) throw new Error(unset(miss))
    return true
  }

  // The tracker that key is on, for a project at origin: the one its repo maps for it, else the one that some repo maps
  // the key's team or project to, else the one of the repo's that has it.
  async function ownerOf(c: Trackers, key: string, origin: string | undefined): Promise<Tracker | undefined> {
    const exact = hitsAt(c, key, origin),
      far = exact.length ? undefined : mappedAnywhere(c.repos, key)
    if (far) return far
    const hits = exact.length ? exact : mapsToAsk(mapsAt(c, origin), key)
    if (hits.length < 2) return hits[0]?.tracker
    // A listing is not a full index: an unlisted ticket on the other hit still owns the key.
    const present: Tracker[] = []
    for (const x of hits.filter((m) => c[m.tracker]).map((m) => m.tracker)) {
      const has = await port(c, x, origin)
        .found(key)
        .catch((e: Error & { absent?: boolean }) => (e.absent ? false : Promise.reject(e)))
      if (has) present.push(x)
    }
    if (present.length > 1) throw new Error(`${key} is on more than one mapped tracker`)
    return present[0]
  }
  // run on key's tracker; none known: on each the repo maps in turn (mapsToAsk).
  async function each<T>(
    c: Trackers,
    owner: Tracker | undefined,
    key: string,
    origin: string | undefined,
    run: (x: Tracker) => Promise<T>,
  ): Promise<T> {
    if (owner && !c[owner]) throw new Error(`${kindOf(owner)} is not set up`)
    const ms = mapsAt(c, origin).filter((m) => c[m.tracker]),
      order = owner ? [owner] : mapsToAsk(ms, key).map((m) => m.tracker)
    if (!order.length)
      throw new Error(ms.length ? `no tracker of this repo has ${key}` : hasTracker(c) ? NOT_MAPPED : NOT_SET)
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
  // run on key's port: its tracker's (named, else ownerOf's), else each's of the repo in turn.
  const on = async <T>(
    key: string,
    origin: string | undefined,
    tracker: Tracker | undefined,
    run: (p: TrackerPort) => Promise<T>,
  ) => {
    const c = read()
    return each(c, tracker ?? (await ownerOf(c, key, origin)), key, origin, (x) => run(port(c, x, origin)))
  }
  // The factory line's ops (mapped) on a key the tracker has no issue for: null, nothing to do (a mapping without team
  // or project can't tell a hand-made key).
  const absentNull = (mapped?: boolean) => (e: Error & { absent?: boolean }) =>
    mapped && e.absent ? null : Promise.reject(e)

  return {
    // origin: Project.origin; its repos entry names the trackers and their filters. q filters the listing by key or title.
    async list(origin?: string, q = '', refresh?: boolean): Promise<TicketList> {
      const c = read(),
        ms = mapsAt(c, origin),
        which = ms.filter((m) => c[m.tracker]),
        miss = ms.find((m) => !c[m.tracker])
      if (miss && !which.length) return { tickets: [], error: unset(miss), fetchedAt: Date.now() }
      if (!which.length)
        return { tickets: [], ...(hasTracker(c) ? { unmapped: true } : { unset: true }), fetchedAt: Date.now() }
      const r: TicketList = await lists.once(originKey(origin!)!, refresh, async () => {
        const got = await Promise.allSettled(
          which.map(async (m) => (await port(c, m.tracker, origin).list(m)).map(of(m.tracker))),
        )
        const errs = got.flatMap((g) => (g.status === 'rejected' ? [String(g.reason?.message ?? g.reason)] : []))
        const tickets = got
          .flatMap((g) => (g.status === 'fulfilled' ? g.value : []))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        return { tickets, ...(errs.length && { error: errs.join('; ') }), fetchedAt: Date.now() }
      })
      const ql = q.trim().toLowerCase(),
        listed = ql ? { ...r, tickets: r.tickets.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(ql)) } : r
      return miss
        ? {
            ...listed,
            error: [unset(miss), listed.error].filter(Boolean).join('; '),
          }
        : listed
    },
    // tracker: the ticket's own; none: ownerOf's.
    // Cached by the tracker it resolves to and the origin: the same key can be another ticket in the other tracker.
    async view(key: string, origin?: string, refresh?: boolean, tracker?: Tracker): Promise<TicketView> {
      const c = read(),
        owner = tracker ?? (await ownerOf(c, key, origin))
      if (!tracker && !owner && hitsAt(c, key, origin).length > 1)
        throw Object.assign(new Error(`no issue ${key}`), { absent: true })
      return views.once(`${owner ?? '*'}:${(origin && originKey(origin)) ?? ''}:${key}`, refresh, () =>
        each(c, owner, key, origin, (x) => view(port(c, x, origin), key, x)),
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
      const pin = tracker ?? (mapped ? await ownerOf(c, key, origin) : undefined)
      if (mapped && !pin) return null
      const r = await on(key, origin, pin, (p) => comment(p, key, text, id)).catch(absentNull(mapped))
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
      mapped?: boolean,
    ): Promise<{} | null> {
      const c = read()
      if (mapped && !mappedFor(c, key, origin)) return null
      const owner = tracker ?? (await ownerOf(c, key, origin))
      if (mapped && !owner) return null
      try {
        const now =
          was && (await each(c, owner, key, origin, async (x) => ({ x, v: await view(port(c, x, origin), key, x) })))
        if (now && (now.v.ticket.title !== was!.title || now.v.body !== was!.body))
          throw new Error(
            `${key} changed in the tracker since the question was asked: nothing was written; read it again`,
          )
        await each(c, now ? now.x : owner, key, origin, (x) => port(c, x, origin).edit(key, e))
        return {}
      } catch (err) {
        return await Promise.reject(err).catch(absentNull(mapped))
      } finally {
        clear() // listings show titles too
      }
    },
    // Every view goes: the other side of a relation changed too.
    async link(
      key: string,
      a: { blockedBy: string[]; relates: string[]; unlink: string[] },
      origin?: string,
      tracker?: Tracker,
      mapped?: boolean,
    ): Promise<{} | null> {
      const c = read()
      if (mapped && !mappedFor(c, key, origin)) return null
      const pin = tracker ?? (mapped ? await ownerOf(c, key, origin) : tracker)
      if (mapped && !pin) return null
      try {
        await on(key, origin, pin, (p) => link(p, key, a))
        views.clear()
        return {}
      } catch (err) {
        views.clear()
        // mapped: only the main key's absence is null. A missing related key stays the tracker's error.
        if (mapped) {
          await Promise.reject(err).catch(absentNull(true))
          try {
            await on(key, origin, pin, (p) => p.relations(key))
          } catch (miss) {
            return await Promise.reject(miss).catch(absentNull(true))
          }
        }
        throw err
      }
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
      const pin = tracker ?? (mapped ? await ownerOf(c, key, origin) : undefined)
      if (mapped && !pin) return null
      const r = await on(key, origin, pin, (p) => move(p, key, to)).catch(absentNull(mapped))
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
      const c = read()
      if (!mappedFor(c, key, origin)) return null
      const pin = await ownerOf(c, key, origin)
      if (!pin) return null
      const r = await on(
        key,
        origin,
        pin,
        async (p) => (
          await p.release(key, version),
          {
            version,
          }
        ),
      ).catch(absentNull(true))
      views.clear((k) => k.endsWith(`:${key}`))
      return r
    },
    // To the repo's tracker; several: the existing parent's if the repo maps it, else the first that is set up. None: the
    // one that another repo maps the parent's team or project to. mapped (the factory line's): unmapped, nothing is created.
    async create(items: TicketDraft[], origin?: string, mapped?: boolean): Promise<CreateReply> {
      const c = read(),
        ms = mapsAt(c, origin),
        ext = outerParent(items)
      if (!ms.length && mapped) return { created: [] }
      const owned = ext && ms.length !== 1 ? await ownerOf(c, ext, origin) : undefined
      const m = ms.find((x) => x.tracker === owned) ?? ms.find((x) => c[x.tracker]) ?? ms[0]
      const x = m?.tracker ?? owned
      if (!x) throw new Error(hasTracker(c) ? NOT_MAPPED : NOT_SET)
      if (!c[x]) throw new Error(m ? unset(m) : `${kindOf(x)} is not set up`)
      try {
        return await create(port(c, x, origin), items, m)
      } finally {
        clear()
      }
    },
    // Settings' check of a tracker: who the saved credentials are, and the teams or projects that a repo's map can name
    // (none where they do not read: the human types one).
    async test(tracker: Tracker): Promise<{ user: string; parts?: TicketParts }> {
      const c = read()
      if (!c[tracker]) throw new Error(`${kindOf(tracker)} is not set up`)
      const p = port(c, tracker, undefined)
      const [user, parts] = await Promise.all([p.user(), p.parts?.().catch(() => undefined)])
      return { user, ...(parts && { parts }) }
    },
    clear, // the config changed
    mapped: (key: string, origin?: string) => mappedFor(read(), key, origin), // the factory line's ops: key is the repo's mapped tracker's
    mappedRepo: (origin?: string) => mapsAt(read(), origin).length > 0, // the repo has a tracker mapped
  }
}
export type Tickets = ReturnType<typeof createTickets>
