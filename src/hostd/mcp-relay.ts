// Project MCP servers in this host's chats: a chat whose project's origin a server lists gets it as
// `duckdock mcp --relay <name>` (AdapterStart.servers), with its duckdock token. A call runs where a server of that name
// lists the chat's origin: this host's own (mcp-run.ts) first, else the newest connection that offered one (a hub,
// hub.ts) as mcp.ask, the origin with it for the runner to check again. A read-only chat (allowed false) gets none.
// An offerer that lets an ask time out goes first in the order, as trackers.ts's: the next call goes to another one, and
// a tools/list is asked of it at once. A tools/call is not: the silent one may still run it, so it ends unknown.
// A tools/call stays open by (token, server, tool and arguments) until its answer: the same call meanwhile waits for it,
// and a late answer goes to the first one asked again. Its offerer closed unanswered: the same call is refused unknown
// while the chat's token lives; other arguments run.
import { createHash, randomUUID } from 'node:crypto'

import { type AdapterStart, HostError, type Params, type SessionId } from '../protocol.ts'
import { lists, mcpLimits, type McpRunner } from './mcp-run.ts'

type Server = { name: string; repos: string[] }
// JSON with every object's keys sorted: one call's arguments in any key order are the same call.
const sortedJson = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  )

export function createMcpRelay<S>(o: {
  run: McpRunner
  who: (token: string) => SessionId | undefined // the chat whose agent holds a duckdock token
  origin: (session: SessionId) => string | null | undefined // its project's git origin
  allowed: (session: SessionId) => boolean // false: a read-only chat (a role, a reviewer)
  ask: (
    s: S,
    p: { id: string; server: string; method: 'tools/list' | 'tools/call'; params: unknown; origin: string },
  ) => void
}) {
  const offers = new Map<S, Server[]>() // in offer order: the newest is asked
  const offerer = (name: string, origin: string, tried: Set<S>) =>
    [...offers].findLast(([s, xs]) => !tried.has(s) && xs.some((x) => x.name === name && lists(x.repos, origin)))?.[0]
  const demote = (s: S) => {
    const xs = offers.get(s)
    if (!xs) return
    const rest = [...offers].filter(([x]) => x !== s)
    offers.clear()
    for (const [x, v] of [[s, xs] as const, ...rest]) offers.set(x, v)
  }
  const originOf = (session: SessionId) => (o.allowed(session) && o.origin(session)) || null
  type Call = { token: string; s: S; p: Promise<unknown>; settled?: true; lost?: true }
  const asks = new Map<
    string,
    { s: S; res: (v: unknown) => void; rej: (e: Error) => void; timer?: Timer; call?: Call }
  >()
  const calls = new Map<string, Call>()
  return {
    // At an agent's start, beside duckdock's own server (its command, its token).
    specs(session: SessionId, duckdock: NonNullable<AdapterStart['mcp']>): AdapterStart['servers'] {
      const origin = originOf(session)
      if (!origin) return undefined
      const names = new Set(
        [...o.run.servers(), ...[...offers.values()].flat()].filter((s) => lists(s.repos, origin)).map((s) => s.name),
      )
      if (!names.size) return undefined
      const { DUCKDOCK_HOME, DUCKDOCK_MCP_TOKEN, DUCKDOCK_BUILD } = duckdock.env
      const env = {
        ...(DUCKDOCK_HOME && { DUCKDOCK_HOME }),
        ...(DUCKDOCK_MCP_TOKEN && { DUCKDOCK_MCP_TOKEN }),
        ...(DUCKDOCK_BUILD && { DUCKDOCK_BUILD }),
      }
      return Object.fromEntries(
        [...names].map((n) => [n, { command: duckdock.command, args: [...duckdock.args, '--relay', n], env }]),
      )
    },
    offer(p: Params<'mcp.offer'>, s: S) {
      offers.delete(s) // re-added: the newest
      if (p.servers.length) offers.set(s, p.servers)
      return {}
    },
    answer(p: Params<'mcp.answer'>, s: S) {
      const a = asks.get(p.id)
      if (!a || a.s !== s) throw new Error(`no MCP ask ${p.id}`)
      asks.delete(p.id)
      clearTimeout(a.timer)
      if (typeof p.error === 'string') a.rej(new Error(p.error))
      else a.res(p.result ?? null)
      return {}
    },
    closed(s: S) {
      offers.delete(s)
      for (const [id, a] of asks)
        if (a.s === s) {
          asks.delete(id)
          clearTimeout(a.timer)
          if (a.call) a.call.lost = true
          a.rej(
            a.call
              ? new HostError('unknown', 'the MCP server host disconnected before it answered: the call may have run')
              : new Error('the MCP server host disconnected'),
          )
        }
    },
    async relay(p: Params<'mcp.relay'>): Promise<unknown> {
      const session = o.who(p.token)
      if (!session) throw new Error('mcp.relay: invalid token')
      const origin = originOf(session)
      // One answer for a name that is not this chat's and one no host runs now: no other project's name shows.
      const none = new Error(`MCP server ${p.server} is not available to this chat now`)
      if (!origin) throw none
      const local = () => o.run.serves(p.server, origin)
      const ms = mcpLimits.startMs + mcpLimits.callMs + mcpLimits.backMs // the runner's start and call, then the way back
      if (p.method === 'tools/call') {
        for (const [k, c] of calls) if (!o.who(c.token)) calls.delete(k) // its chat's token gone
        const hash = createHash('sha256').update(sortedJson(p.params)).digest('hex')
        const k = `${p.token}\0${p.server}\0${hash}`
        let c = calls.get(k)
        if (c?.lost) throw new HostError('unknown', `MCP server ${p.server}: its host closed before this call's answer`)
        // open: it waits for that one's answer, wherever this host's own server is now
        if (!c && local()) return o.run.call(p.server, p.method, p.params, origin)
        if (!c) {
          const to = offerer(p.server, origin, new Set())
          if (to === undefined) throw none
          const id = randomUUID(),
            w = Promise.withResolvers<unknown>()
          c = { token: p.token, s: to, p: w.promise }
          const own = c
          void w.promise.then(
            () => void (own.settled = true),
            () => void (own.settled = true),
          )
          calls.set(k, c)
          asks.set(id, { s: to, res: w.resolve, rej: w.reject, call: c })
          o.ask(to, { id, server: p.server, method: p.method, params: p.params, origin })
        }
        const call = c
        let timer: Timer | undefined
        const late = new Promise<never>(
          (_, rej) =>
            (timer = setTimeout(() => {
              demote(call.s)
              rej(
                new HostError('unknown', `MCP server ${p.server}: no answer in ${ms / 1000} s: the call may have run`),
              )
            }, ms)),
        )
        return Promise.race([call.p, late]).finally(() => {
          clearTimeout(timer)
          if (call.settled && !call.lost && calls.get(k) === call) calls.delete(k) // answered: the next one runs again
        })
      }
      if (local()) return o.run.call(p.server, p.method, p.params, origin)
      const ask = (tried: Set<S>): Promise<unknown> => {
        const to = offerer(p.server, origin, tried)
        if (to === undefined) return Promise.reject(none)
        tried.add(to)
        const id = randomUUID()
        return new Promise((res, rej) => {
          const timer = setTimeout(() => {
            asks.delete(id)
            demote(to)
            const err = new Error(`MCP server ${p.server}: no answer in ${ms / 1000} s`)
            if (offerer(p.server, origin, tried) === undefined) rej(err)
            else res(ask(tried))
          }, ms)
          asks.set(id, { s: to, res, rej, timer })
          o.ask(to, { id, server: p.server, method: p.method, params: p.params, origin })
        })
      }
      return ask(new Set())
    },
  }
}
