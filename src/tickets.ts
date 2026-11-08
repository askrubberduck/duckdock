import type { z } from 'zod'

import { trackerError, type TrackerError } from './external-schema.ts'
// Linear and Jira Cloud tickets for the client (serve, TUI), and for hostd serving agents with trackers a client synced
// to it (agents "sync"; otherwise hosts never see a tracker token). Config is the client's trackers.json
// (client/prefs.ts). No UI imports: hostd uses it too.
import { redact } from './hostd/redact.ts'
import { KEY } from './params-schema.ts'
import { originKey, type TicketDraft, type TrackerArgs, type TrackerOp } from './protocol.ts'
import { parse } from './settings-schema.ts'
import { jiraTracker } from './tickets-jira.ts'
import { linearTracker } from './tickets-linear.ts'
import type { Created, RepoMap, Status, Ticket, TicketList, Tracker, Trackers, TicketView } from './tickets-shared.ts'
export * from './tickets-shared.ts'
export { adfOf, adfToMd, jiraTicket } from './tickets-jira.ts'
export { linearTicket } from './tickets-linear.ts'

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

// One tracker's request: req's, its tracker and config bound.
export type Req = <S extends z.ZodType>(url: string, schema: S, init?: RequestInit) => Promise<z.output<S>>
// One tracker's side of each op, on one config (tickets-linear.ts, tickets-jira.ts); createTickets does the rest.
// tenant: comment ids' prefix, "linear" or the Jira site. statuses: where key can go, issue the id setStatus takes.
// want: the status type move('started' | 'done') picks; lacks: the refusal when there is none. relations: key's, id
// the one relate takes for it; issueId: another key's. create: the items in order onto ids and created, before the
// relations. found: the tracker has key. user: who the credentials are. auth: the Authorization header (s: c's secrets,
// as req redacts them). absent: a refusal (its status, e: its error fields) is the tracker's own not-found. prefix: a
// mapped repo's key prefix (its team or project); a key of another is hand-made.
export interface TrackerPort {
  readonly name: Tracker
  readonly tenant: string
  auth(c: Trackers, s: ReturnType<typeof trackerSecrets>): string
  absent(status: number, e: TrackerError): boolean
  prefix(m: RepoMap): string | undefined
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

const TTL = 60_000
type Fetch = (url: string, init?: RequestInit) => Promise<Response>

// The trackers' credentials as redact() takes them: a tracker's refusal or a sync's warning never prints one.
export const trackerSecrets = (c: Trackers) => ({
  LINEAR: c.linear?.apiKey ?? '',
  JIRA: c.jira?.token ?? '',
  JIRA_BASIC: c.jira ? btoa(`${c.jira.email}:${c.jira.token}`) : '',
})

// read: the saved config, read on every call (Settings edits it). Listings and views are cached 60 s (refresh skips
// that), one request per key at a time.
export function createTickets(read: () => Trackers, f: Fetch = fetch) {
  const cache = new Map<string, { at: number; p: Promise<any> }>()
  const once = <T>(k: string, refresh: boolean | undefined, run: () => Promise<T>): Promise<T> => {
    const hit = cache.get(k)
    if (hit && !refresh && Date.now() - hit.at < TTL) return hit.p
    const p = run()
    cache.set(k, { at: Date.now(), p })
    p.catch(() => cache.get(k)?.p === p && cache.delete(k))
    return p
  }

  // Every failure goes through here: the token never reaches a message. absent: the port's own not-found.
  // A response not of schema's shape fails as one: "<tracker>: response.<path> must be <what>".
  async function req<S extends z.ZodType>(
    c: Trackers,
    p: TrackerPort,
    url: string,
    schema: S,
    init: RequestInit = {},
  ): Promise<z.output<S>> {
    const secrets = trackerSecrets(c)
    try {
      const r = await f(url, {
        ...init,
        headers: { Authorization: p.auth(c, secrets), Accept: 'application/json', 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20_000),
      })
      const j: unknown = await r.json().catch(() => ({}))
      const e = trackerError.safeParse(j).data ?? {} // an answer not of this shape carries no error text
      const why =
        (Array.isArray(e.errors) ? e.errors[0]?.message : undefined)
        ?? e.errorMessages?.[0]
        ?? Object.values(e.errors ?? {})[0]
      if (!r.ok || why)
        throw Object.assign(new Error(`${r.status}${why ? ` ${why}` : ` ${r.statusText}`}`), {
          absent: p.absent(r.status, e),
        })
      return parse(schema, j, 'response')
    } catch (e) {
      throw Object.assign(new Error(redact(`${p.name}: ${(e as Error)?.message ?? e}`, secrets)), {
        absent: !!(e as { absent?: boolean } | null)?.absent,
      })
    }
  }

  const port = (c: Trackers, x: Tracker): TrackerPort => {
    const r: Req = (url, schema, init) => req(c, p, url, schema, init)
    const p = x === 'linear' ? linearTracker(r) : jiraTracker(c, r)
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
        if (!(e as { absent?: boolean }).absent && !/^jira: 404\b/.test((e as Error).message)) throw e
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
  // a pair once (relates named from both sides too). A failure stops there and returns what was created: no rollback,
  // deleting in a tracker is worse than leaving.
  async function create(
    p: TrackerPort,
    items: TicketDraft[],
    m?: RepoMap,
  ): Promise<{ created: Created[]; error?: string }> {
    const created: Created[] = [],
      ids = new Map<string, string>() // ref -> Linear id or Jira key
    const ext = items.map((x) => x.parent).find((x) => x && !items.some((y) => y.ref === x))
    try {
      await p.create(items, m, ext, ids, created)
      const done = new Set<string>(),
        idOf = async (n: string) => ids.get(n) ?? p.issueId(n)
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
            await p.relate(kind, await idOf(from), await idOf(to))
          }
    } catch (e) {
      if (!created.length) throw e
      return { created, error: String((e as Error)?.message ?? e) }
    }
    return { created }
  }

  async function view(p: TrackerPort, key: string): Promise<TicketView> {
    const { rels, ...v } = await p.view(key)
    return { ...v, ...grouped(rels), fetchedAt: Date.now() }
  }

  const set = (c: Trackers) => (['linear', 'jira'] as const).filter((x) => c[x])
  const repo = (c: Trackers, origin?: string) => (origin && c.repos?.[originKey(origin) ?? '']) || undefined
  // The factory line's ops (mapped): the repo's mapped tracker only, and a key of its team or project (a mapping without
  // either can't tell a hand-made key). false: unmapped or a hand-made key, nothing to send.
  const mappedFor = (c: Trackers, key: string, origin?: string) => {
    const m = repo(c, origin),
      own = m && port(c, m.tracker).prefix(m)
    if (!m || (own && !key.startsWith(`${own.toUpperCase()}-`))) return false
    if (!c[m.tracker]) throw new Error(`${m.tracker} is mapped for this repo but not set up`)
    return true
  }

  // The factory line's ops (mapped) on a key the tracker has no issue for: null, nothing to do (a mapping without team
  // or project can't tell a hand-made key).
  const absentNull = (mapped?: boolean) => (e: Error & { absent?: boolean }) =>
    mapped && (e.absent || /^(linear: no issue|jira: 404\b)/.test(e.message)) ? null : Promise.reject(e)
  async function ownerOf(c: Trackers, key: string, origin: string | undefined): Promise<Tracker | undefined> {
    const listed: (TicketList | null)[] = await Promise.all(
      [...cache].filter(([k]) => k.startsWith('l:')).map(([, v]) => v.p.catch(() => null)),
    )
    return repo(c, origin)?.tracker ?? listed.flatMap((l) => l?.tickets ?? []).find((x) => x.key === key)?.tracker
  }
  async function each<T>(c: Trackers, owner: Tracker | undefined, run: (x: Tracker) => Promise<T>): Promise<T> {
    const order = owner ? [owner] : set(c)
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
    // tickets assigned to me. q filters the listing by key or title.
    async list(origin?: string, q = '', refresh?: boolean): Promise<TicketList> {
      const c = read(),
        m = repo(c, origin)
      const which = m ? set(c).filter((x) => x === m.tracker) : set(c)
      if (m && !which.length)
        return { tickets: [], error: `${m.tracker} is mapped for this repo but not set up`, fetchedAt: Date.now() }
      if (!which.length) return { tickets: [], unset: true, fetchedAt: Date.now() }
      const r: TicketList = await once(`l:${m ? originKey(origin!) : '*'}`, refresh, async () => {
        const got = await Promise.allSettled(which.map((x) => port(c, x).list(m)))
        const errs = got.flatMap((g) => (g.status === 'rejected' ? [String(g.reason?.message ?? g.reason)] : []))
        const tickets = got
          .flatMap((g) => (g.status === 'fulfilled' ? g.value : []))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        return { tickets, ...(errs.length && { error: errs.join('; ') }), fetchedAt: Date.now() }
      })
      const ql = q.trim().toLowerCase()
      return ql ? { ...r, tickets: r.tickets.filter((x) => `${x.key} ${x.title}`.toLowerCase().includes(ql)) } : r
    },
    // A key both trackers could own goes to the repo's tracker, else the one that listed it, else Linear then Jira.
    // Cached by the tracker it resolves to and the origin: the same key can be another ticket in the other tracker.
    async view(key: string, origin?: string, refresh?: boolean): Promise<TicketView> {
      const c = read(),
        owner = await ownerOf(c, key, origin)
      return once(`v:${owner ?? '*'}:${(origin && originKey(origin)) ?? ''}:${key}`, refresh, () =>
        each(c, owner, (x) => view(port(c, x), key)),
      )
    },
    // mapped (the factory line's): as move's; else null, nothing sent. id: the comment to edit.
    async comment(
      key: string,
      text: string,
      origin?: string,
      mapped?: boolean,
      id?: string,
    ): Promise<{ id: string } | null> {
      const c = read()
      if (mapped && !mappedFor(c, key, origin)) return null
      const r = await each(c, await ownerOf(c, key, origin), (x) => comment(port(c, x), key, text, id)).catch(
        absentNull(mapped),
      )
      for (const k of cache.keys()) if (k.startsWith('v:') && k.endsWith(`:${key}`)) cache.delete(k)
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
    ): Promise<{}> {
      const c = read(),
        owner = await ownerOf(c, key, origin)
      const now = was && (await each(c, owner, async (x) => ({ x, v: await view(port(c, x), key) })))
      if (now && (now.v.ticket.title !== was!.title || now.v.body !== was!.body))
        throw new Error(
          `${key} changed in the tracker since the question was asked: nothing was written; read it again`,
        )
      try {
        await each(c, now ? now.x : owner, (x) => port(c, x).edit(key, e))
      } finally {
        cache.clear() // listings show titles too
      }
      return {}
    },
    // Every view goes: the other side of a relation changed too.
    async link(
      key: string,
      a: { blockedBy: string[]; relates: string[]; unlink: string[] },
      origin?: string,
    ): Promise<{}> {
      const c = read()
      await each(c, await ownerOf(c, key, origin), (x) => link(port(c, x), key, a))
      for (const k of cache.keys()) if (k.startsWith('v:')) cache.delete(k)
      return {}
    },
    // mapped (the factory line's move): only the repo's tracker, and a key of its team or project; else null, nothing
    // sent. A mapping without either can't tell a hand-made key: the tracker's "not found" is null too (absentNull).
    async move(
      key: string,
      to: 'started' | 'done',
      origin?: string,
      mapped?: boolean,
    ): Promise<{ state: string } | null> {
      const c = read()
      if (mapped && !mappedFor(c, key, origin)) return null
      const r = await each(c, await ownerOf(c, key, origin), (x) => move(port(c, x), key, to)).catch(absentNull(mapped))
      cache.clear() // its listings changed too
      return r
    },
    // The app's and the TUI's: where key can move, and moving it there.
    async statuses(key: string, origin?: string): Promise<Status[]> {
      const c = read()
      return (await each(c, await ownerOf(c, key, origin), (x) => port(c, x).statuses(key))).list.map(
        ({ id, name, category }) => ({ id, name, category }),
      )
    },
    async moveTo(key: string, status: string, origin?: string): Promise<{ state: string }> {
      const c = read()
      const r = await each(c, await ownerOf(c, key, origin), (x) => move(port(c, x), key, { id: status }))
      cache.clear()
      return r
    },
    // The factory line's only (mapped, as move's).
    async release(key: string, version: string, origin?: string): Promise<{ version: string } | null> {
      const c = read()
      if (!mappedFor(c, key, origin)) return null
      const r = await each(
        c,
        await ownerOf(c, key, origin),
        async (x) => (await port(c, x).release(key, version), { version }),
      ).catch(absentNull(true))
      for (const k of cache.keys()) if (k.startsWith('v:') && k.endsWith(`:${key}`)) cache.delete(k)
      return r
    },
    // To the repo's tracker, else the only one set up, else the one that owns the existing parent: listed, else the
    // first that has it, Linear then Jira (a hostd with synced trackers makes these per call, so no listing is cached).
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
      const absent = (e: Error & { absent?: boolean }) =>
        e.absent || /^jira: 404\b/.test(e.message) ? false : Promise.reject(e)
      const found = (x: Tracker, k: string) => port(c, x).found(k).catch(absent)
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
        return await create(port(c, tracker), items, m)
      } finally {
        cache.clear()
      }
    },
    // Settings' Test: who the saved credentials are.
    async test(tracker: Tracker): Promise<{ user: string }> {
      const c = read()
      if (!c[tracker]) throw new Error(`${tracker} is not set up`)
      return { user: await port(c, tracker).user() }
    },
    clear: () => cache.clear(), // the config changed
    mapped: (key: string, origin?: string) => mappedFor(read(), key, origin), // the factory line's ops: key is the repo's mapped tracker's
    mappedRepo: (origin?: string) => !!repo(read(), origin), // the repo has a tracker mapped
  }
}
export type Tickets = ReturnType<typeof createTickets>

// One tracker op for an agent (hostd's synced trackers, or a client answering tracker.ask). args come from hostd,
// which filled key and origin; checked again here.
export async function runOp(t: Tickets, op: TrackerOp, a: TrackerArgs): Promise<unknown> {
  const key = () => {
    if (typeof a.key !== 'string' || !KEY.test(a.key)) throw new Error('key must be a ticket key like ENG-123')
    return a.key.toUpperCase()
  }
  const origin = typeof a.origin === 'string' ? a.origin : undefined
  switch (op) {
    case 'get':
      return a.mapped === true && !t.mapped(key(), origin) ? null : t.view(key(), origin, true) // mapped: as move's
    case 'search': {
      // mapped (the factory line's intake): the repo's mapped tracker's tickets only, none unmapped
      if (a.mapped === true && !t.mappedRepo(origin)) return null
      const l = await t.list(origin, typeof a.query === 'string' ? a.query : '', true)
      return a.mapped === true ? { ...l, tickets: l.tickets.filter((x) => t.mapped(x.key, origin)) } : l
    }
    case 'comment':
      if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 30_000)
        throw new Error('text must be 1 to 30000 characters')
      return t.comment(key(), a.text, origin, a.mapped === true, typeof a.comment === 'string' ? a.comment : undefined)
    case 'move':
      if (a.state !== 'started' && a.state !== 'done') throw new Error('state must be started or done')
      return t.move(key(), a.state, origin, a.mapped === true)
    case 'create':
      return t.create(drafts(a.items), origin, a.mapped === true)
    case 'release':
      if (typeof a.version !== 'string' || !/^[\w.+-]{1,100}$/.test(a.version))
        throw new Error('version must be a release name like v1.2.3')
      if (a.mapped !== true) throw new Error("release is the factory line's own")
      return t.release(key(), a.version, origin)
    case 'edit': {
      if (a.title !== undefined && (typeof a.title !== 'string' || !a.title.trim() || a.title.length > 255))
        throw new Error('title must be 1 to 255 characters')
      if (a.body !== undefined && (typeof a.body !== 'string' || a.body.length > 30_000))
        throw new Error('body must be up to 30000 characters')
      if (a.title === undefined && a.body === undefined) throw new Error('give title, body or both')
      const w = a.was,
        was =
          w && typeof w.title === 'string' && typeof w.body === 'string' ? { title: w.title, body: w.body } : undefined
      return t.edit(
        key(),
        { ...(a.title !== undefined && { title: a.title.trim() }), ...(a.body !== undefined && { body: a.body }) },
        origin,
        was,
      )
    }
    case 'link': {
      const keys = (v: unknown, what: string) => {
        if (
          v !== undefined
          && (!Array.isArray(v) || v.length > 30 || v.some((x) => typeof x !== 'string' || !KEY.test(x)))
        )
          throw new Error(`${what} must be up to 30 ticket keys`)
        return ((v ?? []) as string[]).map((x) => x.toUpperCase())
      }
      const k = key(),
        l = {
          blockedBy: keys(a.blockedBy, 'blockedBy'),
          relates: keys(a.relates, 'relates'),
          unlink: keys(a.unlink, 'unlink'),
        }
      if (!l.blockedBy.length && !l.relates.length && !l.unlink.length)
        throw new Error('give blockedBy, relates or unlink')
      if ([...l.blockedBy, ...l.relates].includes(k)) throw new Error(`${k} can't relate to itself`)
      return t.link(k, l, origin)
    }
  }
  throw new Error(`unknown tracker op ${op}`)
}

// The app's ticket acts (serve; serve --remote, a paired device's too), each param checked here: where a ticket can
// move, a comment on it, a move to one of those, a new ticket (title, body, an existing parent), the owner's edit of its
// title and description and of its links. No other tracker write.
export type TicketAct =
  | { op: 'ticket.statuses'; key: string; origin?: string } // Status[]
  | { op: 'ticket.comment'; key: string; origin?: string; text: string } // {id}
  | { op: 'ticket.move'; key: string; origin?: string; status: string } // {state}
  | { op: 'ticket.create'; origin?: string; title: string; body: string; parent?: string } // Created
  // the owner's edit (client/ticket-edit.ts), as an agent's ticket_edit and ticket_link without the question; was: as edit's
  | {
      op: 'ticket.edit'
      key: string
      origin?: string
      title?: string
      body?: string
      was?: { title: string; body: string }
    } // {}
  | { op: 'ticket.link'; key: string; origin?: string; blockedBy?: string[]; relates?: string[]; unlink?: string[] } // {}
export async function ticketAct(t: Tickets, a: TicketAct): Promise<unknown> {
  const origin = typeof a.origin === 'string' ? a.origin : undefined
  const key = () => {
    if (!('key' in a) || typeof a.key !== 'string' || !KEY.test(a.key))
      throw new Error('key must be a ticket key like ENG-123')
    return a.key.toUpperCase()
  }
  switch (a.op) {
    case 'ticket.statuses':
      return t.statuses(key(), origin)
    case 'ticket.comment':
      if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 30_000)
        throw new Error('text must be 1 to 30000 characters')
      return t.comment(key(), a.text, origin)
    case 'ticket.move':
      if (typeof a.status !== 'string' || !a.status || a.status.length > 200)
        throw new Error('status must be a status id')
      return t.moveTo(key(), a.status, origin)
    case 'ticket.create': {
      const [item] = drafts([
        { ref: 'new', title: a.title, body: a.body ?? '', ...(a.parent !== undefined && { parent: a.parent }) },
      ])
      const r = await t.create([item!], origin)
      if (!r.created[0]) throw new Error(r.error ?? 'the ticket was not created')
      return r.created[0]
    }
    case 'ticket.edit':
      return runOp(t, 'edit', { key: a.key, origin, title: a.title, body: a.body, was: a.was })
    case 'ticket.link':
      return runOp(t, 'link', { key: a.key, origin, blockedBy: a.blockedBy, relates: a.relates, unlink: a.unlink })
  }
  throw new Error(`unknown ticket act ${String((a as { op: unknown }).op)}`)
}

// create's items, checked, refs and keys in any case: refs unique, a parent an earlier ref or a ticket key no item
// names as its ref; blockedBy and relates any other item's ref or such a key.
export function drafts(v: unknown): TicketDraft[] {
  if (!Array.isArray(v) || !v.length || v.length > 30) throw new Error('items must be 1 to 30 tickets')
  const refs = new Map<string, string>(),
    all = new Map<string, string>(
      v.flatMap((x: any) => (typeof x?.ref === 'string' ? [[x.ref.toUpperCase(), x.ref]] : [])),
    ) // upper case -> the ref
  return v.map((x: any, i) => {
    const at = `items[${i}]`
    if (typeof x?.ref !== 'string' || !x.ref.trim() || x.ref.length > 100 || refs.has(x.ref.toUpperCase()))
      throw new Error(`${at}.ref must be a unique non-empty string`)
    if (typeof x.title !== 'string' || !x.title.trim() || x.title.length > 255)
      throw new Error(`${at}.title must be 1 to 255 characters`)
    if (typeof x.body !== 'string' || x.body.length > 30_000)
      throw new Error(`${at}.body must be up to 30000 characters`)
    const up = typeof x.parent === 'string' ? x.parent.toUpperCase() : undefined,
      own = up && refs.get(up)
    if (x.parent !== undefined && !own && (up === undefined || all.has(up) || !KEY.test(up)))
      throw new Error(`${at}.parent must be an earlier item's ref or a ticket key`)
    const rel = (f: 'blockedBy' | 'relates') => {
      if (x[f] === undefined) return {}
      if (!Array.isArray(x[f]) || x[f].length > 30) throw new Error(`${at}.${f} must be up to 30 refs or ticket keys`)
      return {
        [f]: (x[f] as unknown[]).map((n) => {
          const up = typeof n === 'string' ? n.toUpperCase() : '',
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
      ...(x.parent !== undefined && { parent: own || up }),
      ...rel('blockedBy'),
      ...rel('relates'),
    }
  })
}
