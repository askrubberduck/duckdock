import type { z } from 'zod'

import { trackerError, type TrackerError } from './external-tracker-schema.ts'
// A tracker's port and the requests every one goes through: the pace, a rate limit's pause, the credentials' redaction,
// what a refusal was. Implemented in tickets-linear.ts, -jira.ts, -github.ts and -gitlab.ts; used by tickets.ts.
import { redact } from './hostd/redact.ts'
import { ISSUE_METHODS, type Params, type Result, type TicketDraft } from './protocol.ts'
import { parse } from './settings-schema.ts'
import { accessOf, authOf, loginHost, trackerSecrets } from './tickets-config.ts'
import { apiPath } from './tickets-issues.ts'
import {
  isIssueTracker,
  type Created,
  type IssueTracker,
  type RepoMap,
  type Status,
  type Ticket,
  type TicketParts,
  type TicketView,
  type Tracker,
  type TrackerKind,
  type Trackers,
} from './tickets-shared.ts'

// An issue's blocks and related relations. out: it blocks the other (related: either way); id: the relation's, to delete.
export type Kind = 'blocks' | 'related'
export type Rel = { id: string; kind: Kind; out: boolean; ticket: Ticket }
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
// relations. found: the tracker has key. user: who the credentials are. parts: the teams or projects that a repo's map can name.
// limited: a rate limit the port says in its own way than a 429, the seconds to wait. absent: a refusal (its status, e: its error fields) is the tracker's own not-found.
export interface TrackerPort {
  readonly name: TrackerKind
  readonly tenant: string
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
  parts?(): Promise<TicketParts | undefined>
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>
// A request through a host's gh or glab login (issues.api), for a tracker that signs in there.
export type Login = (host: string, p: Params<'issues.api'>) => Promise<Result<'issues.api'>>

// Requests to a tracker at once, and what a request may wait in all before it goes: its turn and the pauses of a 429.
// Jira refuses a burst (25 reads a second on its free plan), and the factory's poll reads each ticket that waits. Past
// readMs or writeMs it fails unsent: whoever asked gives up at 30 s (trackerLimits.askMs), and a write must not run then.
// mutable for tests
export const trackerPace = { atOnce: 4, readMs: 20_000, writeMs: 8000, retries: 2, unsaidMs: 2000 }
// The tracker has no such ticket (the port's absent).
export const isAbsent = (e: unknown) => !!(e as { absent?: boolean } | null)?.absent
// The tracker's no to this one request (refused: its port's, unsent): the next may pass. Not a bad login, a rate limit or an outage.
export const refusal = (e: unknown) => {
  const x = e as { refused?: boolean; limited?: boolean; status?: number }
  return isAbsent(e) || !!x.refused || (!x.limited && !!x.status && x.status < 500 && x.status !== 401)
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

const issueMethod = (m = 'GET') => {
  const x = ISSUE_METHODS.find((y) => y === m)
  if (!x) throw new Error(`no ${m} request on an issue`)
  return x
}

export function trackerRequests(f: Fetch, login?: Login) {
  const paces = new Map<Tracker, ReturnType<typeof pace>>()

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
    x: Tracker,
    p: TrackerPort,
    url: string,
    schema: S,
    init: RequestInit = {},
    read = (init.method ?? 'GET') === 'GET',
  ): Promise<z.output<S>> {
    const secrets = trackerSecrets(c),
      own = paces.get(x) ?? paces.set(x, pace()).get(x)!,
      by = Date.now() + (read ? trackerPace.readMs : trackerPace.writeMs)
    let held = false // the last answer was a rate limit
    // A read that a 429 refused goes again after the pause; a write's refusal is its caller's.
    const send = async (left: number): Promise<Response> => {
      await own.clear(by)
      const kind = p.name,
        host = loginHost(c, x)
      const r = await (isIssueTracker(kind) && host !== undefined
        ? through(host, kind, accessOf(c, x)!.site!, url, init)
        : f(url, {
            ...init,
            headers: {
              Authorization: authOf(c, x),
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
        ?? (r.ok || e.message === undefined || !isIssueTracker(p.name)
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
        absent: isAbsent(e),
        status: (e as { status?: number } | null)?.status,
        limited: held,
      })
    }
  }
  return req
}
