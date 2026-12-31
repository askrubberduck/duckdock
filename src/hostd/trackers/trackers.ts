// Agent ticket access: the duckdock MCP server each agent gets (src/mcp/mcp.ts) calls tracker.call with its chat's token.
// hostd serves it with the trackers a client synced here, else relays it as tracker.ask to its hub's connection (the
// hub of this host's epoch, hub.join), else the last client that offered (it holds the tokens). Tokens of trackers
// never pass through here in relay mode, and never leave in sync mode.
import { randomBytes, randomUUID } from 'node:crypto'

import { sha256 } from '../../kits/kit.ts'
import { ttlCache } from '../../lib/cache.ts'
import { Duration } from '../../lib/time.ts'
import { self } from '../../node/bridge.ts'
import {
  HostError,
  isKind,
  TRACKER_OPS,
  TRACKER_WRITES,
  type AdapterStart,
  type Notifications,
  type Params,
  type Result,
  type ScreenAgents,
  type Session,
  type TicketBefore,
  type TicketDraft,
  type TodoItem,
  type TrackerArgs,
  type SessionId,
  type WorkspaceId,
  type ProjectId,
} from '../../protocol.ts'
import { trackerArgs } from '../../schema/params/params.ts'
import { runOp } from '../../trackers/acts.ts'
import { hasTracker, loginHost, loginsFor } from '../../trackers/config.ts'
import { configured, sessionTicket, sessionTracker } from '../../trackers/shared.ts'
import { createTickets, type TicketList, type TicketView } from '../../trackers/tickets.ts'
import type { TodoNotes } from '../db.ts'
import type { Once } from '../once.ts'
import type { Settings } from '../settings/settings.ts'

// The task-list comment: a count, then a line per item (Unicode marks: Jira's plain ADF would show "- [x]" as is).
function todosText(items: TodoItem[]): string {
  const done = items.filter((x) => x.status === 'done').length
  const marks = { done: '☑', active: '◐', pending: '☐' }
  return [
    `duckdock: agent task list (${done}/${items.length} done)`,
    ...items.map((x) => `${marks[x.status]} ${x.text}`),
  ]
    .join('\n')
    .slice(0, 30_000)
}

// mutable for tests. lateMs: how long a write's ask that ended unknown takes its late answer for a retry
export const trackerLimits = { askMs: 30_000, lateMs: 1 * Duration.Day }
export const NO_CLIENT = 'no duckdock client with trackers connected'

type Fetch = (url: string, init?: RequestInit) => Promise<Response>
export function createTrackers<S>(o: {
  home: string
  settings: Pick<Settings, 'trackers' | 'trusted'>
  session: (id: SessionId) => Session | null | undefined
  origin: (projectId: ProjectId) => string | null | undefined
  factory?: (session: SessionId) => boolean // a factory line's chat: bypass, no human approves its tool calls
  write?: (session: SessionId, op: (typeof TRACKER_OPS)[number], args: TrackerArgs) => Promise<unknown> // a line chat's write: the line's (factory/factory.ts write)
  verdict?: (session: SessionId) => boolean // a factory line's reviewer chat: its MCP server lists factory_verdict
  reviewer?: (session: SessionId) => boolean // a read-only reviewer chat (workspace.review): no ticket writes
  builder?: (session: SessionId) => boolean // a factory line's builder chat: its MCP server lists factory_propose
  doc?: (session: SessionId) => boolean // a builder of a document kind: also factory_result

  ask: (s: S, p: Notifications['tracker.ask']) => void
  hub?: (s: S) => boolean // the connection of this host's current hub: asked before any client
  once: Once // an agent's create or comment by its rid
  note: (workspace: WorkspaceId) => TodoNotes // the task-list comments last sent for the workspace, by key (db.ticketTodos)
  setNote: (workspace: WorkspaceId, v: TodoNotes) => void
  fetch?: Fetch
  // The way to a host's gh or glab login from here: '' this one's own, else a member's on a hub; undefined: none.
  login?: (host: string) => ((p: Params<'issues.api'>) => Promise<Result<'issues.api'>>) | undefined
}) {
  const tokens = new Map<string, SessionId>() // token -> session
  const offering = new Set<S>() // in offer order: the last one is asked (a silent one moves first, see relay)
  const silent = new Set<S>() // let an ask time out since its last offer or answer: a hub among them is not asked first
  const asks = new Map<
    string,
    { s: S; write: boolean; res: (v: unknown) => void; rej: (e: Error) => void; next: () => boolean; timer: Timer }
  >()
  const synced = () => {
    const c = o.settings.trackers()
    return hasTracker(c) ? c : null
  }
  // Nobody took the write: its rid is not kept, so a retry runs.
  const notRun = (why: string) => Object.assign(new Error(why), { notRun: true })
  const ownLogin = (host: string, p: Params<'issues.api'>) =>
    o.login?.(host)?.(p) ?? Promise.reject(new Error(`it signs in on ${host || 'this host'}, and ${NO_CLIENT}`))
  // An op whose tracker signs in on a host with no way there from here: a client or the hub may have one.
  const away = (c: ReturnType<typeof synced>, args: TrackerArgs, op: (typeof TRACKER_OPS)[number]) =>
    !!c && loginsFor(c, args, op).some((host) => !o.login?.(host))
  // One tickets client while the synced trackers and their tokens hold (its listings and views cached by origin), a new
  // one once they move: keyed by their hash, as it holds the tokens.
  let client: { key: string; t: ReturnType<typeof createTickets> } | undefined
  const ticketsFor = (c: NonNullable<ReturnType<typeof synced>>) => {
    const key = sha256(JSON.stringify(c))
    if (client?.key !== key) client = { key, t: createTickets(() => c, o.fetch, ownLogin) }
    return client.t
  }
  // rid: an agent's create's or comment's once key: its relayed ask carries it, and a late answer is kept under it.
  const run = (
    op: (typeof TRACKER_OPS)[number],
    args: TrackerArgs,
    trusted: boolean,
    rid?: string,
  ): Promise<unknown> => {
    const c = synced()
    // a listing with nobody to ask still has the trackers served here, the other's failure in its error
    if (c && !(away(c, args, op) && (offering.size || op !== 'search')))
      return runOp(ticketsFor(o.settings.trackers(true)), op, args) // its errors are redacted by trackers/tickets.ts and hostd's fail
    return relay(op, args, trusted, new Set(), rid)
  }
  const reachable = () => {
    const c = synced()
    return (
      offering.size > 0
      || (!!c
        && configured(c).some((x) => {
          const host = loginHost(c, x)
          return host === undefined || o.login?.(host)
        }))
    )
  }
  // The factory line's own call, no chat's: to the repo's mapped tracker. null: no tracker known here (none synced, no
  // client offering), or a write of a project not trusted.
  const onMapped = async <T = unknown>(
    project: ProjectId,
    op: (typeof TRACKER_OPS)[number],
    args: TrackerArgs,
    write = true,
  ): Promise<T | null> => {
    const origin = o.origin(project)
    if (!origin || (write && !o.settings.trusted(project)) || !reachable()) return null
    if (!offering.size && away(synced(), { ...args, origin, mapped: true }, op)) return null
    return run(op, { ...args, origin, mapped: true }, write || o.settings.trusted(project)) as Promise<T>
  }
  const late = ttlCache<{ s: S; rid: string }>(trackerLimits.lateMs, Infinity, () => performance.now(), true) // by ask id: a write's that ended unknown
  // A client that lets an ask time out (a blocked event loop: DD-98's remote panel) goes first in the order, so the
  // next ask goes to another offerer; a read is asked of the next one at once. A write is not: the silent client may
  // still run it.
  const relay = (
    op: (typeof TRACKER_OPS)[number],
    args: TrackerArgs,
    trusted: boolean,
    tried: Set<S>,
    rid?: string,
  ): Promise<unknown> => {
    const left = [...offering].filter((x) => !tried.has(x))
    const to = left.find((x) => !silent.has(x) && o.hub?.(x)) ?? left.at(-1)
    if (to === undefined) return Promise.reject(notRun(NO_CLIENT)) // a write goes on from a pass alone
    tried.add(to)
    const ask = randomUUID()
    return new Promise((res, rej) => {
      const ms = trackerLimits.askMs * (op === 'create' ? 20 : 1) // create: up to 30 tickets, a request each
      const timer = setTimeout(() => {
        asks.delete(ask)
        silent.add(to)
        if (offering.delete(to)) {
          const rest = [...offering]
          offering.clear()
          for (const x of [to, ...rest]) offering.add(x)
        }
        const why = `no answer from the duckdock client in ${ms / 1000} s`
        if (TRACKER_WRITES.includes(op)) {
          if (rid) late.set(ask, { s: to, rid })
          rej(new HostError('unknown', `${why}: the ticket ${op} may have run`))
        } else if ([...offering].every((x) => tried.has(x))) rej(new Error(why))
        else res(relay(op, args, trusted, tried))
      }, ms)
      const next = () => {
        const more = [...offering].some((x) => !tried.has(x))
        if (more) res(relay(op, args, trusted, tried, rid))
        return more
      }
      asks.set(ask, { s: to, write: TRACKER_WRITES.includes(op), res, rej, next, timer })
      o.ask(to, { id: ask, op, args, trusted, ...(rid && { rid }) })
    })
  }
  // A chat's open ticket_edit question on a ticket, by "<session>\0<key>": its approval (ask), the edit it asked about
  // (title, body as the agent gave them), the ticket as it showed it (was, once read), allowed once the user said so.
  // One at a time: another asked meanwhile is refused (before), so the call that comes is that question's; a turn's end
  // closes them (settled), its calls all made.
  type Open = {
    tracker?: TrackerArgs['tracker']
    ask: string
    title?: unknown
    body?: unknown
    was?: { title: string; body: string }
    allowed?: true
  }
  const open = new Map<string, Open>()
  const seenKey = (session: SessionId, key: unknown) => `${session}\0${String(key).toUpperCase()}`
  const settled = (session: SessionId) => {
    for (const k of open.keys()) if (k.startsWith(`${session}\0`)) open.delete(k)
  }
  const drop = (session: SessionId) => {
    for (const [t, s] of tokens) if (s === session) tokens.delete(t)
    settled(session)
  }
  const mirrors = new Map<string, Promise<void>>() // workspace -> its last todos send
  const todoErrs = ttlCache<string>(Infinity, 1000) // workspace -> its last todos send's error, said once while it stays

  return {
    // At an agent's start: its MCP server, with a fresh token for this chat. Ticket tools only when a call could be
    // served now (synced trackers, or a client offering); write: the project is trusted, so the write tools are listed.
    // feed: the chat is in the feed (Session.feedOff absent): its feed_* tools. artifacts: the Labs' artifacts, with
    // the folder for its Claude Doc copies (artifactsFor). subagents: spawn.native not as-is (wait: session_wait too, AGENT_TRAITS longMcp).
    spec(
      session: SessionId,
      write: boolean,
      feed = false,
      artifacts: false | { copy?: string } = false,
      subagents: false | 'start' | 'wait' = false,
      box: boolean | 'sandbox' = false,
      screen: false | ScreenAgents = false,
      memory: false | 'read' | 'write' = false,
      bot: false | 'talk' | 'task' = false,
      terms: false | ScreenAgents = false,
    ): NonNullable<AdapterStart['mcp']> {
      drop(session)
      const token = randomBytes(24).toString('hex')
      tokens.set(token, session)
      const [command, ...args] = self()
      const build = process.env.DUCKDOCK_BUILD // from source: main.ts skips its git stamp
      const tickets = reachable()
      return {
        command: command!,
        args: [...args, 'mcp'],
        env: {
          DUCKDOCK_HOME: o.home,
          DUCKDOCK_MCP_TOKEN: token,
          ...(tickets && { DUCKDOCK_MCP_TICKETS: '1' }),
          ...(write && !o.reviewer?.(session) && { DUCKDOCK_MCP_WRITE: '1' }),
          ...(o.verdict?.(session) && { DUCKDOCK_MCP_REVIEWER: '1' }),
          ...(o.builder?.(session) && { DUCKDOCK_MCP_BUILDER: '1' }),
          ...(o.doc?.(session) && { DUCKDOCK_MCP_DOC: '1' }),

          ...(feed && { DUCKDOCK_MCP_BOARD: '1' }),
          ...(artifacts && { DUCKDOCK_MCP_ARTIFACTS: '1' }),
          ...(subagents && { DUCKDOCK_MCP_SUBAGENTS: subagents }),
          ...(box && { DUCKDOCK_MCP_BOX: box === 'sandbox' ? box : '1' }),
          ...(screen && { DUCKDOCK_MCP_SCREEN: screen }),
          ...(terms && { DUCKDOCK_MCP_TERMS: terms }),
          ...(memory && { DUCKDOCK_MCP_MEMORY: memory }),
          ...(bot && { DUCKDOCK_MCP_BOT: bot }),
          ...(artifacts && artifacts.copy && { DUCKDOCK_MCP_ARTIFACT_COPY: artifacts.copy }),
          ...(build && { DUCKDOCK_BUILD: build }),
        },
      }
    },
    drop, // the chat's agent stopped: its token is void
    who: (token: unknown) => (typeof token === 'string' ? tokens.get(token) : undefined), // the chat whose agent holds it
    offer(p: Params<'tracker.offer'>, s: S) {
      offering.delete(s) // re-added: the newest
      silent.delete(s)
      if (p.on) offering.add(s)
      return {}
    },
    answer(p: Params<'tracker.answer'>, s: S) {
      const a = asks.get(p.id),
        was = late.get(p.id)
      // A write's answer after its ask ended unknown: kept for a retry with its rid.
      if (!a && was?.s === s) {
        late.delete(p.id)
        if (typeof p.error !== 'string') o.once.done(was.rid, p.result ?? null)
        return {}
      }
      if (!a || a.s !== s) throw new Error(`no tracker ask ${p.id}`)
      silent.delete(s)
      asks.delete(p.id)
      clearTimeout(a.timer)
      if (p.pass && a.next()) return {}
      if (typeof p.error === 'string') a.rej(p.pass ? notRun(p.error) : new Error(p.error))
      else a.res(p.result ?? null)
      return {}
    },
    closed(s: S) {
      offering.delete(s)
      silent.delete(s)
      for (const [id, a] of asks)
        if (a.s === s) {
          asks.delete(id)
          clearTimeout(a.timer)
          // A write it was asked may have run before it went: unknown, so its rid's retry does not write again.
          const why = 'the duckdock client disconnected'
          a.rej(a.write ? new HostError('unknown', `${why}: the ticket write may have run`) : new Error(why))
        }
    },
    async call(p: Params<'tracker.call'>): Promise<unknown> {
      const id = tokens.get(p.token)
      const s = id && o.session(id)
      if (!s) throw new Error('tracker.call: invalid token')
      if (!TRACKER_OPS.includes(p.op) || p.op === 'release') throw new Error(`unknown tracker op ${p.op}`) // release: the line's own
      const trusted = o.settings.trusted(s.workspace.projectId)
      if (TRACKER_WRITES.includes(p.op) && o.reviewer?.(id))
        throw new Error(`ticket ${p.op} is off in a reviewer chat: it is read-only`)
      if (TRACKER_WRITES.includes(p.op) && !trusted)
        throw new Error(`ticket ${p.op} is off: this project's settings file is not trusted`)
      const line = TRACKER_WRITES.includes(p.op) && o.factory?.(id) // no one approves a line chat's write: the line's rules or gate
      const a = p.args ?? {}
      const key = p.op === 'create' || p.op === 'search' ? undefined : (a.key ?? sessionTicket(s))
      if (p.op !== 'search' && p.op !== 'create' && !key) throw new Error('no ticket key given or attached')
      const origin = o.origin(s.workspace.projectId)
      const tracker = key && p.op !== 'search' && !line ? sessionTracker(s, key) : undefined
      const args: TrackerArgs = {
        ...(tracker && { tracker }),
        ...(key && { key }),
        ...(origin && { origin }),
        ...(a.query !== undefined && { query: a.query }),
        ...(a.text !== undefined && { text: a.text }),
        ...(a.state !== undefined && { state: a.state }),
        ...(a.items !== undefined && { items: a.items }),
        ...(a.blockedBy !== undefined && { blockedBy: a.blockedBy }),
        ...(a.relates !== undefined && { relates: a.relates }),
        ...(a.unlink !== undefined && { unlink: a.unlink }),
        ...(p.op === 'edit' && {
          ...(a.title !== undefined && { title: a.title }),
          ...(a.body !== undefined && { body: a.body }),
        }),
      }
      // A create or comment by its rid (the agent's, the same on its retry), a line chat's too: one write, its answer to
      // each retry, an ask that ended unknown its late answer. Once handed to its writer (the line's write, a tracker,
      // a client), any failure may have written part of it (a rule's write mid-way, a client's error answer): unknown,
      // its message kept, never run again. What hostd refused before (no token, untrusted, no key) keeps no rid.
      const rid = (p.op === 'create' || p.op === 'comment') && p.rid ? `${id}:${p.rid}` : undefined
      const unknown = (e: unknown) => {
        throw isKind(e, 'unknown') || (e as { notRun?: boolean }).notRun
          ? e
          : new HostError('unknown', (e as Error).message)
      }
      const once = (go: () => Promise<unknown>) => (rid ? o.once('tracker.call', rid, () => go().catch(unknown)) : go())
      if (synced()) o.settings.trackers(true) // a broken secrets.json: refused before the rid is kept
      if (line) {
        if (!o.write) throw new Error(`ticket ${p.op} is off in a factory chat: no one approves it`)
        const { origin: _, ...own } = args
        const write = o.write
        // after its row is kept: a sync throw or a rejection at once is unknown too, not rolled back (once.ts)
        return await once(() => Promise.resolve().then(() => write(id, p.op, own)))
      }
      if (rid && !reachable()) throw new Error(NO_CLIENT) // nothing to ask: refused before its rid is kept
      if (rid) return await once(() => run(p.op, args, trusted, rid))
      // An edit the user was asked about checks the ticket as its question showed it (before), once; never the agent's was.
      // Unasked (a bypass chat's), nothing to hold it to.
      const k = seenKey(id, key),
        q = p.op === 'edit' ? open.get(k) : undefined
      if (!q) return run(p.op, args, trusted) // unasked (a bypass chat's): nothing to hold it to
      // a call that is not the open question's (one some grant let through unasked): not while that question is open
      if (q.tracker !== tracker || !q.allowed || q.title !== a.title || q.body !== a.body)
        throw new Error(`another ticket_edit of ${key} is open in this chat: edit it once that one is done`)
      open.delete(k) // its call: the question is done, whatever the tracker says
      return run(p.op, q.was ? { ...args, was: q.was } : args, trusted)
    },
    // A chat's ticket_edit asking the user (sessions/sessions.ts): its ticket read now, kept for the edit's check and shown in the
    // question. null: no tracker, no key, or the read failed (the question shows the edit alone). busy: another question
    // on that ticket is open in this chat, so this one is refused unasked.
    async before(session: SessionId, input: unknown, ask: string): Promise<TicketBefore | 'busy' | null> {
      // As mcp/mcp.ts takes it: a null argument is unset. Input it refuses reads as none.
      const a =
        trackerArgs.safeParse(Object.fromEntries(Object.entries(input ?? {}).filter(([, v]) => v !== null))).data ?? {}
      const s = o.session(session),
        key = s && (a.key?.toUpperCase() ?? sessionTicket(s))
      const origin = s && o.origin(s.workspace.projectId)
      if (!s || !key || !reachable()) return null
      const k = seenKey(session, key)
      if (open.has(k)) return 'busy'
      const q: Open = { tracker: sessionTracker(s, key), ask, title: a.title, body: a.body }
      open.set(k, q) // held while it reads
      // a settings read that throws (trusted) fails the read too: the question shows the edit alone
      let v: TicketView | null = null
      try {
        v = (await run(
          'get',
          { key, ...(q.tracker && { tracker: q.tracker }), ...(origin && { origin }) },
          o.settings.trusted(s.workspace.projectId),
        )) as TicketView
      } catch {}
      if (!v) return (open.get(k) === q && open.delete(k), null)
      q.was = { title: v.ticket.title, body: v.body }
      return { key, title: v.ticket.title, body: v.body, tracker: v.ticket.tracker }
    },
    // The user answered a chat's approval (sessions/sessions.ts): an allowed ticket_edit question waits for its call, a denied one
    // is closed.
    decided(session: SessionId, ask: string, allow: boolean) {
      for (const [k, q] of open)
        if (k.startsWith(`${session}\0`) && q.ask === ask) {
          if (allow) q.allowed = true
          else open.delete(k)
        }
    },
    settled, // the chat's turn ended
    // The factory line's own move (factory/factory.ts), no chat's: a write, so a trusted project's only, like an agent's.
    // Only the repo's mapped tracker (mapped); not trusted, or no tracker known here (none synced, no client offering): null.
    // ponytail: in relay mode a move made while no client is connected is skipped, not retried; sync mode has none.
    move: (project: ProjectId, key: string, state: 'started' | 'done') => onMapped(project, 'move', { key, state }),
    // The factory line's comment on its item's ticket (an accepted document, its status), as move: in the mapped tracker
    // only. comment: the one to edit (a status's); the result's id is the one made or edited.
    comment: (project: ProjectId, key: string, text: string, comment?: string) =>
      onMapped<{ id: string }>(project, 'comment', { key, text, ...(comment && { comment }) }),
    // The factory line's release version on its item's ticket, as move: in the mapped tracker only.
    release: (project: ProjectId, key: string, version: string) => onMapped(project, 'release', { key, version }),
    // The factory line's read of a blocker's ticket (factory/factory.ts blocks), as move: in the mapped tracker only; a read, so
    // any project's. null: no tracker known here, or the key is not the mapped tracker's.
    get: (project: ProjectId, key: string) => onMapped<TicketView>(project, 'get', { key }, false),
    // The factory line's intake listing (factory/factory.ts intake), as get: the repo's mapped tracker's open tickets only.
    list: (project: ProjectId) => onMapped<TicketList>(project, 'search', { query: '' }, false),
    // The factory gate's ticket for a proposal the human let go, as move: in the mapped tracker only.
    create: (project: ProjectId, items: TicketDraft[]) =>
      onMapped<{ created: { key: string }[]; error?: string }>(project, 'create', { items }),
    // A line chat's write the line let go (factory/factory.ts write), as move: in the mapped tracker only.
    write: (project: ProjectId, op: (typeof TRACKER_OPS)[number], args: TrackerArgs) => onMapped(project, op, args),
    // At a chat's turn_end: its task list as one comment in the linked ticket, edited in place, sent
    // only when the text changed. A write, so a trusted project's only; skipped with no tracker known here (agents
    // "off", or relay with no client), checked again when its turn in the chain comes. A cleared list leaves the
    // comment; an emptied one updates it, never creates one. Chained per workspace, so two chats ending turns together
    // make one comment; a failure stores nothing, so the next turn_end retries. Its error is said when it changes, not
    // on every turn (a broken settings file fails each one alike).
    todos(session: SessionId): Promise<void> {
      const s = o.session(session),
        ws = s?.workspace.id,
        key = s && sessionTicket(s),
        items = s?.todos
      const origin = s && o.origin(s.workspace.projectId)
      const open = () => !!s && o.settings.trusted(s.workspace.projectId) && reachable()
      // open() is checked in the chain alone: a settings read that throws (trusted) is warned of there, never thrown
      if (!items || !ws || !key || !origin) return Promise.resolve()
      const tracker = s && sessionTracker(s, key),
        noteKey = tracker ? tracker + ':' + key : key
      const text = todosText(items)
      const p = (mirrors.get(ws) ?? Promise.resolve())
        .then(async () => {
          const was = o.note(ws)[noteKey]
          if (!open() || was?.text === text || (!items.length && !was)) return
          const r = (await run(
            'comment',
            { key, text, origin, ...(tracker && { tracker }), ...(was && { comment: was.comment }) },
            true,
          )) as {
            id?: string
          } | null
          if (r?.id) o.setNote(ws, { ...o.note(ws), [noteKey]: { comment: r.id, text } })
        })
        .then(
          () => void todoErrs.delete(ws),
          (e) => {
            const error = `task list to ${key} failed: ${(e as Error)?.message ?? e}`
            if (todoErrs.peek(ws) !== error) console.warn(`duckdock hostd: ${error}`)
            todoErrs.set(ws, error)
          },
        )
      mirrors.set(ws, p)
      void p.then(() => mirrors.get(ws) === p && mirrors.delete(ws))
      return p
    },
  }
}
